import Foundation

// What belongs to a person rather than to a chat: sign-in, memory, skills, plugins, feedback
// and the repositories their code hosts show.

// MARK: - Sign-in

struct GitLabOAuthConfig: Codable, Equatable, Sendable {
  /// The GitLab instance, without a trailing slash.
  var url: String
  var clientId: String
  var scope: String
}

struct OidcConfig: Codable, Equatable, Sendable {
  var authorizationEndpoint: String
  var clientId: String
  var scope: String
  /// Where the provider sends people back to, unless that is the web app's own address.
  var redirectUri: String?
}

extension OidcConfig {
  /// GitLab's OAuth application, in the terms of the same flow.
  init(_ gitlab: GitLabOAuthConfig) {
    self.init(
      authorizationEndpoint: gitlab.url + "/oauth/authorize", clientId: gitlab.clientId,
      scope: gitlab.scope)
  }
}

/// What the provider sent the browser back with, and the PKCE verifier kept meanwhile.
struct OAuthLoginInput: Codable, Sendable {
  var code: String
  var codeVerifier: String
  var redirectUri: String
  /// Only for a company identity provider.
  var nonce: String?
}

// MARK: - Memory

enum MemoryLimits {
  static let characters = 300
  static let total = 100
}

struct Memory: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var text: String
  /// The chat it was last saved from.
  var taskId: String?
  var createdAt: String
  var updatedAt: String
}

struct Memories: Codable, Equatable, Sendable {
  /// While off, chats neither read nor change them.
  var enabled: Bool
  /// Oldest first.
  var memories: [Memory]
}

struct MemoryChanges: Codable, Equatable, Sendable {
  struct Remember: Codable, Equatable, Sendable {
    var text: String
    /// With one, an edit. With several, they are merged.
    var replaces: [String] = []
  }

  var remember: [Remember] = []
  var forget: [String] = []
}

struct MemoryUpdate: Codable, Equatable, Hashable, Sendable {
  var saved: [String]
  var forgotten: Int
}

struct MemoryTurn: Codable, Equatable, Sendable {
  var message: String
  var reply: String
}

struct MemoryAnswer: Codable, Equatable, Sendable {
  var enabled: Bool
  var memories: [Memory]
  var reply: String
  var update: MemoryUpdate?
}

// MARK: - Skills

enum SkillLimits {
  static let name = 48
  static let description = 300
  static let instructions = 16_000
  static let total = 30
}

struct SkillSummary: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var name: String
  var description: String
  /// The agent may use it where it fits. Otherwise only once a message names it.
  var automatic: Bool
  var version: Int
  var uses: Int
  var lastUsedAt: String?
  var createdAt: String
  var updatedAt: String
}

struct Skill: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var name: String
  var description: String
  var instructions: String
  var automatic: Bool
  var version: Int
  var uses: Int
  var lastUsedAt: String?
  var createdAt: String
  var updatedAt: String
}

/// Without `id` and `version` a new skill.
struct SkillInput: Codable, Equatable, Sendable {
  var id: String?
  var version: Int?
  var name: String
  var description: String
  var instructions: String
  var automatic: Bool?
}

/// A skill the agent wrote in a chat before 2026-12-26, for the person to save.
struct SkillDraft: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var name: String
  var description: String
  var instructions: String
  var status: String
  var revision: Bool
}

/// The skill that comes with the app. Everyone has it.
enum BuiltInSkill {
  static let name = "create-skill"
  static let label = "Write a skill with the agent"
  static let hint = "Describe the skill you want"
  static let about =
    "Describe work you often ask for, and the agent writes a skill for it: a name, a description and instructions. You see the whole draft and can edit it before you save it. It can also turn the current chat into a skill, or change one you have."
}

// MARK: - Plugins

struct PluginStatus: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var configured: Bool
  var connected: Bool
  var demo: Bool?
  var site: String?
  /// The connected account's name there.
  var account: String?
  /// How to connect through the service's own sign-in. Without it, GitLab wants an access token.
  var oauth: GitLabOAuthConfig?
}

/// Where to go to connect a plugin, or that the demo needs nothing.
struct PluginConnection: Codable, Equatable, Sendable {
  var url: String?
  var demo: Bool?
}

