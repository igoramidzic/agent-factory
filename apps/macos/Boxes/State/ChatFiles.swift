import Foundation
import Observation

/// The files that go with a message. Each is read as soon as it is added and sent ahead while the
/// message is still being written, so sending does not wait. Follows the web app's
/// `hooks/use-chat-files.ts`. What they hold is never put in a saved draft.
@MainActor
@Observable
final class ChatFiles {
  struct Entry: Identifiable, Equatable {
    enum State: Equatable {
      case reading
      case uploading
      case ready(uploadId: String)
      case failed(String)
    }

    let id: UUID
    var name: String
    var state: State
    /// What was read, for a preview and for sending it once more.
    var file: ChatFile?
    /// Came from a long paste, so its text can move into the message.
    var pasted = false

    var error: String? { if case .failed(let message) = state { message } else { nil } }
  }

  /// What the page the files are on allows.
  struct Rules {
    /// Files can be added now.
    var accepts = true
    /// The model of the message reads pictures.
    var images = true
    /// Why no files can be sent right now.
    var restriction: String?
  }

  /// How files reach the server. Tests put something else here.
  struct Uploader {
    var upload: @Sendable (ChatFile) async throws -> ChatUpload
    var discard: @Sendable (String) async -> Void

    init(_ client: APIClient) {
      upload = { try await client.uploadChatFile($0) }
      discard = { try? await client.discardChatUpload($0) }
    }

    init(
      upload: @escaping @Sendable (ChatFile) async throws -> ChatUpload,
      discard: @escaping @Sendable (String) async -> Void
    ) {
      self.upload = upload
      self.discard = discard
    }
  }

  /// One file on its way, from being read until its message is sent.
  private struct Transfer {
    var work: Task<Void, Never>?
    var upload: Task<ChatUpload?, Never>?
    var expiry: Task<Void, Never>?
    var ticket: ChatUpload?

    func cancel() {
      work?.cancel()
      upload?.cancel()
      expiry?.cancel()
    }
  }

  private(set) var entries: [Entry] = []
  /// More files were added at once than fit. None of them were taken.
  private(set) var overflow = false
  /// Files are being held over the page.
  var dropping = false

  @ObservationIgnored private var rules: () -> Rules = { Rules(accepts: false) }
  @ObservationIgnored private var uploader: Uploader?
  @ObservationIgnored private var transfers: [UUID: Transfer] = [:]

  /// The page the files are on: how they are sent from there, and what it allows.
  func serve(_ uploader: Uploader, rules: @escaping () -> Rules = { Rules() }) {
    self.uploader = uploader
    self.rules = rules
  }

  var isEmpty: Bool { entries.isEmpty }

  var accepts: Bool { rules().accepts }

  /// Files cannot be sent now, so words are better kept in the message.
  var restricted: Bool { rules().restriction != nil }

  /// Why the message cannot be sent with these files, the most pressing reason first.
  var problem: String? {
    if overflow {
      return "Attach up to \(FileLimits.count) files. This selection wasn't added."
    }
    if let failed, let error = failed.error { return "\(failed.name) — \(error)" }
    guard !entries.isEmpty else { return nil }
    let rules = rules()
    if let restriction = rules.restriction { return restriction }
    let files = entries.compactMap(\.file)
    if !rules.images, files.contains(where: { $0.kind == "image" }) {
      return "Choose a model that accepts images or remove the images."
    }
    return FileReading.problem(files)
  }

  private var failed: Entry? { entries.first { $0.error != nil } }

  /// A file that was read can be sent again. One that could not be read cannot.
  var canRetry: Bool { !overflow && failed?.file != nil }

  /// Something keeps the message from being sent: a file is being read, or cannot go.
  var blocked: Bool {
    entries.contains { $0.state == .reading } || problem != nil
  }

  // MARK: Adding and removing

  /// Takes all of the files or, where they are too many, none.
  func add(_ files: [PickedFile]) {
    guard !files.isEmpty else { return }
    guard entries.count + files.count <= FileLimits.count else {
      overflow = true
      return
    }
    overflow = false
    for file in files {
      let entry = Entry(id: UUID(), name: file.name, state: .reading, pasted: file.pasted)
      entries.append(entry)
      waiting.append((entry.id, file))
    }
    readNext()
  }

  func addText(_ text: String) {
    let names = Set(entries.map(\.name))
    var name = "Pasted text.txt"
    var number = 2
    while names.contains(name) {
      name = "Pasted text \(number).txt"
      number += 1
    }
    add([PickedFile(name: name, data: Data(text.utf8), pasted: true)])
  }

