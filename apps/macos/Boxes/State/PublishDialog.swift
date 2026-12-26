import Foundation
import Observation

/// A dialog that belongs to what a chat changed. One can be open in the window.
enum PanelDialog: Identifiable {
  /// The exact text and destination of a push.
  case publish(PublishDialog)
  /// What to do with the work of a turn that was cut off.
  case partial(PartialStep)

  var id: String {
    switch self {
    case .publish(let dialog): "publish:" + dialog.id.uuidString
    case .partial(let step): "partial:" + step.id.uuidString
    }
  }
}

/// Resuming or discarding partial work, once the person said yes.
struct PartialStep: Identifiable {
  let id = UUID()
  var label: String
  var confirm: @MainActor () -> Void
}

/// The dialog that prepares a push by hand and confirms it. Follows the web app's
/// `PublishButton` in `publication.tsx`.
@MainActor
@Observable
final class PublishDialog: Identifiable {
  let id = UUID()
  let chat: ChatModel
  /// Whose draft it is. Nil is the repository the chat works in.
  let repository: RepoRef?
  /// The prepared push whose text the person went back to.
  private(set) var editing: String?
  private(set) var pending = false
  private(set) var error: String?
  /// Why the exact diff could not be read.
  private(set) var diffError: String?

  var branch = ""
  var message = ""
  var title = ""
  var body = ""

  @ObservationIgnored private weak var app: AppModel?

  init(chat: ChatModel, repository: RepoRef?, app: AppModel, form: Bool) {
    self.chat = chat
    self.repository = repository
    self.app = app
    if form { edit() } else { fill() }
  }

  /// Where the draft stands now. It follows the chat while the dialog is open.
  var state: PublishState? {
    chat.changes.publishState(repository).map {
      var state = $0
      state.editing = editing
      return state
    }
  }

  /// One publication at a time holds the whole chat.
  var busy: Bool { chat.busy || (repository != nil && chat.changes.locked) }

  /// The prepared push with its diff. A chat holds what it prepared without one, and it is
  /// read before anyone confirms it.
  var preview: Publication? {
    guard let publication = state?.publication else { return nil }
    if publication.evidence?.diff != nil { return publication }
    let read = chat.changes.read(repository).full?.draft?.publication
    return read?.id == publication.id && read?.evidence?.diff != nil ? read : nil
  }

  /// Goes back to the text of what was prepared.
  func edit() {
    editing = chat.changes.publishState(repository)?.publication?.id
    fill()
  }

  private func fill() {
    guard let state = chat.changes.publishState(repository) else { return }
    let text = state.text(offer: repository == nil ? chat.offers.publication : nil)
    branch =
      state.draft.published?.branch ?? state.publication?.branch ?? chat.changes.suggestedBranch
    message = text.message
    title = text.title
    body = text.body
  }

  func readDiff() async {
    guard preview == nil, state?.publication?.evidence != nil, let client = chat.client else {
      return
    }
    diffError = nil
    do {
      chat.changes.take(
        try await client.changes(chat.id, repository: repository), repository: repository)
    } catch {
      if !isCancellation(error) { diffError = errorMessage(error) }
    }
  }

  private func trimmed(_ text: String) -> String {
    text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Every box that has to be filled in is.
  var complete: Bool {
    guard let state else { return false }
    let boxes = [branch, message] + (state.makesRequest ? [title, body] : [])
    return boxes.allSatisfy { !trimmed($0).isEmpty }
  }

  func prepare() async {
    guard let state, let current = state.draft.current, complete,
      !state.disabled(pending: pending, busy: busy)
    else { return }
    var input = PublicationActionInput(action: "prepare", requestId: Self.requestId())
    input.revision = current.id
    input.branch = state.draft.published?.branch ?? trimmed(branch)
    input.message = trimmed(message)
    if state.makesRequest {
      input.createRequest = true
      input.request = .init(title: trimmed(title), body: trimmed(body))
    }
    await submit(input)
  }

  /// Pushes what was prepared, or opens the request that a push left out.
  func confirm() async {
    guard let publication = state?.publication else { return }
    await submit(
      PublicationActionInput(
        action: publication.phase == "ready" ? "confirm" : "finish", requestId: Self.requestId(),
        id: publication.id, approval: publication.approval))
  }

  /// `stop` puts a preview away. `reconcile` asks the host how a push ended.
  func act(_ action: String) async {
    guard let publication = state?.publication else { return }
    await submit(
      PublicationActionInput(action: action, requestId: Self.requestId(), id: publication.id))
  }

  private static func requestId() -> String { UUID().uuidString.lowercased() }

  private func submit(_ input: PublicationActionInput) async {
    guard !pending, chat.client != nil else { return }
    pending = true
    error = nil
    defer { pending = false }
    do {
      try await chat.changes.publish(input, repository: repository)
      editing = nil
      if input.action != "stop" { close() }
    } catch {
      let message = errorMessage(error)
      // Closed meanwhile, it still says that it did not work.
      if isOpen { self.error = message } else { app?.toast(message, isError: true) }
    }
  }

  private var isOpen: Bool {
    if case .publish(let dialog)? = app?.panelDialog { dialog.id == id } else { false }
  }

  private func close() { if isOpen { app?.panelDialog = nil } }
}
