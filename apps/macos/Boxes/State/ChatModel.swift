import Foundation
import Observation

/// One open chat: its task, its history and the live stream that extends it.
@MainActor
@Observable
final class ChatModel: Identifiable {
  /// A message shown the moment it is sent, until the server's own event for it arrives.
  struct Echo: Equatable {
    var text: String
    var at: String
    var queued: Bool
  }

  let id: String
  var task: TaskDto?
  var loadError: String?
  private(set) var loaded = false
  private(set) var thread = ChatThread()
  private(set) var activity = Activity()
  /// Bumps whenever the thread grows, for whoever keeps the view pinned to the latest.
  private(set) var revision = 0
  private(set) var turnStartedAt: String?
  private(set) var changes: ChangesResponse?
  private(set) var changesError: String?

  enum PanelState: Equatable {
    case closed
    case open
    case full
  }

  /// The panel beside this chat, and the tab it shows. Kept while the chat stays loaded.
  var panel = PanelState.closed
  var panelTab: PanelTool?

  var draft = ""
  var selection = ModelSelection()
  var sending = false
  var sendError: String?
  var echo: Echo?
  /// The queued message being edited in the composer, by its sequence number.
  var editingQueued: Int?

  @ObservationIgnored private weak var app: AppModel?
  @ObservationIgnored private var builder = TimelineBuilder()
  @ObservationIgnored private var buffer: [EventDto] = []
  @ObservationIgnored private var flushScheduled = false
  @ObservationIgnored private var stream: Task<Void, Never>?
  @ObservationIgnored private var refresh: Task<Void, Never>?
  @ObservationIgnored private var lastSeq = 0
  @ObservationIgnored private var retry: (key: String, id: String)?

  init(id: String, app: AppModel, task: TaskDto? = nil) {
    self.id = id
    self.app = app
    self.task = task
    self.turnStartedAt = task?.createdAt
  }

  var items: [TimelineItem] { builder.items }
  var isLive: Bool { task?.isLive ?? false }
  var requester: String? { task.flatMap { $0.isMine ? nil : $0.requester?.displayName } }

  // MARK: Loading

  /// Loads the history once, then follows the live stream until `stop()`.
  func start() {
    guard stream == nil, let client = app?.client else { return }
    let id = id
    stream = Task { [weak self] in
      await self?.loadDetail()
      do {
        if self?.loaded == false {
          let history = try await client.events(id, after: self?.lastSeq ?? 0)
          guard let self, !Task.isCancelled else { return }
          self.ingest(history, live: false)
          self.loaded = true
        }
        try await EventStream.follow(
          request: { client.eventStreamRequest(id, after: self?.lastSeq ?? 0) },
          decode: { try? JSONDecoder().decode(EventDto.self, from: $0) },
          onMessage: { event in self?.receive(event) }
        )
      } catch {
        if !Task.isCancelled { self?.loadError = errorMessage(error) }
      }
    }
  }

  func stop() {
    stream?.cancel()
    stream = nil
  }

  private func loadDetail() async {
    guard let client = app?.client else { return }
    do {
      let detail = try await client.task(id)
      taskUpdated(detail)
      loadError = nil
    } catch {
      if task == nil { loadError = errorMessage(error) }
    }
  }

  /// A fresher copy of the task, from a fetch or the updates stream.
  func taskUpdated(_ next: TaskDto) {
    if let task, next.updatedAt < task.updatedAt { return }
    var merged = next
    // List rows leave out what only the detail route returns.
    if merged.chat == nil { merged.chat = task?.chat }
    if merged.pendingInput == nil, next.status == "awaiting_input" {
      merged.pendingInput = task?.pendingInput
    }
    task = merged
    if turnStartedAt == nil { turnStartedAt = merged.createdAt }
  }

