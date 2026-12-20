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
    static let lastRoute = "route.last"
    static func seen(_ user: String) -> String { "seen.\(user)" }
    static func draft(_ user: String) -> String { "draft.\(user)" }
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
  var seen: [String: String] = [:]

  private static let limit = 500

  static func load(user: String) -> SeenResults {
    Storage.load(SeenResults.self, Storage.Key.seen(user))
      ?? SeenResults(since: ISO8601DateFormatter().string(from: Date()))
  }

  func isNew(_ task: TaskDto) -> Bool {
    guard task.isMine, task.status == "completed" || task.status == "failed",
      let finished = task.finishedAt, finished > since
    else { return false }
    return seen[task.id] != finished
  }

  /// Returns whether anything changed.
  mutating func mark(_ task: TaskDto, user: String) -> Bool {
    guard let finished = task.finishedAt, isNew(task) else { return false }
    seen[task.id] = finished
    if seen.count > Self.limit {
      let oldest = seen.sorted { $0.value < $1.value }.prefix(seen.count - Self.limit)
      for (id, _) in oldest { seen[id] = nil }
    }
    Storage.save(self, Storage.Key.seen(user))
    return true
  }
}

/// A repository picked for a chat, by its catalog names.
struct SelectedRepo: Codable, Hashable, Identifiable {
  var tla: String
  var repo: String
  var slug: String

  var id: String { tla + "/" + repo }
  var ref: RepoRef { RepoRef(tla: tla, repo: repo) }
  /// The short name people recognise: the last part of the path.
  var shortName: String { slug.split(separator: "/").last.map(String.init) ?? repo }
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

  var isDefault: Bool { model == nil && effort == nil && pinned != true }
}

/// The unsent new chat. Kept so quitting does not lose a half-written request.
struct NewChatDraft: Codable, Equatable {
  var text = ""
  /// The first is the working repository; the rest are context.
  var repos: [SelectedRepo] = []
  var environment: EnvironmentRef?
  var selection = ModelSelection()

  static let maxContextRepos = 4
}
