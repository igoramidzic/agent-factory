import AppKit
import Foundation
import Observation
import SwiftUI
import UserNotifications

/// What the glyph beside a chat in the sidebar says.
enum ChatState: Equatable {
  case none
  case needsYou
  case waiting
  case working
  case queued
  case failed
  case newResult
  case newFailure

  /// Worth a bolder row: the reader has something to look at.
  var isLoud: Bool { self == .needsYou || self == .newResult || self == .newFailure }
}

struct SidebarGroup: Identifiable, Equatable {
  var id: String
  var name: String
  var chats: [TaskDto]
}

struct SidebarChats: Equatable {
  var environments: [SidebarGroup] = []
  var other: [TaskDto] = []
}

struct Toast: Identifiable {
  let id = UUID()
  var message: String
  var isError = false
  var actionTitle: String?
  var action: (@MainActor () -> Void)?
}

/// Everything shared across the window: the connection, the chat list and where the reader is.
@MainActor
@Observable
final class AppModel {
  enum Phase: Equatable {
    case loading
    case signedOut
    case unreachable(String)
    case ready
  }

  enum Route: Hashable {
    case newChat
    case chat(String)
  }

  enum PaletteMode {
    case commands
    case themes
  }

  static let defaultServer = "http://127.0.0.1:8080"

  // Connection
  private(set) var phase: Phase = .loading
  private(set) var serverURL: String
  private(set) var client: APIClient
  private(set) var me: MeResponse?
  private(set) var catalog: CatalogResponse?
  private(set) var environments: [WorkspaceEnvironment] = []
  private(set) var streamConnected = false

  // Chats
  private(set) var tasks: [TaskDto] = []
  private(set) var tasksLoaded = false
  private(set) var nextCursor: String?
  private(set) var loadingMore = false
  private(set) var seen: SeenResults
  var route: Route = .newChat {
    didSet { if route != oldValue { routeChanged(from: oldValue) } }
  }

  // New chat
  var draft = NewChatDraft() {
    didSet { if draft != oldValue { saveDraft() } }
  }
  private(set) var creating = false
  var createError: String?

  // Window
  var theme: ThemeID {
    didSet { Storage.defaults.set(theme.rawValue, forKey: Storage.Key.theme) }
  }
  /// While the theme list is open, the one under the cursor is previewed.
  var previewTheme: ThemeID?
  var sidebarCollapsed: Bool {
    didSet { Storage.defaults.set(sidebarCollapsed, forKey: Storage.Key.sidebarCollapsed) }
  }
  var folded: Set<String> {
    didSet { Storage.defaults.set(Array(folded), forKey: Storage.Key.sidebarFolded) }
  }
  /// "updated" or "created".
  var sort: String {
    didSet { Storage.defaults.set(sort, forKey: Storage.Key.sidebarSort) }
  }
  var detailsOpen: Bool {
    didSet { Storage.defaults.set(detailsOpen, forKey: Storage.Key.detailsOpen) }
  }
  var notificationsEnabled: Bool {
    didSet { Storage.defaults.set(notificationsEnabled, forKey: Storage.Key.notifications) }
  }
  var palette: PaletteMode? {
    didSet { if palette != oldValue { paletteQuery = "" } }
  }
  /// What is typed into the search box.
  var paletteQuery = ""
  var shortcutsOpen = false
  var modelPickerOpen = false
  var repositoryPickerOpen = false
  var environmentPickerOpen = false
  /// The details behind the header's button, where they do not fit beside the chat.
  var detailsPopoverOpen = false
  /// The open popover or menu.
  let floating = Floating()
  /// How wide the side panel was dragged. Nil until it is: then it takes a little under half.
  private(set) var panelWidth: CGFloat? {
    didSet {
      if let panelWidth {
        Storage.defaults.set(Double(panelWidth), forKey: Storage.Key.panelWidth)
      } else {
        Storage.defaults.removeObject(forKey: Storage.Key.panelWidth)
      }
    }
  }
  /// The window's width, which decides whether there is room beside a chat.
  var windowWidth: CGFloat = 1280
  private(set) var toasts: [Toast] = []
  /// Bumped to ask the message box to take the keyboard.
  var focusComposer = 0
  /// Bumped to ask the open chat to scroll to its end.
  var jumpToLatest = 0
  /// Where a pane's header can start without running under the window's buttons.
  var titleInset: CGFloat = 92