  private func scheduleRefresh() {
    refresh?.cancel()
    refresh = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 150_000_000)
      guard !Task.isCancelled else { return }
      await self?.loadDetail()
      if let task = self?.task { self?.app?.upsert(task) }
    }
  }

  // MARK: Events

  private func receive(_ event: EventDto) {
    guard event.seq > lastSeq else { return }
    lastSeq = event.seq
    buffer.append(event)
    // A streamed answer arrives as hundreds of small events. Draw once per frame, not per event.
    guard !flushScheduled else { return }
    flushScheduled = true
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(16)) { [weak self] in
      self?.flush()
    }
  }

  private func flush() {
    flushScheduled = false
    let events = buffer
    buffer.removeAll(keepingCapacity: true)
    ingest(events, live: true)
  }

  private static let refreshOn: Set<String> = [
    "task.status", "task.completed", "task.failed", "task.cancelled", "input.requested",
    "input.answered", "user.message", "pr.opened", "pr.updated", "branch.pushed", "publication",
  ]

  private func ingest(_ events: [EventDto], live: Bool) {
    guard !events.isEmpty else { return }
    var needsRefresh = false
    var next = activity
    for event in events {
      lastSeq = max(lastSeq, event.seq)
      builder.apply(event)
      next.apply(event)
      let status = event.payload["status"]?.string
      if event.type == "user.message" || (event.type == "task.status" && status == "queued") {
        turnStartedAt = event.createdAt
      }
      if event.type == "user.message" || event.type == "message.queued" { echo = nil }
      guard live else { continue }
      if Self.refreshOn.contains(event.type) { needsRefresh = true }
      // The detail fetch follows, but the status should not wait for it.
      switch event.type {
      case "task.status": if let status { task?.status = status }
      case "task.completed": task?.status = "completed"
      case "task.failed": task?.status = "failed"
      case "task.cancelled": task?.status = "cancelled"
      case "input.requested": task?.status = "awaiting_input"
      default: break
      }
    }
    if next != activity { activity = next }
    let rebuilt = ThreadBuilder.build(builder.items)
    if rebuilt != thread {
      thread = rebuilt
      revision += 1
    }
    if needsRefresh { scheduleRefresh() }
  }

  // MARK: Model

  /// The model control's choice, and what of it differs from what the chat runs with now.
  /// Only that difference is sent.
  var modelChoice: ModelLadder.ChatChoice? {
    guard let task, let models = task.chat?.models else { return nil }
    return ModelLadder.chat(
      models, task: (task.model, task.effort), queued: activity.queuedMessages, draft: selection)
  }

  var modelValue: ModelPicker.Value? {
    guard let models = task?.chat?.models, let choice = modelChoice?.choice else { return nil }
    return ModelPicker.Value(models: models, choice: choice)
  }

  // MARK: Actions

  var placeholder: String {
    guard let task else { return "Send a message…" }
    if task.cancelling == true { return "Cancelling task…" }
    if task.status == "awaiting_input" {
      return task.pendingInput?.options.isEmpty == false
        ? "Answer the question above first" : "Answer to continue…"
    }
    if task.status == "cancelled" { return "Add instructions before resuming (optional)" }
    if task.isConversation { return "Send a message…" }
    return task.isLive ? "Steer the agents…" : "Ask for a follow-up…"
  }

  var canSend: Bool {
    guard let task, task.isMine, task.cancelling != true, !sending,
      modelChoice?.unavailable != true
    else { return false }
    return !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || task.status == "cancelled"
  }

  func send(queue: Bool = false) async {
    guard let task, let client = app?.client, canSend else { return }
    let typed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    if let seq = editingQueued {
      await editQueued(seq, text: typed)
      return
    }
    if task.status == "awaiting_input", let input = task.pendingInput {
      await reply(inputId: input.id, choice: nil, text: typed)
      return
    }
    let text = typed.isEmpty ? "Continue where you left off." : typed
    var input = MessageInput(text: text)
    let queued = queue && task.isLive
    if task.isConversation {
      let intent =
        task.isLive ? (task.chat?.intent ?? "ask") : (task.chat?.execute == true ? "edit" : "ask")
      let changes = modelChoice
      input.turn = TurnInput(intent: intent, model: changes?.model, effort: changes?.effort)
      input.scopeVersion = task.chat?.scopeVersion
      if queued { input.queue = true }
      // A retry of the same message must not start a second turn.
      let key = String(decoding: (try? JSONEncoder().encode(input)) ?? Data(), as: UTF8.self)
      if retry?.key != key { retry = (key, UUID().uuidString.lowercased()) }
      input.requestId = retry?.id
    }

    sending = true
    sendError = nil
    let saved = draft
    draft = ""
    echo = Echo(text: text, at: ISO8601DateFormatter().string(from: Date()), queued: queued)
    revision += 1
    do {
      try await client.sendMessage(id, input)
      retry = nil
      // Only the picker's mode is kept. The server owns the model and effort after sending.
      selection = ModelSelection(pinned: selection.pinned)
      if !task.isLive {
        self.task?.status = "queued"
        turnStartedAt = echo?.at
      }
      scheduleRefresh()
    } catch {
      draft = saved
      echo = nil
      sendError = errorMessage(error)
    }
    sending = false
  }

  func cancel() async {
    guard let client = app?.client, isLive else { return }
    task?.cancelling = true
    do {
      try await client.cancel(id)
      scheduleRefresh()
    } catch {
      task?.cancelling = nil
      app?.toast(errorMessage(error), isError: true)
    }
  }

  func reply(inputId: String?, choice: String?, text: String?) async {
    guard let client = app?.client, !sending else { return }
    sending = true
    sendError = nil
    do {
      let body = text?.trimmingCharacters(in: .whitespacesAndNewlines)
      try await client.reply(
        id, ReplyInput(inputId: inputId, choice: choice, text: body?.isEmpty == false ? body : nil))
      draft = ""
      task?.pendingInput = nil
      task?.status = "queued"
      scheduleRefresh()
    } catch {
      sendError = errorMessage(error)
    }
    sending = false
  }

  func steerQueued(_ seq: Int) async { await queueAction(QueueActionInput(seq: seq, action: "steer")) }

  func removeQueued(_ seq: Int) async {
    if editingQueued == seq { cancelEdit() }
    await queueAction(QueueActionInput(seq: seq, action: "remove"))
  }

  func beginEdit(_ message: QueuedMessage) {
    editingQueued = message.seq
    draft = message.text
    app?.focusComposer += 1
  }

  func cancelEdit() {
    editingQueued = nil
    draft = ""
  }

  private func editQueued(_ seq: Int, text: String) async {
    guard !text.isEmpty else { return }
    editingQueued = nil
    draft = ""
    await queueAction(QueueActionInput(seq: seq, action: "edit", text: text))
  }

  private func queueAction(_ input: QueueActionInput) async {
    guard let client = app?.client else { return }
    do {
      try await client.queueAction(id, input)
    } catch {
      app?.toast(errorMessage(error), isError: true)
    }
  }

  func loadChanges() async {
    guard let client = app?.client, !changesFixed else { return }
    do {
      changes = try await client.changes(id)
      changesError = nil
    } catch is CancellationError {
    } catch {
      changesError = errorMessage(error)
    }
  }

  @ObservationIgnored private var changesFixed = false

  #if DEBUG
    /// Shows made-up changes, for photographing the Changes tab without a chat that has any.
    func debugShow(_ sample: ChangesResponse) {
      changesFixed = true
      changes = sample
    }
  #endif

  /// The conversation as Markdown, for pasting somewhere else.
  func markdown() -> String {
    guard let task else { return "" }
    var parts = ["# \(task.title)", "**You**\n\n\(task.prompt)"]
    for item in builder.items {
      switch item.kind {
      case .user(let text, _, _, _): parts.append("**You**\n\n\(text)")
      case .message(let message) where message.conversation || message.submitted:
        parts.append(message.text)
      case .outcome("completed", let text?): parts.append(text)
      case .outcome(let outcome, let text) where outcome != "completed":
        parts.append("_\(outcome.capitalized)_" + (text.map { "\n\n" + $0 } ?? ""))
      default: break
      }
    }
    return parts.joined(separator: "\n\n")
  }
}
