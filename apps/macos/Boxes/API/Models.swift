import Foundation

// The parts of the HTTP API's contract this app reads. Fields a server may leave out are
// optional, so a newer or older server still decodes.

struct UserDto: Codable, Equatable, Sendable {
  var id: String
  var email: String?
  var displayName: String
  var isAdmin: Bool?
}

struct MeResponse: Codable, Equatable, Sendable {
  var user: UserDto
  var reviewsAvailable: Bool?
  var gitlabAvailable: Bool?
}

struct TaskModels: Codable, Equatable, Sendable {
  /// Listed from lightest to strongest.
  var available: [String]
  var `default`: String
  var effort: String?
}

struct CatalogRepo: Codable, Hashable, Sendable {
  var name: String
  var slug: String
  var description: String?
  var aliases: [String]?
  var readOnly: Bool?
  var scmProvider: String?
}

struct CatalogTla: Codable, Hashable, Sendable {
  var key: String
  var name: String
  var description: String?
  var repos: [CatalogRepo]
}

struct CatalogResponse: Codable, Equatable, Sendable {
  var chatWorkspace: Bool?
  var workspaceEnvironments: Bool?
  var executionAvailable: Bool?
  var editingAvailable: Bool?
  var githubAvailable: Bool?
  var taskModels: TaskModels?
  var tlas: [CatalogTla]
  var warning: String?
}

struct RepoRef: Codable, Hashable, Sendable {
  var tla: String
  var repo: String
}

struct EnvironmentRef: Codable, Hashable, Sendable {
  var id: String
  var version: Int
}

struct WorkspaceEnvironment: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var version: Int
  var name: String
  var profile: String
  var repositories: [RepoRef]
  var instructions: String?

  var ref: EnvironmentRef { EnvironmentRef(id: id, version: version) }

  var profileLabel: String {
    switch profile {
    case "auto": "Automatic"
    case "node": "Node.js"
    case "dotnet": ".NET"
    case "python": "Python"
    case "rust": "Rust"
    case "go": "Go"
    case "universal": "Universal"
    default: profile
    }
  }
}

struct TaskResult: Codable, Equatable, Sendable {
  var kind: String
  var url: String?
  var number: Int?
  var branch: String?
  var draft: Bool?
  var commit: String?
  var reason: String?
}

struct EventDto: Codable, Equatable, Identifiable, Sendable {
  var seq: Int
  var taskId: String
  var type: String
  var payload: Payload
  var createdAt: String

  var id: Int { seq }
}

struct ChatRepository: Codable, Equatable, Sendable {
  var tla: String
  var repo: String
  var slug: String?
  var sha: String?
}

struct ChatInfo: Codable, Equatable, Sendable {
  /// Present when this chat accepts model changes on follow-up turns.
  var models: TaskModels?
  var intent: String?
  var repositories: [ChatRepository]?
  var scopeVersion: Int?
  var ref: String?
  var execute: Bool?
  var edit: Bool?
}

/// A task as the lists return it, with the extra fields the detail route adds.
struct TaskDto: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var workflow: String?
  var environment: WorkspaceEnvironment?
  var archivedAt: String?
  var model: String?
  var effort: String?
  var title: String
  var prompt: String
  var status: String
  var tla: String?
  var repo: String?
  var repoSlug: String?
  var repoUrl: String?
  var result: TaskResult?
  var error: String?
  var turns: Int?
  var createdAt: String
  var updatedAt: String
  var startedAt: String?
  var finishedAt: String?
  var activity: [EventDto]?

  // Detail only.
  var setupEnvironment: Bool?
  var chat: ChatInfo?
  var cancelling: Bool?

  var isConversation: Bool { workflow == "conversation" }
  var isLive: Bool { status == "queued" || status == "running" }

  /// What the next message lets the agent do, by the web app's rule. A message to a working
  /// chat keeps to what its turn may do.
  var intent: String {
    if isLive { return chat?.intent ?? "ask" }
    // The others may be writable where the working repository is not.
    let several = setupEnvironment != true && (chat?.repositories?.count ?? 0) > 1
    return chat?.execute == true || chat?.edit == true || several ? "edit" : "ask"
  }
}

struct TaskPage: Codable, Sendable {
  var tasks: [TaskDto]
  var nextCursor: String?
}

/// One message on the task-updates stream.
struct TaskUpdate: Codable, Sendable {
  var kind: String
  var task: TaskDto?
  var id: String?
  var activity: [EventDto]?
}

struct ChangedFile: Codable, Equatable, Identifiable, Sendable {
  var path: String
  var oldPath: String?
  var status: String
  var binary: Bool?
  var additions: Int
  var deletions: Int
  var diff: String?

  var id: String { path }
}

struct ChangesResponse: Codable, Equatable, Sendable {
  var baseBranch: String?
  var baseSha: String?
  var branch: String?
  var files: [ChangedFile]
}

// MARK: - Requests

struct TurnInput: Codable, Equatable, Sendable {
  var intent: String
  var model: String?
  var effort: String?
}

struct ConversationInput: Codable, Equatable, Sendable {
  var requestId: String
  var prompt: String
  var repo: String?
  var tla: String?
  var model: String?
  var effort: String?
  var contextRepos: [RepoRef]?
  var environment: EnvironmentRef?
  var turn: TurnInput?
}

struct MessageInput: Codable, Equatable, Sendable {
  var text: String
  var queue: Bool?
  var scopeVersion: Int?
  var turn: TurnInput?
  var requestId: String?
}

struct QueueActionInput: Codable, Sendable {
  var seq: Int
  var action: String
  var text: String?
}