  @ObservationIgnored private var chats: [String: ChatModel] = [:]
  @ObservationIgnored private var recentChats: [String] = []
  @ObservationIgnored private var updates: Task<Void, Never>?
  @ObservationIgnored private var reloading = false
  @ObservationIgnored private var retry: (key: String, id: String)?

  init() {
    let defaults = Storage.defaults
    let server = defaults.string(forKey: Storage.Key.server) ?? Self.defaultServer
    serverURL = server
    client = APIClient(
      baseURL: URL(string: server) ?? URL(string: Self.defaultServer)!,
      token: Keychain.token(for: server))
    theme = ThemeID(rawValue: defaults.string(forKey: Storage.Key.theme) ?? "") ?? .system
    sidebarCollapsed = defaults.bool(forKey: Storage.Key.sidebarCollapsed)
    folded = Set(defaults.stringArray(forKey: Storage.Key.sidebarFolded) ?? [])
    sort = defaults.string(forKey: Storage.Key.sidebarSort) ?? "updated"
    // Details are listed until they are hidden, as on the web.
    detailsOpen = defaults.object(forKey: Storage.Key.detailsOpen) as? Bool ?? true
    let width = defaults.double(forKey: Storage.Key.panelWidth)
    panelWidth = width >= Layout.narrowestPane ? CGFloat(width) : nil
    notificationsEnabled = defaults.bool(forKey: Storage.Key.notifications)
    seen = SeenResults(since: "")
  }

  var user: UserDto? { me?.user }
  var hasToken: Bool { !(client.token ?? "").isEmpty }
  var activeTheme: ThemeID { previewTheme ?? theme }

  // MARK: Connection

  func connect() async {
    phase = .loading
    updates?.cancel()
    do {
      let me = try await client.me()
      self.me = me
      seen = SeenResults.load(user: me.user.id)
      draft = Storage.load(NewChatDraft.self, Storage.Key.draft(me.user.id)) ?? NewChatDraft()
      phase = .ready
      startUpdates()
      async let catalog: Void = loadCatalog()
      async let tasks: Void = reloadTasks()
      _ = await (catalog, tasks)
    } catch let error as APIError where error.isUnauthorized {
      phase = .signedOut
    } catch {
      phase = .unreachable(errorMessage(error))
    }
  }

  /// Returns what went wrong, or nil once signed in.
  func signIn(server: String, token: String) async -> String? {
    let address = server.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: #"/+$"#, with: "", options: .regularExpression)
    guard let url = URL(string: address), url.scheme == "http" || url.scheme == "https",
      url.host != nil
    else { return "Enter the server's address, starting with http:// or https://." }
    var secret = token.trimmingCharacters(in: .whitespacesAndNewlines)
    do {
      // Anything that is not one of the factory's own tokens is a GitLab token to trade in.
      if !secret.isEmpty && !secret.hasPrefix("af_") {
        secret = try await APIClient(baseURL: url, token: nil).gitlabLogin(token: secret)
      }
      let candidate = APIClient(baseURL: url, token: secret.isEmpty ? nil : secret)
      _ = try await candidate.me()
      Storage.defaults.set(address, forKey: Storage.Key.server)
      Keychain.setToken(secret.isEmpty ? nil : secret, for: address)
      serverURL = address
      client = candidate
      reset()
      await connect()
      return nil
    } catch let error as APIError where error.isUnauthorized {
      return secret.isEmpty
        ? "This server needs a token." : "The API does not accept that token."
    } catch {
      return errorMessage(error)
    }
  }

  func signOut() async {
    let old = client
    Keychain.setToken(nil, for: serverURL)
    client = APIClient(baseURL: old.baseURL, token: nil)
    reset()
    if old.token != nil { await old.logout() }
    await connect()
  }

  private func reset() {
    updates?.cancel()
    for chat in chats.values { chat.stop() }
    chats = [:]
    recentChats = []
    tasks = []
    tasksLoaded = false
    nextCursor = nil
    catalog = nil
    environments = []
    me = nil
    route = .newChat
  }

  private func loadCatalog() async {
    do {
      let catalog = try await client.catalog()
      self.catalog = catalog
      if catalog.workspaceEnvironments == true {
        environments = (try? await client.environments()) ?? environments
      }
    } catch {
      toast("Could not load repositories. \(errorMessage(error))", isError: true)
    }
  }

