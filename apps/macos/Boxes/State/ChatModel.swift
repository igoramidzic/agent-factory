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
    /// What went with it.
    var files: [ChatFile] = []
  }

  /// What is about to be said to the chat.
  struct Outgoing: Equatable {
    var text: String
    var turn: TurnInput?
    /// Waits for the next turn instead of steering the one in progress.
    var queue = false
    /// A button said it. What is being typed is something else, and stays.
    var suggested = false
    /// It says an earlier request again, so a repository may be chosen by its words.
    var restates = false
    /// Goes ahead with a plan: the event that holds it.
    var approvesPlan: Int?
  }

  let id: String
  var task: TaskDto?
  private(set) var loadError: String?
  /// The chat does not exist, or is not this person's.
  private(set) var missing = false
  /// The history so far has been read.
  private(set) var loaded = false
  private(set) var thread = ChatThread()
  private(set) var activity = Activity()
  /// Bumps whenever the thread grows, for whoever keeps the view pinned to the latest.
  private(set) var revision = 0

  // What the history says, apart from the rows it is drawn as.
  /// The last answer that completed a turn, or how the last turn ended.
  private(set) var answer: EventDto?
  /// The last event that moved the chat on.
  private(set) var transition: EventDto?
  /// Where the last message was sent.
  private(set) var lastMessage = 0
  /// When the files it changed were last saved, which is what they are listed under. Without
  /// it, they end the conversation.
  private(set) var lastEdited: Int?
  /// The last event that saved or published a draft.
  private(set) var savedSeq: Int?
  /// The files of the message that started the chat.
  private(set) var openingFiles: MessageFiles?
  /// The sub-agents it started, oldest first, and what it heard of each.
  private(set) var agents: [KnownAgent] = []
  private(set) var agentNews: [String: AgentNews] = [:]
  /// What its agent wrote, in the order it started them, each at its latest version.
  private(set) var documents: [WrittenDocument] = []
  /// The saves of each document that say what the agent had read of the files it names.
  private var sourced: [String: [WrittenDocument]] = [:]
  /// What the agent proposed to do in plan mode, oldest first.
  private(set) var plans: [ProposedPlan] = []

  let panel = PanelModel()
  private(set) var changes: ChatChanges!
  private(set) var side: SideChats!
  private(set) var feedback: ChatFeedback!
  let files = ChatFiles()
  /// The settings of the project that this chat sets up.
  let setup = ProjectSetup()

  // What is about to be said.
  var draft = "" { didSet { if draft != oldValue { saveDraft() } } }
  var selection = ModelSelection() { didSet { if selection != oldValue { saveDraft() } } }
  /// Plan mode, where it was switched for the next message.
  private var planning: Bool? { didSet { if planning != oldValue { saveDraft() } } }
  private(set) var sending: Outgoing?
  var sendError: String?
  private(set) var echo: Echo?
  /// Stop was pressed while a message was still on its way, and follows once it is there.
  private(set) var stopAsked = false
  /// The repository the agent suggested is being given to the chat.
  private(set) var attaching = false
  /// The queued message being edited, by its sequence number, and its new text.
  private(set) var editingQueued: Int?
  var queuedText = ""

  @ObservationIgnored private weak var app: AppModel?
  @ObservationIgnored private var builder = TimelineBuilder()
  @ObservationIgnored private var buffer: [EventDto] = []
  @ObservationIgnored private var flushScheduled = false
  /// How many seconds it took to take in the last events.
  @ObservationIgnored private var flushCost = 0.0
  @ObservationIgnored private var stream: Task<Void, Never>?
  @ObservationIgnored private var refresh: Task<Void, Never>?
  @ObservationIgnored private var lastSeq = 0
  @ObservationIgnored private var retry: (key: String, id: String)?
  /// Where the chat was when it refused a message as out of date.
  @ObservationIgnored private var conflict: String?
  @ObservationIgnored private var lastEnd = 0
  /// The steps that saved the draft's files, and whether that was outside of a turn.
  @ObservationIgnored private var edits: [(seq: Int, revised: Bool)] = []
  @ObservationIgnored private var knownDocuments: Set<String>?

  init(id: String, app: AppModel, task: TaskDto? = nil, draft: ChatDraft = ChatDraft()) {
    self.id = id
    self.app = app
    self.task = task
    self.draft = draft.text
    self.selection = draft.selection
    self.planning = draft.planning
    changes = ChatChanges(chat: self)
    side = SideChats(chat: self)
    feedback = ChatFeedback(chat: self)
  }

  var client: APIClient? { app?.client }
  /// Whose chat it is, for what is kept on this Mac about it.
  var userID: String? { app?.user?.id }
  var items: [TimelineItem] { builder.items }
  var isLive: Bool { task?.isLive ?? false }
  var isSetup: Bool { task?.setupEnvironment == true }
  /// Requests are called merge requests there.
  var isGitLab: Bool { task?.requestsProvider == "gitlab" }

  /// It has saved or published something.
  var hasSaved: Bool { savedSeq != nil }

  private func saveDraft() {
    app?.save(ChatDraft(text: draft, selection: selection, planning: planning), for: id)
  }

  // MARK: Loading

  /// Loads the history once, then follows the live stream until `stop()`. After a failure it
  /// tries again.
  func start() {
    guard stream == nil, let client else { return }
    let id = id
    if loadError != nil { loadError = nil }
    stream = Task { [weak self] in
      await self?.loadDetail()
      do {
        if self?.loaded == false {
          let history = try await client.events(id, after: self?.lastSeq ?? 0)
          guard let self, !Task.isCancelled else { return }
          self.ingest(history, live: false)
          self.loaded = true
          self.loadError = nil
        }
        self?.changes.reload()
        try await EventStream.follow(
          request: { client.eventStreamRequest(id, after: self?.lastSeq ?? 0) },
          decode: { try? JSONDecoder().decode(EventDto.self, from: $0) },
          onMessage: { event in self?.receive(event) }
        )
      } catch {
        if !Task.isCancelled && self?.missing != true { self?.loadError = errorMessage(error) }
      }
      // It is over, so that the chat can be started again. Once stopped, another stream may
      // already have taken its place.
      if !Task.isCancelled { self?.stream = nil }
    }
  }

  func stop() {
    stream?.cancel()
    stream = nil
  }

  private func loadDetail() async {
    guard let client else { return }
    do {
      let detail = try await client.task(id)
      taskUpdated(detail)
      app?.upsert(detail)
      loadError = nil
      missing = false
    } catch {
      if (error as? APIError)?.status == 404 { missing = true }
      if task == nil && !isCancellation(error) { loadError = errorMessage(error) }
    }
  }

  /// A fresher copy of the task, from a fetch or the updates stream.
  func taskUpdated(_ next: TaskDto) {
    if let task, next.updatedAt < task.updatedAt { return }
    let before = task
    var merged = next
    merged.keepDetail(of: before)
    task = merged
    // The message can go now that the chat has moved on. It is still in the box.
    if let conflict, conflict != merged.status {
      self.conflict = nil
      sendError = nil
    }
    if before?.isLive != merged.isLive || before?.agents != merged.agents { rebuild() }
    if let before, before.repository != merged.repository || before.isLive != merged.isLive {
      changes.reload()
    }
  }

  private func scheduleRefresh() {
    refresh?.cancel()
    refresh = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(150))
      guard !Task.isCancelled else { return }
      await self?.loadDetail()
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
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.pause(after: flushCost)) { [weak self] in
      self?.flush()
    }
  }

  private func flush() {
    flushScheduled = false
    let events = buffer
    buffer.removeAll(keepingCapacity: true)
    let start = DispatchTime.now().uptimeNanoseconds
    ingest(events, live: true)
    flushCost = Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000_000
  }

  /// How long to gather events after taking in the last ones took `cost` seconds: a frame, or
  /// longer in a very long chat, so that most of the time is left for everything else.
  nonisolated static func pause(after cost: Double) -> Double { min(0.5, max(0.016, cost * 3)) }

  private static let ends: Set<String> = ["task.completed", "task.failed", "task.cancelled"]
  /// The steps of a draft that leave something else to show.
  private static let saves: Set<String> = [
    "checkpoint", "saved", "partial", "restored", "discarded", "conflict", "failed",
  ]

  /// Whether an event moved the chat on. Its details are then read again: the stream can
  /// outrun the list, above all after reconnecting.
  private func moves(_ event: EventDto) -> Bool {
    let phase = event.payload["phase"]?.string
    switch event.type {
    case "task.completed", "task.failed", "task.cancelled", "task.status": return true
    // The agent can attach the working repository partway through a turn.
    case "repo.resolved": return task?.repo == nil
    case "publication": return !event.payload.truthy("progress")
    case "execution": return phase == "queued" || phase == "provisioning"
    default: return false
    }
  }

  private func ingest(_ events: [EventDto], live: Bool) {
    guard !events.isEmpty else { return }
    var needsRefresh = false
    var next = activity
    let changesSeen = activity.changesSeq
    for event in events {
      lastSeq = max(lastSeq, event.seq)
      builder.apply(event)
      next.apply(event)
      note(event)
      if live { needsRefresh = hear(event) || needsRefresh }
    }
    if next != activity { activity = next }
    if live && next.changesSeq != changesSeen { changes.reload() }
    rebuild()
    if needsRefresh { scheduleRefresh() }
  }

  /// Keeps what the rest of the chat asks of its history.
  private func note(_ event: EventDto) {
    let p = event.payload
    let phase = p["phase"]?.string
    switch event.type {
    case "task.created": openingFiles = TimelineBuilder.messageFiles(event)
    case "user.message":
      lastMessage = event.seq
      echo = nil
    case "message.queued": echo = nil
    case "draft":
      guard let phase else { break }
      if Self.saves.contains(phase) { savedSeq = event.seq }
      if phase == "restored" || phase == "discarded" { edits.append((event.seq, true)) }
      if phase == "saved" { edits.append((event.seq, false)) }
    case "publication":
      if !p.truthy("progress") { savedSeq = event.seq }
    case "task.completed": answer = event
    default: break
    }
    if Self.ends.contains(event.type) { lastEnd = event.seq }
    if moves(event) { transition = event }
  }

  /// What a live event means beyond this chat's rows. Returns whether its details are to be
  /// read again.
  private func hear(_ event: EventDto) -> Bool {
    let p = event.payload
    // The detail fetch follows, but the status should not wait for it.
    switch event.type {
    case "task.status": if let status = p["status"]?.string { task?.status = status }
    case "task.completed": task?.status = "completed"
    case "task.failed": task?.status = "failed"
    case "task.cancelled": task?.status = "cancelled"
    case "agent.tool":
      let tool = p["tool"]?.string
      if p.truthy("memory"), let app { Task { await app.library.memoriesChanged() } }
      if tool == "carry_out", let app { Task { await app.library.skillsChanged() } }
      // From here on the chat is on a branch, and may already have a request.
      if tool == "open_request" { changes.reload() }
    default: break
    }
    return moves(event) || event.type == "user.message"
  }

  private func rebuild() {
    let rebuilt = ThreadBuilder.build(builder.items, live: isLive)
    if rebuilt != thread {
      thread = rebuilt
      revision += 1
    }
    // While a turn runs, its own edits do not count yet: they are listed once it is over.
    let ended = task.map { !$0.isLive } ?? false
    let edited = task?.isConversation == true
      ? edits.last { $0.revised || ended || $0.seq < lastEnd }?.seq : nil
    if edited != lastEdited { lastEdited = edited }
    let known = Agents.known(task?.agents, builder.items).filter { !$0.archived }
    if known != agents { agents = known }
    if !known.isEmpty {
      let news = Agents.news(builder.items)
      if news != agentNews { agentNews = news }
    }
    let proposed = Plans.known(builder.items)
    if proposed != plans { plans = proposed }
    writeDocuments()
  }

  private func writeDocuments() {
    var order: [String] = []
    var latest: [String: WrittenDocument] = [:]
    var saves: [String: [WrittenDocument]] = [:]
    for case .tool(let tool) in builder.items.lazy.map(\.kind) {
      guard let document = tool.document else { continue }
      if latest[document.id] == nil { order.append(document.id) }
      latest[document.id] = document
      if !document.sources.isEmpty { saves[document.id, default: []].append(document) }
    }
    if saves != sourced { sourced = saves }
    let written = order.compactMap { latest[$0] }
    if written != documents { documents = written }
    // Shows each document the agent writes from now on. Not those the chat arrived with.
    guard loaded else { return }
    let before = knownDocuments
    knownDocuments = Set(order)
    if let before, let added = order.last(where: { !before.contains($0) }) {
      app?.showWritten(added, in: self)
    }
  }

  /// What the files that a version of a document names open. The agent rarely reads a file again to
  /// change something else, so one that a save has nothing on opens as it did in the version
  /// before.
  func sources(of document: String, version: Int) -> [String: SourcePlace] {
    var places: [String: SourcePlace] = [:]
    for save in sourced[document] ?? [] where save.ref.version <= version {
      for (index, source) in save.sources.enumerated() {
        places[source.file] = SourcePlace(
          seq: save.saved, index: index, citation: source.citation, whole: !source.namesLines)
      }
    }
    return places
  }

  // MARK: Panel

  /// The changes are being looked at, so their diffs are worth asking the code host for.
  var viewsChanges: Bool {
    panel.state != .closed && panel.source == nil && !isSetup && activeTab.tool == .changes
  }

  /// Which tools the panel can hold for this chat.
  func offers(_ tool: PanelTool) -> Bool {
    switch tool {
    case .changes: true
    case .plan: !plans.isEmpty
    case .requests: task?.requestsProvider != nil
    // A sub-agent takes word only from the chat that started it.
    case .sideChat: task?.sideChatAvailable == true && !isSetup && task?.agent == nil
    case .agents: !agents.isEmpty
    case .document: !documents.isEmpty
    // Where a message can start with a skill, one that did opens it.
    case .skill: task?.isConversation == true && !isSetup
    }
  }

  private func available(_ tab: PanelTab) -> Bool {
    guard let tool = tab.tool else { return true }
    return tool == .document ? documents.contains { $0.id == tab.id } : offers(tool)
  }

  var tabs: [PanelTab] { panel.shownTabs(available) }
  var activeTab: PanelTab { panel.active(available) }

  /// The panel came to show something else.
  func panelShown() { if viewsChanges { changes.reload() } }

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

  /// Whether the model of the next message can read pictures.
  var takesImages: Bool {
    if let model = modelChoice?.model { return task?.chat?.imageModels?.contains(model) == true }
    return task?.chat?.images == true
  }

  // MARK: Plan mode

  /// Whether the next message is one for plan mode. Nil where the chat has no such mode: the
  /// agent can only plan first what it could change.
  var planMode: PlanMode? {
    guard let task, let chat = task.chat, task.isConversation, !isSetup, task.agent == nil,
      task.historyOnly != true
    else { return nil }
    return PlanMode(
      chat: chat.planning == true, queued: activity.queuedMessages, text: draft, chosen: planning)
  }

  func setPlanning(_ on: Bool) {
    planning = on == planMode?.kept ? nil : on
    sendError = nil
  }

  /// Turns it off from under the box. A `/plan` in front of the message would turn it on again.
  func leavePlanning() {
    if let asked = Plans.request(in: draft) { draft = asked }
    setPlanning(false)
  }

  /// The plan the chat stopped with, while it waits for the person to decide.
  var waitingPlan: ProposedPlan? { Plans.waiting(task, plans) }

  /// The plan to decide on in place of writing a message. Plan mode can be turned off instead,
  /// which brings the box back.
  var decision: ProposedPlan? {
    isLive || planMode?.planning != true || editingQueued != nil ? nil : waitingPlan
  }

  // MARK: Actions

  /// What the chat's latest answer offers to do next.
  var offers: ChatOffers {
    guard let task else { return ChatOffers() }
    return Offers.of(
      task, answer: answer, transition: transition?.seq ?? 0, lastMessage: lastMessage,
      drafts: changes.drafts.compactMap(\.draft), queued: !activity.queuedMessages.isEmpty)
  }

  func dismissed(_ kind: Dismissed.Kind, _ answer: String?) -> Bool {
    guard let answer, let app else { return true }
    return app.dismissed.contains(Dismissed.id(id, kind, answer))
  }

  func dismiss(_ kind: Dismissed.Kind, _ answer: String?) {
    if let answer { app?.dismiss(Dismissed.id(id, kind, answer)) }
  }

  var cancelling: Bool { isLive && task?.cancelling == true }

  /// A button cannot say something for the person now.
  var busy: Bool {
    isLive || sending != nil || attaching || modelChoice?.unavailable == true
  }

  var canQueue: Bool {
    isLive && !cancelling && !changes.locked && files.isEmpty && task?.isConversation == true
  }

  var canSend: Bool {
    guard let task, !cancelling, sending == nil, !attaching, !files.blocked, !changes.locked,
      modelChoice?.unavailable != true
    else { return false }
    return !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty
      || task.status == "cancelled"
  }

  /// Sends what is in the message box.
  func send(queue: Bool = false) async {
    // `/plan` stays in the message. Alone it has nothing to say, and only turns the mode on.
    if planMode != nil, Plans.request(in: draft) == "", files.isEmpty {
      guard !queue, sending == nil else { return }
      setPlanning(true)
      draft = ""
      return
    }
    guard canSend else { return }
    let typed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    if queue {
      if canQueue && !typed.isEmpty { await send(Outgoing(text: typed, queue: true)) }
      return
    }
    let text = typed.isEmpty && files.isEmpty ? "Continue where you left off." : typed
    await send(Outgoing(text: text))
  }

  /// Sends a message. Trying the same one again never says it twice. Returns whether it arrived.
  @discardableResult
  func send(_ message: Outgoing) async -> Bool {
    guard let task, let client, sending == nil else { return false }
    let changed = modelChoice
    let settings = changed?.model != nil || changed?.effort != nil
    let typed = !message.queue && !message.suggested
    let switches = message.suggested ? nil : planMode?.change
    let saved = draft
    sending = message
    sendError = nil
    conflict = nil
    echo = Echo(
      text: message.text, at: ISO8601DateFormatter().string(from: Date()),
      queued: message.queue, files: typed ? files.entries.compactMap(\.file) : [])
    if !message.suggested { draft = "" }
    if !message.queue { revision += 1 }
    var arrived = false
    do {
      let attachment = typed ? try await files.waitForUploads(client) : nil
      var input = MessageInput(text: message.text)
      if message.queue { input.queue = true }
      if task.isConversation || message.turn != nil {
        var turn = message.turn ?? TurnInput(intent: task.intent)
        turn.model = changed?.model
        turn.effort = changed?.effort
        turn.planning = switches
        turn.approvesPlan = message.approvesPlan
        turn.attachment = attachment
        if (typed || message.restates) && attachment == nil && activity.queuedMessages.isEmpty && turn.intent == "ask"
          && task.status == "completed" && task.repo == nil && !isSetup
          && task.chat?.autoSelectAvailable == true && task.chat?.repositories?.isEmpty == true
        {
          turn.autoSelect = true
        }
        input.turn = turn
        input.scopeVersion = task.chat?.scopeVersion
        input.requestId = requestId(for: input)
      }
      let updated = try await client.sendMessage(id, input)
      arrived = true
      retry = nil
      if typed { files.clear() }
      // Only the picker's mode is kept. The server owns the model and effort after sending.
      selection = ModelSelection(pinned: selection.pinned)
      if !message.suggested { planning = nil }
      app?.upsert(updated)
      taskUpdated(updated)
    } catch {
      if !message.suggested && draft.isEmpty { draft = saved }
      echo = nil
      sendError = errorMessage(error)
      let status = (error as? APIError)?.status
      if status == 409 { conflict = task.status }
      if status == 409 || (settings && status == 400) { await loadDetail() }
    }
    sending = nil
    if stopAsked {
      stopAsked = false
      if arrived || isLive { await cancel() }
    }
    return arrived
  }

  /// Passes on what a side chat asks of this one. The box keeps its own text and settings.
  func forward(_ sideChatId: String, requestId: String, text: String) async throws {
    guard let task, let client else { return }
    var input = MessageInput(text: text)
    input.requestId = requestId
    input.sideChatId = sideChatId
    input.scopeVersion = task.chat?.scopeVersion
    if task.chat != nil { input.turn = TurnInput(intent: task.intent) }
    app?.upsert(try await client.sendMessage(id, input))
    revision += 1
  }

  private func requestId(for input: some Encodable) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let key = String(decoding: (try? encoder.encode(input)) ?? Data(), as: UTF8.self)
    if let retry, retry.key == key { return retry.id }
    let id = newID()
    retry = (key, id)
    return id
  }

  /// Asks for the draft to be published, exactly as it is saved now.
  func publish(_ draft: Draft, _ text: String) async {
    guard let revision = draft.current?.id else { return }
    var turn = TurnInput(intent: "edit")
    turn.publicationRevision = revision
    if draft.published == nil && draft.base.provider != "git" { turn.createRequest = true }
    await send(Outgoing(text: text, turn: turn, suggested: true))
  }

  /// Gives a chat without one the repository to work in, and goes on with the request there if
  /// the agent proposed it for a change.
  func attach(_ repository: SelectedRepo, discovery: DiscoveryRepository?, start: Bool) async {
    guard let app, let client, let version = task?.chat?.scopeVersion, !attaching else { return }
    let turn = task?.turns ?? 1
    attaching = true
    sendError = nil
    defer { attaching = false }
    do {
      let refs = try await app.resolve([repository])
      guard app.catalog?.chatWorkspace == true, app.catalog?.conversationsAvailable == true else {
        throw Problem("This server no longer supports adding a repository in chat.")
      }
      var input = ChatRepositoriesInput(version: version, repositories: refs)
      input.expected = discovery.map {
        .init(provider: $0.provider, slug: $0.slug, sha: $0.sha, turn: turn)
      }
      let updated = try await client.setChatRepositories(id, input)
      app.upsert(updated)
      let scope = updated.chat?.scopeVersion
      guard scope == version + 1, updated.turns ?? 1 == turn, !start || updated.chat?.edit == true
      else {
        throw Problem("Repository attached. Review this chat before requesting changes.")
      }
      guard start else { return }
      // The original request is already in the chat. Point at it instead of repeating it.
      let name = repoTarget(tla: refs[0].tla, repo: refs[0].repo, slug: repository.slug)
      var message = MessageInput(
        text: "Go ahead and implement my request in \(name ?? repository.slug).")
      message.requestId = newID()
      message.scopeVersion = scope
      message.turn = TurnInput(intent: "edit")
      app.upsert(try await client.sendMessage(id, message))
    } catch {
      sendError = errorMessage(error)
      // A lost answer or another window may have changed the target. Never send it again.
      await loadDetail()
    }
  }

  /// Stops the turn at work, or the one that the message on its way will start.
  func cancel() async {
    if sending != nil {
      stopAsked = true
      return
    }
    guard let client, isLive || changes.publishing else { return }
    if isLive { task?.cancelling = true }
    do {
      app?.upsert(try await client.cancel(id))
    } catch {
      task?.cancelling = nil
      app?.toast(errorMessage(error), isError: true)
    }
  }

  // MARK: Queue

  func steerQueued(_ seq: Int) async {
    if await queueAction(QueueActionInput(seq: seq, action: "steer")) { revision += 1 }
  }

  func removeQueued(_ seq: Int) async {
    if editingQueued == seq { cancelEdit() }
    await queueAction(QueueActionInput(seq: seq, action: "remove"))
  }

  func beginEdit(_ message: QueuedMessage) {
    editingQueued = message.seq
    queuedText = message.text
    app?.focusComposer += 1
  }

  func cancelEdit() {
    editingQueued = nil
    queuedText = ""
  }

  func saveQueued() async {
    let text = queuedText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let seq = editingQueued, !text.isEmpty else { return }
    if await queueAction(QueueActionInput(seq: seq, action: "edit", text: text)) { cancelEdit() }
  }

  @discardableResult
  private func queueAction(_ input: QueueActionInput) async -> Bool {
    guard let client else { return false }
    do {
      app?.upsert(try await client.queueAction(id, input))
      return true
    } catch {
      app?.toast(errorMessage(error), isError: true)
      return false
    }
  }

  /// The conversation as Markdown, for pasting somewhere else.
  func markdown() -> String {
    task.map { Transcript.markdown($0, builder.items) } ?? ""
  }
}
