import AppKit
import Foundation
import Observation
import SwiftUI
import UserNotifications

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
    case projects
    /// The list, or one merge request of it.
    case reviews(ReviewKey?)
    case jira
    case settings(SettingsSection)
    /// A chat someone shared, by its token.
    case shared(String)
  }

  enum SettingsSection: String, CaseIterable, Hashable {
    case general, memory, skills, plugins

    var title: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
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
  private(set) var catalogError: String?
  private(set) var streamConnected = false
  /// Nil until the list has arrived.
  private(set) var projects: [Project]?
  private(set) var projectsError: String?
  let library: Library

  // Chats
  private(set) var list = ChatList()
  private(set) var tasksLoaded = false
  private(set) var hasOlder = false
  private(set) var loadingMore = false
  private(set) var seen: SeenResults
  private(set) var dismissed = Dismissed()
  /// The pull and merge requests of each chat, by its ID.
  private(set) var chatRequests: [String: [ChatRequest]] = [:]
  var route: Route = .newChat {
    didSet { if route != oldValue { routeChanged(from: oldValue) } }
  }

  // New chat
  var draft = NewChatDraft() {
    didSet { if draft != oldValue { saveDraft() } }
  }
  private(set) var creating = false
  var createError: String?
  /// The files of the unsent new chat.
  let draftFiles = ChatFiles()
  /// Stop was pressed before the new chat was there.
  private(set) var stopAsked = false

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
  var projectPickerOpen = false
  /// The project being made or edited in the dialog over the window.
  var projectEditor: ProjectEditor?
  /// The chat being shared in the dialog over the window.
  var sharing: String?
  /// The attached file being looked at.
  var filePreview: FilePreview?
  /// The chat that is deleted once that is confirmed.
  var deleting: TaskDto?
  /// The open dialog of what a chat changed.
  var panelDialog: PanelDialog?
  /// The chat whose title is being edited in the sidebar.
  var renaming: String?
  var changelogOpen = false
  let changelog = Changelog()
  /// More is being said about a rating.
  var sharingFeedback: ChatFeedback.Sharing?
  /// The dialog of a settings page: a skill's form, or a question before something is changed.
  var settingsDialog: SettingsDialog?
  /// Another service's page over the window, such as a sign-in.
  var browser: BrowserVisit?
  /// The Jira page, while an issue of it or the form for a new one is open over the window.
  var jiraDialog: JiraModel?
  /// The issue a link leads to, until the Jira page has opened it.
  var jiraIssue: Int?
  /// The details behind the header's button, where they do not fit beside the chat.
  var detailsPopoverOpen = false
  /// The open popover or menu.
  let floating = Floating()
  /// Starts saying what should change in the plan that waits, from the card that asks. Returns
  /// whether it could.
  @ObservationIgnored var revisesPlan: (() -> Bool)?
  /// Something in the side panel is being typed in.
  var panelHasKeyboard = false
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
  let toasts = Toasts()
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
  /// The list was asked for again while it was on its way.
  @ObservationIgnored private var reloadAgain = false
  @ObservationIgnored private var retry: (key: String, id: String)?
  /// Where the next page of older chats starts.
  @ObservationIgnored private var olderThan: String?
  @ObservationIgnored private var drafts = ChatDrafts()
  @ObservationIgnored private var requestPoll: Task<Void, Never>?
  /// The plan of each chat that the panel opened for by itself, by its event.
  @ObservationIgnored private var shownPlans: [String: Int] = [:]

  init() {
    let defaults = Storage.defaults
    let server = defaults.string(forKey: Storage.Key.server) ?? Self.defaultServer
    serverURL = server
    let client = APIClient(
      baseURL: URL(string: server) ?? URL(string: Self.defaultServer)!,
      token: Keychain.token(for: server))
    self.client = client
    library = Library(client: client)
    theme = ThemeID(rawValue: defaults.string(forKey: Storage.Key.theme) ?? "") ?? .system
    sidebarCollapsed = defaults.bool(forKey: Storage.Key.sidebarCollapsed)
    // Projects were environments before, under the same IDs.
    folded = Set(
      (defaults.stringArray(forKey: Storage.Key.sidebarFolded) ?? []).map {
        $0.replacingOccurrences(
          of: "^(section:)?environments?", with: "$1project", options: .regularExpression)
      })
    sort = defaults.string(forKey: Storage.Key.sidebarSort) ?? "updated"
    // Details are listed until they are hidden, as on the web.
    detailsOpen = defaults.object(forKey: Storage.Key.detailsOpen) as? Bool ?? true
    let width = defaults.double(forKey: Storage.Key.panelWidth)
    panelWidth = width >= Layout.narrowestPane ? CGFloat(width) : nil
    notificationsEnabled = defaults.bool(forKey: Storage.Key.notifications)
    seen = SeenResults(since: "")
    TaskNotices.shared.start(self)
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
      dismissed = Dismissed.load(user: me.user.id)
      changelog.load(user: me.user.id)
      drafts = Storage.load(ChatDrafts.self, Storage.Key.chatDrafts(me.user.id)) ?? ChatDrafts()
      draft = Storage.load(NewChatDraft.self, Storage.Key.draft(me.user.id)) ?? NewChatDraft()
      phase = .ready
      library.reset(client: client)
      startUpdates()
      followRequests()
      async let catalog: Void = loadCatalog()
      async let tasks: Void = reloadTasks()
      _ = await (catalog, tasks)
    } catch let error as APIError where error.isUnauthorized {
      phase = .signedOut
    } catch {
      phase = .unreachable(errorMessage(error))
    }
  }

  /// The server's address as it is kept, or nil where it is none.
  static func address(_ typed: String) -> URL? {
    let address = typed.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: #"/+$"#, with: "", options: .regularExpression)
    guard let url = URL(string: address), url.scheme == "http" || url.scheme == "https",
      url.host != nil
    else { return nil }
    return url
  }

  /// Returns what went wrong, or nil once signed in.
  func signIn(server: String, token: String) async -> String? {
    guard let url = Self.address(server) else {
      return "Enter the server's address, starting with http:// or https://."
    }
    var secret = token.trimmingCharacters(in: .whitespacesAndNewlines)
    do {
      // Anything that is not one of the factory's own tokens is a GitLab token to trade in.
      if !secret.isEmpty && !secret.hasPrefix("af_") {
        secret = try await APIClient(baseURL: url, token: nil).gitlabLogin(token: secret)
      }
      try await use(token: secret.isEmpty ? nil : secret, at: url)
      return nil
    } catch let error as APIError where error.isUnauthorized {
      return secret.isEmpty
        ? "This server needs a token." : "The API does not accept that token."
    } catch {
      return errorMessage(error)
    }
  }

  /// Goes on with a token the server gave out, once it proves to work.
  func use(token: String?, at url: URL) async throws {
    let candidate = APIClient(baseURL: url, token: token)
    _ = try await candidate.me()
    let address = url.absoluteString
    // Someone whose sign-in had ended goes on where they were.
    let place = address == serverURL ? route : .newChat
    Storage.defaults.set(address, forKey: Storage.Key.server)
    Keychain.setToken(token, for: address)
    serverURL = address
    client = candidate
    reset()
    route = place
    await connect()
  }

  func signOut() async {
    let old = client
    BrowserVisit.forget()
    Keychain.setToken(nil, for: serverURL)
    client = APIClient(baseURL: old.baseURL, token: nil)
    reset()
    if old.token != nil { await old.logout() }
    await connect()
  }

  private func reset() {
    updates?.cancel()
    requestPoll?.cancel()
    for chat in chats.values { chat.stop() }
    chats = [:]
    recentChats = []
    list = ChatList()
    tasksLoaded = false
    hasOlder = false
    olderThan = nil
    chatRequests = [:]
    catalog = nil
    catalogError = nil
    projects = nil
    projectsError = nil
    projectEditor = nil
    sharing = nil
    settingsDialog = nil
    draftFiles.clear()
    me = nil
    route = .newChat
  }

  /// Something about the person changed, such as what is connected.
  func reloadMe() async {
    if let me = try? await client.me() { self.me = me }
  }

  func loadCatalog() async {
    do {
      take(try await client.catalog())
      if catalog?.projectsAvailable == true { await loadProjects() }
    } catch {
      if isCancellation(error) { return }
      catalogError = errorMessage(error)
      if catalog == nil {
        toast("Could not load repositories. \(errorMessage(error))", isError: true)
      }
    }
  }

  func take(_ catalog: CatalogResponse) {
    if self.catalog != catalog { self.catalog = catalog }
    catalogError = nil
  }

  func loadProjects() async {
    do {
      projects = try await client.projects()
      projectsError = nil
    } catch {
      if !isCancellation(error) { projectsError = errorMessage(error) }
    }
  }

  func take(_ projects: [Project]) {
    self.projects = projects
    projectsError = nil
  }

  /// Bumped with every refresh, for pages that read what they show themselves.
  private(set) var refreshes = 0

  func refresh() async {
    refreshes += 1
    async let catalog: Void = loadCatalog()
    async let tasks: Void = reloadTasks()
    async let requests: Void = loadRequests()
    _ = await (catalog, tasks, requests)
    if case .chat(let id) = route { chats[id]?.start() }
  }

  // MARK: Chat list

  private func reloadTasks() async {
    guard !reloading else {
      reloadAgain = true
      return
    }
    reloading = true
    defer { reloading = false }
    repeat {
      reloadAgain = false
      await readTasks()
    } while reloadAgain
  }

  private func readTasks() async {
    let asked = client
    // Whoever signed in meanwhile has other chats, and asks for them again.
    var current: Bool { asked.baseURL == client.baseURL && asked.token == client.token }
    let start = list
    do {
      let page = try await asked.tasks(activity: true)
      guard current else { return }
      let rows = Self.rows(of: page)
      let before = list
      let next = before.refreshed(
        by: rows, oldest: page.tasks.map(\.createdAt).min() ?? "", since: start)
      list = next.list
      if !tasksLoaded || !next.hasOlder { older(after: page) }
      for row in rows {
        guard let now = list[row.id] else { continue }
        if let known = before[row.id] { announce(now, previous: known) }
        chats[row.id]?.taskUpdated(now)
      }
      tasksLoaded = true
      markOpenChatSeen()
    } catch let error as APIError where error.isUnauthorized {
      if current { phase = .signedOut }
    } catch {
      if current, !tasksLoaded {
        toast("Could not load chats. \(errorMessage(error))", isError: true)
      }
    }
  }

  /// Every row a page holds: its chats, older ones still at work, and their sub-agents. What
  /// was called last is only shown of sub-agents.
  private static func rows(of page: TaskPage) -> [TaskDto] {
    let chats = (page.tasks + (page.olderActive ?? [])).map { task in
      var row = task
      if row.agent == nil { row.activity = nil }
      return row
    }
    return chats + (page.agents ?? [])
  }

  private func older(after page: TaskPage) {
    olderThan = page.tasks.count >= APIClient.pageSize ? page.tasks.last?.createdAt : nil
    hasOlder = olderThan != nil
  }

  func loadMore() async {
    guard let before = olderThan, !loadingMore else { return }
    loadingMore = true
    defer { loadingMore = false }
    do {
      let page = try await client.tasks(before: before, activity: true)
      list = ChatList(list.all + Self.rows(of: page))
      older(after: page)
    } catch {
      if !isCancellation(error) {
        toast("Could not load older chats. \(errorMessage(error))", isError: true)
      }
    }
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
      // After a gap the list may have moved on without us. So it may have since it was asked
      // for, where that was before the stream was open.
      Task { await reloadTasks() }
    case "upsert":
      if let task = update.task { upsert(task) }
    case "activity":
      if let id = update.id, let activity = update.activity { list.setActivity(id, activity) }
    case "deleted":
      if let id = update.id { remove(id) }
    default:
      break
    }
  }

  /// Merges a fresher copy of a chat into the list and into its open view.
  func upsert(_ task: TaskDto) {
    chats[task.id]?.taskUpdated(task)
    if task.archivedAt != nil {
      list.remove(task.id)
      // An archived chat is out of the way: archiving it, here or elsewhere, leaves its page.
      if route == .chat(task.id) { route = .newChat }
      return
    }
    var row = task
    if row.agent == nil { row.activity = nil }
    let known = list[task.id]
    if row.agent != nil && row.activity == nil && row.status == known?.status {
      row.activity = known?.activity
    }
    guard known != nil || belongs(row) else { return }
    guard list.put(row) else { return }
    if let known {
      announce(row, previous: known)
      if let finished = row.finishedAt, finished > known.finishedAt ?? "" {
        Task { await loadRequests() }
      }
    }
    markOpenChatSeen()
  }

  /// Of what is older than the loaded history, only work under way is worth a row.
  private func belongs(_ task: TaskDto) -> Bool {
    if let parent = task.agent?.parentId { return list[parent] != nil || task.isLive }
    guard let olderThan else { return true }
    return task.createdAt >= olderThan || task.isLive
  }

  private func remove(_ id: String) {
    list.remove(id)
    chats[id]?.stop()
    chats[id] = nil
    if route == .chat(id) { route = .newChat }
  }

  // MARK: Pull and merge requests

  /// They change on their host without a word to the app, so they are asked for now and then.
  private func followRequests() {
    requestPoll?.cancel()
    requestPoll = Task { [weak self] in
      while !Task.isCancelled {
        await self?.loadRequests()
        let checking = self?.chatRequests.values.joined().contains(where: \.isChecking) ?? false
        try? await Task.sleep(for: .seconds(checking ? 20 : 60))
        // Nobody looks at a window that is out of sight.
        while !Task.isCancelled, NSApp.occlusionState.contains(.visible) == false {
          try? await Task.sleep(for: .seconds(5))
        }
      }
    }
  }

  func loadRequests() async {
    guard let requests = try? await client.chatRequests() else { return }
    let next = Dictionary(grouping: requests, by: \.chatId)
    if next != chatRequests { chatRequests = next }
  }

  /// The chats as the sidebar lists them.
  var sidebarChats: SidebarChats {
    guard catalog?.projectsAvailable != false else {
      return SidebarChats(chats: list.chats, projects: [], sort: sort)
    }
    return SidebarChats(chats: list.chats, projects: projects, sort: sort)
  }

  /// Every chat in the order the sidebar shows them, for moving between chats by keyboard.
  var orderedChats: [TaskDto] { sidebarChats.ordered }

  /// What a chat says for itself, without its sub-agents.
  private func ownState(_ task: TaskDto) -> ChatState {
    switch task.status {
    case "running": return .working
    case "queued": return .queued
    default: break
    }
    // It waits for a decision, also once the plan has been read.
    if task.planReady == true { return .planReady }
    if isUnread(task) { return task.status == "failed" ? .newFailure : .newResult }
    return task.status == "failed" ? .failed : .none
  }

  /// A sub-agent reports to the chat that started it, so its result is news there, never here.
  private func isUnread(_ task: TaskDto) -> Bool {
    let open = route == .chat(task.id) && !seen.isMarkedUnread(task.id)
    return !task.isLive && task.agent == nil && !open && seen.isNew(task)
  }

  /// What a chat's row says for itself and the sub-agents it started, which have no rows. Only
  /// those still at it count: how one ended is for its chat to deal with.
  func state(of task: TaskDto) -> ChatState {
    let own = ownState(task)
    guard let agents = list.agents[task.id], !agents.isEmpty else { return own }
    let active = agents.map(ownState).filter { $0 == .working || $0 == .queued }
    let pressing = ChatState.pressing([own] + active)
    return pressing == .none ? own : pressing
  }

  /// A dot on "New chat" when something finished that has not been opened.
  var hasUnread: Bool { list.chats.contains(where: isUnread) }

  private func markOpenChatSeen() {
    guard case .chat(let id) = route, NSApp?.isActive == true else { return }
    markSeen(id)
  }

  /// Called too when the window comes to the front: until then nobody has looked.
  func markSeen(_ id: String? = nil) {
    var opened = id
    if opened == nil, case .chat(let current) = route { opened = current }
    guard let opened, let user = user?.id, let task = list[opened] else { return }
    var next = seen
    if next.mark(task, user: user) { seen = next }
  }

  func canMarkUnread(_ task: TaskDto) -> Bool {
    task.finishedAt != nil && (task.status == "completed" || task.status == "failed")
      && !seen.isNew(task)
  }

  func setUnread(_ task: TaskDto, _ unread: Bool) {
    guard let user = user?.id else { return }
    var next = seen
    if unread { next.markUnread(task.id, user: user) } else { _ = next.mark(task, user: user) }
    seen = next
  }

  /// Puts away a suggestion, for good.
  func dismiss(_ id: String) {
    guard let user = user?.id else { return }
    dismissed.add(id, user: user)
  }

  // MARK: Navigation

  var currentChat: ChatModel? {
    if case .chat(let id) = route { chat(id) } else { nil }
  }

  /// Whether the page on screen has a model control for ⇧⌘M to open.
  var hasModelPicker: Bool {
    switch route {
    case .chat(let id): chats[id]?.task?.chat?.models != nil
    case .newChat: catalog?.taskModels != nil
    default: false
    }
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

  /// A dialog covers the page.
  var dialogOpen: Bool {
    projectEditor != nil || sharing != nil || deleting != nil || changelogOpen
      || sharingFeedback != nil || settingsDialog != nil || browser != nil || jiraDialog != nil
      || panelDialog != nil || filePreview != nil
  }

  func setPanel(_ state: PanelModel.State) {
    guard let chat = currentChat, chat.panel.state != state else { return }
    withAnimation(.panel) { chat.panel.state = state }
    if state == .open || state == .full { chat.panelShown() }
  }

  func togglePanel() {
    setPanel(currentChat?.panel.state == .closed ? .open : .closed)
  }

  /// Opens the panel on one of its tools, or on the side chat, document or skill with this ID.
  func openPanel(_ tool: PanelTool, _ id: String? = nil) {
    guard let chat = currentChat else { return }
    chat.panel.show(PanelTab(tool, id))
    if chat.panel.state == .closed { setPanel(.open) } else { chat.panelShown() }
  }

  /// Shows the changes of a repository, from one of its files on.
  func openChanges(_ repository: RepoRef? = nil, path: String? = nil) {
    guard let chat = currentChat else { return }
    if let repository { chat.panel.repository = repository }
    chat.panel.aim(at: path)
    openPanel(.changes)
  }

  func openSkill(_ name: String) {
    guard let chat = currentChat else { return }
    chat.panel.show(.skill(name))
    if chat.panel.state == .closed { setPanel(.open) }
  }

  func openDocument(_ id: String, version: Int? = nil) {
    currentChat?.panel.versions[id] = version
    openPanel(.document, id)
  }

  /// Shows one of the chat's plans, or the latest.
  func openPlan(_ seq: Int? = nil) {
    currentChat?.panel.plan = seq
    openPanel(.plan)
  }

  /// Shows the plan that waits for a decision, once: as it comes in, or on the first visit
  /// after. It then stays put away.
  func showWaitingPlan(in chat: ChatModel) {
    guard chat.loaded, let seq = chat.waitingPlan?.seq, shownPlans[chat.id] != seq else { return }
    shownPlans[chat.id] = seq
    if opensItself(chat) { openPlan() }
  }

  /// Shows a chat's sub-agents, or one of them.
  func openAgents(_ id: String? = nil) {
    currentChat?.panel.agent = id
    openPanel(.agents)
  }

  /// Whether a request can be read beside the open chat, rather than only on its host.
  func opensBeside(_ link: RequestLink) -> Bool {
    guard let task = currentChat?.task, task.requestsProvider != nil,
      let home = task.repoUrl?.replacingOccurrences(
        of: #"/+$"#, with: "", options: .regularExpression)
    else { return false }
    return link.url.hasPrefix(home + "/")
  }

  /// Opens a request beside the chat where its repository can be read, or on its host.
  func openRequest(_ link: RequestLink) {
    if opensBeside(link) {
      currentChat?.panel.request = link
      openPanel(.requests)
    } else if let url = URL(string: link.url) {
      NSWorkspace.shared.open(url)
    }
  }

  /// A document the agent just started.
  func showWritten(_ id: String, in chat: ChatModel) {
    if opensItself(chat) { openDocument(id) }
  }

  /// Whether the panel may open without being asked to. Only where that leaves the chat in view,
  /// and never over something being typed in the panel.
  private func opensItself(_ chat: ChatModel) -> Bool {
    route == .chat(chat.id) && wideWindow && !chat.isSetup && chat.panel.state != .full
      && !(NSApp.keyWindow?.firstResponder is NSTextView && panelHasKeyboard)
  }

  /// Follows a link in something that was said: a skill or an issue opens here, and so does a
  /// chat on this server. The rest is for the browser.
  func follow(_ url: URL) -> OpenURLAction.Result {
    if url.scheme == TextLinks.skillScheme {
      openSkill(String(url.absoluteString.dropFirst(TextLinks.skillScheme.count + 1)))
      return .handled
    }
    let address = url.absoluteString
    let path = address.hasPrefix(serverURL + "/") ? String(address.dropFirst(serverURL.count)) : address
    if let issue = path.wholeMatch(of: /\/jira\?issue=([1-9]\d*)/),
      let page = URL(string: serverURL + path)
    {
      guard me?.jiraDemo == true else { return .systemAction(page) }
      openJira(issue: Int(issue.1))
      return .handled
    }
    if let chat = path.wholeMatch(of: /\/c\/([0-9a-f-]{36})/) {
      open(String(chat.1))
      return .handled
    }
    if url.scheme == nil, let page = URL(string: serverURL + path) { return .systemAction(page) }
    return .systemAction
  }

  /// Whether a message can start with a skill by this name.
  func hasSkill(_ name: String) -> Bool {
    name == BuiltInSkill.name || library.skill(named: name) != nil
  }

  func openSource(_ place: SourcePlace) {
    guard let chat = currentChat else { return }
    chat.panel.source = place
    if chat.panel.state == .closed { setPanel(.open) }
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
    if palette != nil || shortcutsOpen || dialogOpen || renaming != nil || floating.isOpen
    {
      return true
    }
    return panelCovers
  }

  /// The side panel lies over the chat, which cannot be reached.
  private var panelCovers: Bool {
    guard let state = currentChat?.panel.state else { return false }
    return state == .full || (state == .open && !wideWindow)
  }

  /// Escape steps back: a sheet closes, a panel that fills the page goes back beside it, and
  /// a panel beside the page closes unless someone is writing a message. Returns whether it
  /// did anything.
  func escape(typing: Bool) -> Bool {
    if shortcutsOpen {
      shortcutsOpen = false
      return true
    }
    if let browser {
      browser.end()
      return true
    }
    if let settingsDialog {
      if !settingsDialog.busy { self.settingsDialog = nil }
      return true
    }
    if let jiraDialog {
      jiraDialog.close()
      return true
    }
    if changelogOpen && changelog.expanded {
      withAnimation(.panel) { changelog.expanded = false }
      return true
    }
    if dialogOpen && projectEditor == nil {
      panelDialog = nil
      filePreview = nil
      sharing = nil
      sharingFeedback = nil
      changelogOpen = false
      deleting = nil
      return true
    }
    guard palette == nil, projectEditor == nil, let chat = currentChat else { return false }
    if !(NSApp.keyWindow?.firstResponder is NSText), !panelCovers, revisesPlan?() == true {
      return true
    }
    guard chat.panel.state != .closed else { return false }
    if chat.panel.state == .full && wideWindow {
      setPanel(.open)
      return true
    }
    if typing { return false }
    setPanel(.closed)
    return true
  }

  var hasProjectPicker: Bool { route == .newChat && catalog?.projectsAvailable == true }

  /// What the menu bar needs to know, as one value the window publishes for it.
  var menuState: MenuState {
    var state = MenuState()
    state.ready = phase == .ready
    guard state.ready else { return state }
    state.sidebarCollapsed = sidebarCollapsed
    state.detailsOpen = wideWindow ? detailsOpen : detailsPopoverOpen
    state.chats = orderedChats.prefix(9).map { MenuState.Entry(id: $0.id, title: $0.title) }
    if case .chat(let id) = route {
      let task = chats[id]?.task ?? list[id]
      state.chatOpen = true
      state.panelOpen = chats[id].map { $0.panel.state != .closed } ?? false
      state.live = chats[id]?.isLive ?? task?.isLive ?? false
      state.canArchive = task.map { !$0.isLive } ?? false
    }
    return state
  }

  /// The model behind an open chat. A few recent ones are kept so switching back is instant.
  func chat(_ id: String) -> ChatModel {
    if let known = chats[id] { return known }
    let model = ChatModel(id: id, app: self, task: list[id], draft: drafts[id])
    chats[id] = model
    return model
  }

  /// Whether the settings were opened from a chat.
  @ObservationIgnored private var cameFromChat = false

  private func routeChanged(from old: Route) {
    if case .chat(let id) = old { chats[id]?.stop() }
    if case .settings = route {
      switch old {
      case .settings: break
      case .chat: cameFromChat = true
      default: cameFromChat = false
      }
    }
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

  /// Starts a chat in this project, or in none.
  func newChat(in project: Project?) {
    if !creating { choose(project) }
    newChat()
  }

  func openSettings(_ section: SettingsSection = .general) {
    palette = nil
    route = .settings(section)
  }

  /// Leaves the settings for the chat that was open before them.
  func closeSettings() {
    if let last = recentChats.last, chats[last] != nil, cameFromChat { open(last) } else { newChat() }
  }

  func open(_ id: String) {
    route = .chat(id)
    palette = nil
    focusComposer += 1
  }

  /// Goes on from a chat that only holds questions about a merge request to the page they are
  /// asked on, as the web does. The chat stays where that page has nothing to show.
  func openReview(of chat: ChatModel) async {
    guard let key = chat.task?.reviewOnly, me?.reviewsAvailable == true,
      (try? await client.reviewDetail(key)) != nil, route == .chat(chat.id)
    else { return }
    route = .reviews(key)
  }

  /// Moves to the next or previous chat in sidebar order.
  func step(_ offset: Int) {
    let chats = orderedChats
    guard !chats.isEmpty else { return }
    let current = chats.firstIndex { chat in
      route == .chat(chat.id) || chat.reviewOnly.map { route == .reviews($0) } == true
    }
    guard let index = current else {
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

  /// Why the new chat's project cannot be used, once that is known.
  var draftProblem: String? {
    guard let id = draft.project, let catalog else { return nil }
    guard catalog.projectsAvailable else { return "Projects are unavailable here." }
    guard let projects else {
      return projectsError == nil
        ? nil : "Could not check your project. Open the picker to retry."
    }
    guard let project = projects.first(where: { $0.id == id }) else {
      return "This project no longer exists. Choose another project."
    }
    return choices(of: project).allSatisfy { !$0.slug.isEmpty }
      ? nil : "A repository in this project is unavailable. Edit the project or choose another."
  }

  /// The saved choice cannot be used until the list of projects arrives.
  var checkingDraft: Bool { draft.project != nil && projects == nil && projectsError == nil }

  var draftProject: Project? { projects?.first { $0.id == draft.project } }

  /// What the new chat works with. The draft can put another of the project's repositories
  /// first. Once the project has others, those are what the chat gets.
  var draftRepositories: [SelectedRepo] {
    guard let project = draftProject, catalog != nil else { return draft.repos }
    let own = choices(of: project)
    let current =
      Self.owns(project, draft.repos)
      && draft.repos.allSatisfy { repo in own.contains { $0.slug == repo.slug } }
    return current ? draft.repos : own
  }

  var canCreate: Bool {
    let ready = catalog?.projectsAvailable == true && !checkingDraft && draftProblem == nil
    // `/plan` stays in the message. Alone it has nothing to say.
    let asked = Plans.request(in: draft.text) ?? draft.text
    let said = !asked.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return ready && !creating && !draftFiles.blocked && (said || !draftFiles.isEmpty)
  }

  /// Whether the new chat starts with a plan.
  var draftPlanMode: PlanMode {
    PlanMode(chat: false, queued: [], text: draft.text, chosen: draft.planning)
  }

  /// Turns plan mode off from under the box. A `/plan` in front of the message would turn it on
  /// again.
  func leavePlanning() {
    if let asked = Plans.request(in: draft.text) { draft.text = asked }
    draft.planning = nil
  }

  func createChat() async {
    if Plans.request(in: draft.text) == "", draftFiles.isEmpty, !creating {
      draft.planning = true
      draft.text = ""
      return
    }
    let text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard canCreate, let catalog else { return }
    let repositories = draftRepositories
    let choice = draftModel?.choice
    creating = true
    createError = nil
    stopAsked = false
    defer { creating = false }
    do {
      async let resolved = resolve(repositories)
      if let id = draft.project {
        let latest = try await client.projects()
        take(latest)
        guard let now = latest.first(where: { $0.id == id }) else {
          throw Problem("This project no longer exists. Choose another project.")
        }
        // A chat with other repositories than the project's would miss its tools.
        guard Self.owns(now, repositories) else {
          throw Problem("This project's repositories changed. Check them, then send again.")
        }
      }
      let refs = try await resolved
      let current = self.catalog ?? catalog
      guard current.projectsAvailable else {
        throw Problem("Chat settings changed. Review your message before sending.")
      }
      if let model = choice?.model, current.taskModels?.available.contains(model) != true {
        throw Problem("That model is no longer available. Check the model and try again.")
      }
      let attachment = try await draftFiles.waitForUploads(client)
      let primary = refs.first
      let acts = current.executionAvailable == true || current.editingAvailable == true
      var turn = TurnInput(intent: primary != nil && acts ? "edit" : "ask")
      if draftPlanMode.planning { turn.planning = true }
      turn.attachment = attachment
      if attachment == nil && primary == nil && current.autoSelectAvailable == true {
        turn.autoSelect = true
      }
      var input = ConversationInput(requestId: "", prompt: text)
      input.repo = primary?.repo
      input.tla = primary?.tla
      input.model = choice?.model
      input.effort = choice?.effort
      input.contextRepos = refs.count > 1 ? Array(refs.dropFirst()) : nil
      input.projectId = draft.project
      input.turn = turn
      // Sending the same request again must not start a second chat.
      input.requestId = requestId(for: input)
      let task = try await client.createConversation(input)
      retry = nil
      // Only the picker's mode carries into the chat. The server owns the model from here.
      let pinned = draft.selection.pinned == true
      draft.text = ""
      draft.selection = ModelSelection()
      draft.planning = nil
      draftFiles.clear()
      upsert(task)
      let chat = ChatModel(id: task.id, app: self, task: task)
      if pinned { chat.selection.pinned = true }
      chats[task.id] = chat
      open(task.id)
      if stopAsked { await chat.cancel() }
      Task { await loadCatalog() }
    } catch {
      createError = errorMessage(error)
    }
    stopAsked = false
  }

  /// Stops the chat as soon as it is there.
  func stopCreating() { if creating { stopAsked = true } }

  private func requestId(for input: some Encodable) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let key = String(decoding: (try? encoder.encode(input)) ?? Data(), as: UTF8.self)
    if let retry, retry.key == key { return retry.id }
    let id = newID()
    retry = (key, id)
    return id
  }

  func archive(_ task: TaskDto) async {
    let left = route == .chat(task.id)
    do {
      upsert(try await client.archive(task.id, archived: true))
      toasts.undoable(did: "Archived", one: "chat", many: "chats") { [weak self] in
        guard let self else { return }
        upsert(try await client.archive(task.id, archived: false))
        // Bring back the page it left.
        if left { open(task.id) }
      }
    } catch {
      toast(errorMessage(error), isError: true)
    }
  }

  /// Shows the new title at once, and the old one again if that fails.
  func rename(_ task: TaskDto, to title: String) async {
    let title = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    guard !title.isEmpty, title != task.title else { return }
    var renamed = list[task.id] ?? task
    renamed.title = title
    list.put(renamed)
    chats[task.id]?.task?.title = title
    do {
      upsert(try await client.rename(task.id, title: title))
    } catch {
      renamed.title = task.title
      list.put(renamed)
      chats[task.id]?.task?.title = task.title
      toast(errorMessage(error), isError: true)
    }
  }

  func delete(_ task: TaskDto) async {
    do {
      try await client.deleteTask(task.id)
      remove(task.id)
    } catch {
      toast(errorMessage(error), isError: true)
    }
  }

  func copy(_ text: String, message: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    toast(message)
  }

  /// Copies Markdown with its formatting, and as clean text where only text can go.
  func copyFormatted(_ markdown: String, as name: String) {
    let tree = DocumentTree(markdown)
    let board = NSPasteboard.general
    board.clearContents()
    let copied =
      board.setString(tree.html, forType: .html)
      && board.setString(tree.plainText, forType: .string)
    toast(
      copied ? name + " copied" : "Could not copy " + name.lowercased(), isError: !copied)
  }

  /// Where a chat is on the web, for the person whose chat it is.
  func copyLink(to id: String) {
    copy(serverURL + "/c/" + id, message: "Link copied")
  }

  private func saveDraft() {
    guard let user = user?.id else { return }
    Storage.save(draft, Storage.Key.draft(user))
  }

  /// Keeps what is typed to a chat.
  func save(_ draft: ChatDraft, for id: String) {
    guard let user = user?.id else { return }
    drafts[id] = draft
    Storage.save(drafts, Storage.Key.chatDrafts(user))
  }

  // MARK: Notifications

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

  /// Tells the reader when a chat finishes while they are looking elsewhere.
  private func announce(_ task: TaskDto, previous: TaskDto) {
    TaskNotices.tell(task, previous: previous, in: self)
  }
}