  func refresh() async {
    async let catalog: Void = loadCatalog()
    async let tasks: Void = reloadTasks()
    _ = await (catalog, tasks)
    if case .chat(let id) = route { chats[id]?.start() }
  }

  // MARK: Chat list

  private func reloadTasks() async {
    guard !reloading else { return }
    reloading = true
    defer { reloading = false }
    do {
      let page = try await client.tasks()
      // Keep older pages already loaded; the first page is the freshest view of the rest.
      let fresh = Set(page.tasks.map(\.id))
      let oldest = page.tasks.map(\.createdAt).min() ?? ""
      let older = tasksLoaded ? tasks.filter { !fresh.contains($0.id) && $0.createdAt < oldest } : []
      tasks = page.tasks.filter { $0.archivedAt == nil } + older
      if older.isEmpty { nextCursor = cursor(after: page) }
      tasksLoaded = true
      markOpenChatSeen()
    } catch let error as APIError where error.isUnauthorized {
      phase = .signedOut
    } catch {
      if !tasksLoaded { toast("Could not load chats. \(errorMessage(error))", isError: true) }
    }
  }

  private func cursor(after page: TaskPage) -> String? {
    page.nextCursor ?? (page.tasks.count >= APIClient.pageSize ? page.tasks.last?.createdAt : nil)
  }

  func loadMore() async {
    guard let before = nextCursor, !loadingMore else { return }
    loadingMore = true
    defer { loadingMore = false }
    guard let page = try? await client.tasks(before: before) else { return }
    let known = Set(tasks.map(\.id))
    tasks += page.tasks.filter { !known.contains($0.id) && $0.archivedAt == nil }
    nextCursor = cursor(after: page)
  }

  private func startUpdates() {
    updates?.cancel()
    let client = client
    updates = Task { [weak self] in
      do {
        try await EventStream.follow(
          request: { client.taskUpdatesRequest() },
          decode: { try? JSONDecoder().decode(TaskUpdate.self, from: $0) },
          onOpen: { self?.streamConnected = true },
          onMessage: { update in self?.apply(update) }
        )
      } catch let error as APIError where error.isUnauthorized {
        self?.phase = .signedOut
      } catch {}
      self?.streamConnected = false
    }
  }

  private func apply(_ update: TaskUpdate) {
    switch update.kind {
    case "sync":
      // After a gap the list may have moved on without us.
      if tasksLoaded { Task { await reloadTasks() } }
    case "upsert":
      if let task = update.task { upsert(task) }
    case "deleted":
      if let id = update.id { remove(id) }
    default:
      break
    }
  }

  /// Merges a fresher copy of a chat into the list and into its open view.
  func upsert(_ task: TaskDto) {
    chats[task.id]?.taskUpdated(task)
    guard task.isMine else { return }
    if task.archivedAt != nil {
      tasks.removeAll { $0.id == task.id }
      return
    }
    var row = task
    row.activity = nil
    if let index = tasks.firstIndex(where: { $0.id == task.id }) {
      let old = tasks[index]
      guard task.updatedAt >= old.updatedAt else { return }
      if old != row { tasks[index] = row }
      announce(row, previous: old)
    } else {
      tasks.insert(row, at: 0)
    }
    markOpenChatSeen()
  }

  private func remove(_ id: String) {
    tasks.removeAll { $0.id == id }
    chats[id]?.stop()
    chats[id] = nil
    if route == .chat(id) { route = .newChat }
  }

  /// The chats as the sidebar lists them.
  var sidebarChats: SidebarChats {
    let key: (TaskDto) -> String = sort == "created" ? { $0.createdAt } : { $0.lastActivity }
    let ordered = tasks.sorted { key($0) > key($1) }
    guard catalog?.workspaceEnvironments == true, catalog?.chatWorkspace == true else {
      return SidebarChats(other: ordered)
    }
    var groups: [String: SidebarGroup] = [:]
    var order: [String] = []
    var other: [TaskDto] = []
    for task in ordered {
      guard let environment = task.environment else {
        other.append(task)
        continue
      }
      let id = "environment:" + environment.id
      if groups[id] == nil {
        let saved = environments.first { $0.id == environment.id }
        groups[id] = SidebarGroup(id: id, name: saved?.name ?? environment.name, chats: [])
        order.append(id)
      }
      groups[id]?.chats.append(task)
    }
    return SidebarChats(environments: order.compactMap { groups[$0] }, other: other)
  }

