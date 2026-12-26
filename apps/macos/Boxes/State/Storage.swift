import Foundation
import Security

/// Small values kept between launches.
enum Storage {
  /// Scripted debug runs (screenshots, the self-test) keep settings of their own, so they
  /// never disturb those of the person using the app.
  static let scripted: Bool = {
    #if DEBUG
      ["snapshot", "selftest"].contains { UserDefaults.standard.object(forKey: $0) != nil }
    #else
      false
    #endif
  }()

  static let defaults: UserDefaults = {
    guard scripted, let own = UserDefaults(suiteName: "scripted") else { return .standard }
    // Each scripted run starts from the app's defaults, so its result can be repeated.
    own.removePersistentDomain(forName: "scripted")
    // -snapshotServer <address> shows the app against another server than the usual one.
    if let server = UserDefaults.standard.string(forKey: "snapshotServer") {
      own.set(server, forKey: Key.server)
    }
    return own
  }()

  enum Key {
    static let server = "server.url"
    static let theme = "theme"
    static let sidebarCollapsed = "sidebar.collapsed"
    static let sidebarFolded = "sidebar.folded"
    static let sidebarSort = "sidebar.sort"
    static let detailsOpen = "chat.details"
    static let panelWidth = "panel.width"
    static let notifications = "notifications.enabled"
    static func seen(_ user: String) -> String { "seen.\(user)" }
    static func dismissed(_ user: String) -> String { "dismissed.\(user)" }
    static func draft(_ user: String) -> String { "draft.\(user)" }
    static func chatDrafts(_ user: String) -> String { "chat-drafts.\(user)" }
  }

  static func load<Value: Decodable>(_ type: Value.Type, _ key: String) -> Value? {
    guard let data = defaults.data(forKey: key) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  static func save(_ value: some Encodable, _ key: String) {
    if let data = try? JSONEncoder().encode(value) { defaults.set(data, forKey: key) }
  }
}

/// The API token, one per server, in the login keychain.
enum Keychain {
  private static let service = Bundle.main.bundleIdentifier ?? "dev.agentfactory.boxes"

  private static func query(_ account: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
    ]
  }

  static func token(for server: String) -> String? {
    var query = query(server)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data
    else { return nil }
    return String(data: data, encoding: .utf8)
  }

  static func setToken(_ token: String?, for server: String) {
    // A scripted run leaves the keychain of the person at this Mac alone.
    if Storage.scripted { return }
    SecItemDelete(query(server) as CFDictionary)
    guard let token, !token.isEmpty else { return }
    var attributes = query(server)
    attributes[kSecValueData as String] = Data(token.utf8)
    SecItemAdd(attributes as CFDictionary, nil)
  }
}

/// Which finished chats the reader has already opened, so new results stand out once.
struct SeenResults: Codable, Equatable {
  /// Results from before this app first ran here are not news.
  var since: String
  /// The finish that was seen of each chat, or `unread`.
  var seen: [String: String] = [:]

  private static let limit = 500
  /// In place of a finish: the reader marked the chat unread. Sorts after every date.
  private static let unread = "unread"

  static func load(user: String) -> SeenResults {
    Storage.load(SeenResults.self, Storage.Key.seen(user))
      ?? SeenResults(since: ISO8601DateFormatter().string(from: Date()))
  }

  func isMarkedUnread(_ id: String) -> Bool { seen[id] == Self.unread }

  func isNew(_ task: TaskDto) -> Bool {
    guard task.status == "completed" || task.status == "failed", let finished = task.finishedAt
    else { return false }
    return isMarkedUnread(task.id) || (finished > since && seen[task.id] != finished)
  }

  /// Returns whether anything changed.
  mutating func mark(_ task: TaskDto, user: String) -> Bool {
    guard let finished = task.finishedAt, isNew(task) else { return false }
    remember(task.id, finished, user: user)
    return true
  }