/// Something an older answer proposed outside the chat: a reply, or a change in Jira.
struct PluginAction: Codable, Equatable, Identifiable, Sendable {
  struct Result: Codable, Equatable, Sendable {
    var key: String?
    var url: String?
  }

  var id: String
  /// `pending`, `dismissed`, `sending`, `completed`, `rejected` or `uncertain`.
  var status: String
  /// `jira`, `github` or `gitlab`.
  var plugin: String
  var site: String
  /// What it would send, by its `action`.
  var write: Payload
  var result: Result?
}

// MARK: - Feedback and sharing

struct Feedback: Codable, Equatable, Sendable {
  /// The event that ended the response. Nil: the chat so far.
  var seq: Int?
  /// `bad`, `fine` or `good`.
  var rating: String
  var reasons: [String]
  var details: String
}

struct SharedMessage: Codable, Equatable, Identifiable, Sendable {
  var seq: Int
  var at: String
  /// `requester`, `assistant` or `stopped`.
  var role: String
  var text: String?
  var files: Int?

  var id: Int { seq }
}

struct SharedChat: Codable, Equatable, Sendable {
  var title: String
  var sharedBy: String
  var sharedAt: String
  /// The chat itself, only for the person whose chat it is.
  var chatId: String?
  var messages: [SharedMessage]
}

struct ChatShare: Codable, Equatable, Sendable {
  struct Share: Codable, Equatable, Sendable {
    var token: String
    var sharedAt: String
    /// The chat has more to share since.
    var outdated: Bool
  }

  struct Preview: Codable, Equatable, Sendable {
    var through: Int
    var title: String
    var messages: [SharedMessage]
  }

  var share: Share?
  var preview: Preview?
}

// MARK: - Code hosts

struct GitHubStatus: Codable, Equatable, Sendable {
  struct Repository: Codable, Equatable, Identifiable, Sendable {
    var slug: String
    var description: String
    var defaultBranch: String
    var archived: Bool
    var canPush: Bool

    var id: String { slug }
  }

  var login: String
  var projects: [Repository]
}

struct GitLabStatus: Codable, Equatable, Sendable {
  struct Account: Codable, Equatable, Sendable {
    var login: String
    var name: String
  }

  struct Token: Codable, Equatable, Sendable {
    var name: String
    var scopes: [String]
    var expiresAt: String?
  }

  struct Repository: Codable, Equatable, Identifiable, Sendable {
    var slug: String
    var description: String
    var defaultBranch: String?
    var url: String
    var role: String
    var canPush: Bool
    var archived: Bool
    /// `available`, `added` from this list, or in the `catalog` file.
    var state: String

    var id: String { slug }
  }

  struct Listed: Codable, Equatable, Sendable {
    var ref: String
    var slug: String
    var provider: String
    var source: String
  }

  var url: String
  var hasToken: Bool
  var account: Account?
  var token: Token?
  /// Why the connection does not work, in words.
  var problem: String?
  /// GitLab is a plugin here that the person has not connected.
  var connectable: Bool?
  var warnings: [String]
  var projects: [Repository]
  var repos: [Listed]
}

// MARK: - Jira board

enum JiraFields {
  static let statuses = [
    "New", "Refinement ready", "In refinement", "Ready", "In progress", "In review",
    "In validation", "Done",
  ]
  static let kinds = ["Story", "Task", "Bug"]
  static let priorities = ["High", "Medium", "Low"]
  static let bot = "@Codi-Integration"
}

struct JiraIssue: Codable, Equatable, Identifiable, Sendable {
  var id: Int
  /// Counts the edits, so one made from an old copy is refused.
  var revision: Int
  var label: String
  var summary: String
  var description: String
  var status: String
  var kind: String
  var priority: String
  var assignee: String?
  var reporter: String?
}

struct JiraBoard: Codable, Equatable, Sendable {
  struct Person: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var sample: Bool
  }

  struct Comment: Codable, Equatable, Identifiable, Sendable {
    struct Work: Codable, Equatable, Sendable {
      var id: String
      var status: String
      var mr: String?
    }

    var id: String
    var issueId: Int
    var body: String
    var author: String?
    var bot: Bool
    var createdAt: String
    /// The chat the comment started.
    var task: Work?
  }

  var people: [Person]
  var issues: [JiraIssue]
  var comments: [Comment]
}