  /// Every chat in the order the sidebar shows them, for moving between chats by keyboard.
  var orderedChats: [TaskDto] {
    let chats = sidebarChats
    return chats.environments.flatMap(\.chats) + chats.other
  }

  func state(of task: TaskDto) -> ChatState {
    switch task.displayStatus {
    case "awaiting_input": return task.isMine ? .needsYou : .waiting
    case "running": return .working
    case "queued": return .queued
    default: break
    }
    if seen.isNew(task) && route != .chat(task.id) {
      return task.status == "failed" ? .newFailure : .newResult
    }
    return task.status == "failed" ? .failed : .none
  }

  /// A green dot on "New chat" when something finished that has not been opened.
  var hasUnread: Bool { tasks.contains { state(of: $0).isLoud } }

  private func markOpenChatSeen() {
    guard case .chat(let id) = route, let user = user?.id,
      let task = tasks.first(where: { $0.id == id })
    else { return }
    var next = seen
    if next.mark(task, user: user) { seen = next }
  }

  // MARK: Navigation

  var currentChat: ChatModel? {
    if case .chat(let id) = route { chat(id) } else { nil }
  }

  /// Whether the page on screen has a model control for ⇧⌘M to open.
  var hasModelPicker: Bool {
    if case .chat(let id) = route { return chats[id]?.task?.chat?.models != nil }
    guard let models = catalog?.taskModels else { return false }
    return catalog?.conversationsAvailable == true || models.available.count > 1
  }

  /// What the new chat will be sent with.
  var draftModel: ModelPicker.Value? {
    guard let models = catalog?.taskModels else { return nil }
    return ModelPicker.Value(
      models: models, choice: ModelLadder.current(models, saved: draft.selection))
  }

  // MARK: Panels

  /// Below this the sidebar leaves no room beside the conversation: details go behind their
  /// button and the side panel covers the chat.
  var wideWindow: Bool { windowWidth >= Layout.sideBySide }

  /// The width of the page beside the sidebar, once the sidebar has finished sliding.
  var pageWidth: CGFloat {
    max(0, (windowWidth - (sidebarCollapsed ? 0 : Layout.sidebarWidth)).rounded())
  }

  /// The panel's width beside a page `area` wide: what was dragged, or a little under half.
  func panelWidth(in area: CGFloat) -> CGFloat {
    if let panelWidth {
      return max(Layout.narrowestPane, min(panelWidth, area - Layout.narrowestPane))
    }
    return min(max(416, area * 0.45), 1024)
  }

  /// Neither side is dragged narrower than `Layout.narrowestPane`. Nil forgets the choice.
  func resizePanel(to width: CGFloat?, in area: CGFloat) {
    guard let width else {
      panelWidth = nil
      return
    }
    panelWidth = max(Layout.narrowestPane, min(width, area - Layout.narrowestPane)).rounded()
  }

  func setPanel(_ state: ChatModel.PanelState) {
    guard let chat = currentChat, chat.panel != state else { return }
    withAnimation(.panel) { chat.panel = state }
  }

  func togglePanel() {
    setPanel(currentChat?.panel == .closed ? .open : .closed)
  }

  /// Opens the panel on one of its tools.
  func openPanel(_ tool: PanelTool) {
    guard let chat = currentChat else { return }
    chat.panelTab = tool
    if chat.panel == .closed { setPanel(.open) }
  }

  func toggleDetails() {
    if wideWindow {
      withAnimation(.easeOut(duration: 0.2)) { detailsOpen.toggle() }
    } else {
      detailsPopoverOpen.toggle()
    }
  }

  /// Whether something has the page covered, so the message box must not take keys.
  var composerLocked: Bool {
    if palette != nil || shortcutsOpen || floating.isOpen { return true }
    guard let chat = currentChat else { return false }
    return chat.panel == .full || (chat.panel == .open && !wideWindow)
  }

  /// Escape steps back: a sheet closes, a panel that fills the page goes back beside it, and
  /// a panel beside the page closes unless someone is writing a message. Returns whether it
  /// did anything.
  func escape(typing: Bool) -> Bool {
    if shortcutsOpen {
      shortcutsOpen = false
      return true
    }
    guard palette == nil, let chat = currentChat, chat.panel != .closed else { return false }
    if chat.panel == .full && wideWindow {
      setPanel(.open)
      return true
    }
    if typing { return false }
    setPanel(.closed)
    return true
  }