  /// Makes a finished chat news again until it is next opened, however old it is.
  mutating func markUnread(_ id: String, user: String) {
    remember(id, Self.unread, user: user)
  }

  private mutating func remember(_ id: String, _ finish: String, user: String) {
    seen[id] = finish
    if seen.count > Self.limit {
      let oldest = seen.sorted { $0.value < $1.value }.prefix(seen.count - Self.limit)
      for (id, _) in oldest { seen[id] = nil }
    }
    Storage.save(self, Storage.Key.seen(user))
  }
}

/// The suggestions the reader said no to, so they are not asked again. Newest first.
struct Dismissed: Codable, Equatable {
  /// `message`, `proposal` or `publication`: each answer can suggest the same again.
  enum Kind: String { case message, proposal, publication }

  private var ids: [String] = []

  static func load(user: String) -> Dismissed {
    Storage.load(Dismissed.self, Storage.Key.dismissed(user)) ?? Dismissed()
  }

  /// `answer` is the event it came with, or the publication it is about.
  static func id(_ chat: String, _ kind: Kind, _ answer: String) -> String {
    "\(chat):\(answer):\(kind.rawValue)"
  }

  func contains(_ id: String) -> Bool { ids.contains(id) }

  mutating func add(_ id: String, user: String) {
    ids = Array(([id] + ids.filter { $0 != id }).prefix(500))
    Storage.save(self, Storage.Key.dismissed(user))
  }
}

/// A half-written message to a chat, and what was chosen for it.
struct ChatDraft: Codable, Equatable {
  var text = ""
  var selection = ModelSelection()
  /// Plan mode, where it was switched for the next message.
  var planning: Bool?

  var isEmpty: Bool { text.isEmpty && selection == ModelSelection() && planning == nil }
}

/// The drafts of every chat, kept so quitting or switching chats loses none.
struct ChatDrafts: Codable, Equatable {
  private var drafts: [String: ChatDraft] = [:]
  /// Least recently written first.
  private var order: [String] = []

  subscript(id: String) -> ChatDraft {
    get { drafts[id] ?? ChatDraft() }
    set {
      order.removeAll { $0 == id }
      drafts[id] = newValue.isEmpty ? nil : newValue
      if !newValue.isEmpty { order.append(id) }
      while order.count > 200 { drafts[order.removeFirst()] = nil }
    }
  }
}

/// A repository picked for a chat or a project. `ref` is missing until one that a code host
/// lists is added to the catalog, which happens when it is first used.
struct SelectedRepo: Codable, Hashable, Identifiable {
  /// Empty for one that is no longer in the catalog.
  var slug: String
  /// "github", or nil for the catalog's own host.
  var provider: String?
  var ref: RepoRef?

  var id: String { ref.map { $0.tla + "/" + $0.repo } ?? (provider ?? "") + ":" + slug }

  /// As people read it: "owner/repo" or "team/repo".
  var label: String { ref?.label ?? slug }
}

/// What the reader chose for the model. Nil means the deployment's default.
struct ModelSelection: Codable, Equatable {
  var model: String?
  var effort: String?
  /// A specific model rather than the recommended set.
  var pinned: Bool?

  init(model: String? = nil, effort: String? = nil, pinned: Bool? = nil) {
    self.model = model
    self.effort = effort
    self.pinned = pinned
  }

  init(_ choice: ModelChoice) {
    self.init(model: choice.model, effort: choice.effort, pinned: choice.pinned ? true : nil)
  }
}

/// The unsent new chat. Kept so quitting does not lose a half-written request.
struct NewChatDraft: Codable, Equatable {
  var text = ""
  /// Its project's repositories, the one to work in first. Only the order is the draft's own.
  var repos: [SelectedRepo] = []
  /// The project the chat will belong to.
  var project: String?
  var selection = ModelSelection()
  /// The chat starts in plan mode.
  var planning: Bool?
}