  func remove(_ id: UUID) {
    drop(id, discarding: true)
    waiting.removeAll { $0.id == id }
    entries.removeAll { $0.id == id }
    overflow = false
    readNext()
  }

  func dismiss() { overflow = false }

  /// Sends the first file that failed again.
  func retry() {
    guard let failed, let file = failed.file else { return }
    drop(failed.id, discarding: true)
    upload(failed.id, file)
  }

  /// They went out with their message. What was sent ahead is the message's now.
  func clear() { empty(discarding: false) }

  /// The message was left behind with them unsent.
  func leave() {
    if !entries.isEmpty || overflow { empty(discarding: true) }
  }

  private func empty(discarding: Bool) {
    for id in Array(transfers.keys) { drop(id, discarding: discarding) }
    waiting = []
    entries = []
    overflow = false
  }

  private func drop(_ id: UUID, discarding: Bool) {
    guard let transfer = transfers.removeValue(forKey: id) else { return }
    transfer.cancel()
    if discarding, let ticket = transfer.ticket { discard(ticket.id) }
  }

  /// Best effort: what is not discarded expires.
  private func discard(_ id: String) {
    guard let uploader else { return }
    Task { await uploader.discard(id) }
  }

  private func update(_ id: UUID, _ change: (inout Entry) -> Void) {
    if let index = entries.firstIndex(where: { $0.id == id }) { change(&entries[index]) }
  }

  // MARK: Reading

  @ObservationIgnored private var waiting: [(id: UUID, file: PickedFile)] = []

  /// Reads two files at a time, which bounds the memory photos take while they are decoded.
  private func readNext() {
    while !waiting.isEmpty, transfers.values.count(where: { $0.work != nil }) < 2 {
      let (id, file) = waiting.removeFirst()
      var transfer = Transfer()
      transfer.work = Task { [weak self] in
        let reading = Task.detached(priority: .userInitiated) { try FileReading.read(file) }
        let result = await withTaskCancellationHandler {
          await reading.result
        } onCancel: {
          reading.cancel()
        }
        guard let self, !Task.isCancelled else { return }
        self.transfers[id]?.work = nil
        switch result {
        case .success(let content): self.upload(id, content)
        case .failure(let error): self.update(id) { $0.state = .failed(errorMessage(error)) }
        }
        self.readNext()
      }
      transfers[id] = transfer
    }
  }

  // MARK: Uploading

  private func upload(_ id: UUID, _ file: ChatFile) {
    update(id) {
      $0.file = file
      $0.state = .uploading
    }
    guard let uploader else {
      update(id) { $0.state = .failed("Upload failed.") }
      return
    }
    var transfer = Transfer()
    transfer.upload = Task { [weak self] in
      do {
        let ticket = try await uploader.upload(file)
        guard let self, !Task.isCancelled else {
          await uploader.discard(ticket.id)
          return nil
        }
        self.received(ticket, for: id)
        return ticket
      } catch {
        guard let self, !Task.isCancelled else { return nil }
        let refusal = (error as? APIError).flatMap { $0.status == 422 ? $0.message : nil }
        self.update(id) { $0.state = .failed(refusal ?? "Upload failed.") }
        return nil
      }
    }
    transfers[id] = transfer
  }

  private func received(_ ticket: ChatUpload, for id: UUID) {
    transfers[id]?.ticket = ticket
    update(id) { $0.state = .ready(uploadId: ticket.id) }
    let left = max(0, Format.date(ticket.expiresAt)?.timeIntervalSinceNow ?? 0)
    transfers[id]?.expiry = Task { [weak self] in
      try? await Task.sleep(for: .seconds(left))
      if !Task.isCancelled { self?.update(id) { $0.state = .failed("Upload expired.") } }
    }
  }

  /// Waits until every file is there. Nil without any.
  func waitForUploads(_ client: APIClient) async throws -> TurnInput.Attachment? {
    guard !entries.isEmpty else { return nil }
    var ids: [String] = []
    for entry in entries {
      let ticket = await transfers[entry.id]?.upload?.value
      guard transfers[entry.id] != nil else {
        throw Problem("Upload cancelled. Message not sent.")
      }
      guard let ticket, let expires = Format.date(ticket.expiresAt), expires > Date() else {
        throw Problem("Retry the upload before sending.")
      }
      ids.append(ticket.id)
    }
    return TurnInput.Attachment(kind: "uploads", ids: ids)
  }

  #if DEBUG
    /// Shows made-up files without sending anything, for photographs.
    func debugShow(_ entries: [Entry]) { self.entries = entries }
  #endif
}