  /// Whether the new-chat page offers repositories for ⇧⌘O to open.
  var hasRepositoryPicker: Bool {
    route == .newChat && (catalog?.chatWorkspace == true || catalog?.conversationsAvailable != true)
  }

  /// What the menu bar needs to know, as one value the window publishes for it.
  var menuState: MenuState {
    var state = MenuState()
    state.ready = phase == .ready
    guard state.ready else { return state }
    state.sidebarCollapsed = sidebarCollapsed
    state.detailsOpen = wideWindow ? detailsOpen : detailsPopoverOpen
    state.chats = orderedChats.prefix(9).map { MenuState.Entry(id: $0.id, title: $0.title) }
    if case .chat(let id) = route {
      let task = chats[id]?.task ?? tasks.first { $0.id == id }
      state.chatOpen = true
      state.panelOpen = chats[id]?.panel != .closed && chats[id] != nil
      state.live = chats[id]?.isLive ?? task?.isLive ?? false
      state.canArchive = task.map { $0.isMine && !$0.isActive } ?? false
    }
    return state
  }

  /// The model behind an open chat. A few recent ones are kept so switching back is instant.
  func chat(_ id: String) -> ChatModel {
    if let known = chats[id] { return known }
    let model = ChatModel(id: id, app: self, task: tasks.first { $0.id == id })
    chats[id] = model
    return model
  }

  private func routeChanged(from old: Route) {
    if case .chat(let id) = old { chats[id]?.stop() }
    guard case .chat(let id) = route else { return }
    chat(id).start()
    recentChats.removeAll { $0 == id }
    recentChats.append(id)
    while recentChats.count > 8 {
      let dropped = recentChats.removeFirst()
      chats[dropped]?.stop()
      chats[dropped] = nil
    }
    markOpenChatSeen()
  }

  func newChat() {
    route = .newChat
    palette = nil
    focusComposer += 1
  }

  func open(_ id: String) {
    route = .chat(id)
    palette = nil
    focusComposer += 1
  }

  /// Moves to the next or previous chat in sidebar order.
  func step(_ offset: Int) {
    let chats = orderedChats
    guard !chats.isEmpty else { return }
    guard case .chat(let id) = route, let index = chats.firstIndex(where: { $0.id == id }) else {
      open(offset > 0 ? chats[0].id : chats[chats.count - 1].id)
      return
    }
    open(chats[(index + offset + chats.count) % chats.count].id)
  }

  func openChat(at index: Int) {
    let chats = orderedChats
    if chats.indices.contains(index) { open(chats[index].id) }
  }

  // MARK: Actions

  func createChat() async {
    let text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !creating else { return }
    guard let catalog else {
      createError = "Still loading. Try again in a moment."
      return
    }
    let primary = draft.repos.first
    let context = Array(draft.repos.dropFirst().prefix(NewChatDraft.maxContextRepos))
    // The web sends the model whenever there is a choice of them, and the thinking level
    // where the control offers one.
    let choice = draftModel
    let conversation = catalog.conversationsAvailable == true
    let model = choice?.choice.model
    let effort =
      conversation || (choice?.models.available.count ?? 0) > 2 ? choice?.choice.effort : nil
    creating = true
    createError = nil
    defer { creating = false }
    do {
      let task: TaskDto
      if catalog.conversationsAvailable == true {
        var input = ConversationInput(
          requestId: "",
          prompt: text,
          repo: primary?.repo,
          tla: primary?.tla,
          model: model,
          effort: effort,
          contextRepos: primary == nil || context.isEmpty ? nil : context.map(\.ref),
          environment: primary == nil ? nil : draft.environment
        )
        if catalog.chatModes == true {
          input.turn = TurnInput(
            intent: primary != nil && catalog.executionAvailable == true ? "edit" : "ask")
        }
        // Sending the same request again must not start a second chat.
        let key = String(decoding: (try? JSONEncoder().encode(input)) ?? Data(), as: UTF8.self)
        if retry?.key != key { retry = (key, UUID().uuidString.lowercased()) }
        input.requestId = retry?.id ?? UUID().uuidString.lowercased()
        task = try await client.createConversation(input)
      } else {
        guard let primary else {
          createError = "Choose a repository before sending."
          return
        }
        task = try await client.createTask(
          TaskInput(
            prompt: text, repo: primary.repo, tla: primary.tla, model: model, effort: effort))
      }
      retry = nil
      // Only the picker's mode carries into the chat. The server owns the model from here.
      let pinned = draft.selection.pinned == true
      draft.text = ""
      draft.selection = ModelSelection()
      upsert(task)
      let chat = ChatModel(id: task.id, app: self, task: task)
      if pinned { chat.selection.pinned = true }
      chats[task.id] = chat
      open(task.id)
    } catch {
      createError = errorMessage(error)
    }
  }

  func archive(_ task: TaskDto) async {
    do {
      let updated = try await client.archive(task.id, archived: true)
      upsert(updated)
      tasks.removeAll { $0.id == task.id }
      if route == .chat(task.id) { route = .newChat }
      toast("Chat archived", actionTitle: "Undo") { [weak self] in
        Task { await self?.restore(task) }
      }
    } catch {
      toast(errorMessage(error), isError: true)
    }
  }

  private func restore(_ task: TaskDto) async {
    do {
      upsert(try await client.archive(task.id, archived: false))
      toast("Chat restored")
    } catch {
      toast(errorMessage(error), isError: true)
    }
  }

  func copy(_ text: String, message: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    toast(message)
  }

  private func saveDraft() {
    guard let user = user?.id else { return }
    Storage.save(draft, Storage.Key.draft(user))
  }

  // MARK: Repositories

  /// Every repository in the catalog, flat, for the picker.
  var repositories: [SelectedRepo] {
    (catalog?.tlas ?? []).flatMap { tla in
      tla.repos.map { SelectedRepo(tla: tla.key, repo: $0.name, slug: $0.slug) }
    }
  }

  func select(environment: WorkspaceEnvironment?) {
    guard let environment else {
      draft.environment = nil
      return
    }
    let known = repositories
    draft.repos = environment.repositories.map { ref in
      known.first { $0.tla == ref.tla && $0.repo == ref.repo }
        ?? SelectedRepo(tla: ref.tla, repo: ref.repo, slug: ref.repo)
    }
    draft.environment = environment.ref
  }

  func toggle(repo: SelectedRepo) {
    // A saved environment is a fixed set. Changing it means leaving the environment.
    draft.environment = nil
    if let index = draft.repos.firstIndex(of: repo) {
      draft.repos.remove(at: index)
    } else if draft.repos.count <= NewChatDraft.maxContextRepos {
      draft.repos.append(repo)
    }
  }

  // MARK: Toasts and notifications

  func toast(
    _ message: String, isError: Bool = false, actionTitle: String? = nil,
    action: (@MainActor () -> Void)? = nil
  ) {
    let toast = Toast(message: message, isError: isError, actionTitle: actionTitle, action: action)
    toasts.append(toast)
    if toasts.count > 3 { toasts.removeFirst(toasts.count - 3) }
    let id = toast.id
    Task { [weak self] in
      try? await Task.sleep(nanoseconds: (action == nil ? 3_500 : 6_000) * 1_000_000)
      self?.dismiss(id)
    }
  }

  func dismiss(_ id: UUID) {
    toasts.removeAll { $0.id == id }
  }

  func setNotifications(_ enabled: Bool) async {
    guard enabled else {
      notificationsEnabled = false
      return
    }
    let granted =
      (try? await UNUserNotificationCenter.current().requestAuthorization(options: [
        .alert, .sound,
      ])) ?? false
    notificationsEnabled = granted
    if !granted { toast("Allow notifications for Boxes in System Settings first.", isError: true) }
  }

  /// Tells the reader when a chat finishes or asks something while they are looking elsewhere.
  private func announce(_ task: TaskDto, previous: TaskDto) {
    guard notificationsEnabled, task.displayStatus != previous.displayStatus else { return }
    let watching = NSApp.isActive && route == .chat(task.id)
    guard !watching else { return }
    let body: String
    switch task.displayStatus {
    case "awaiting_input": body = "Needs your answer"
    case "completed": body = "Finished"
    case "failed": body = "Failed"
    default: return
    }
    let content = UNMutableNotificationContent()
    content.title = task.title
    content.body = body
    content.userInfo = ["chat": task.id]
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: task.id, content: content, trigger: nil))
  }
}
