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
  struct Analyst: Codable, Equatable, Sendable {
    var connected: Bool
    var rootRedirectUri: String?
  }

  var user: UserDto
  /// Missing where the server has no Codebase Analyst.
  var analyst: Analyst?
  var reviewsAvailable: Bool?
  var jiraDemo: Bool?
  var gitlabAvailable: Bool?
}

struct TokenDay: Codable, Equatable, Sendable {
  var day: String
  var tokens: Double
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
  var repoUrl: String?
}

struct CatalogTla: Codable, Hashable, Sendable {
  var key: String
  var name: String
  var description: String?
  var repos: [CatalogRepo]
}

struct CatalogResponse: Codable, Equatable, Sendable {
  struct Transcription: Codable, Equatable, Sendable { var sampleRate: Int }

  /// A GitLab project found by discovery, which is in no catalog yet.
  struct Discovered: Codable, Equatable, Sendable {
    var slug: String
    var repo: String?
    var blocked: String?
  }

  var conversationsAvailable: Bool?
  var chatWorkspace: Bool?
  /// How many sub-agents one chat can have working at once.
  var subagents: Int?
  var autoSelectAvailable: Bool?
  var workspaceEnvironments: Bool?
  var projects: Bool?
  var projectSuggestions: Bool?
  var chatGitLabDiscovery: Bool?
  var imageModels: [String]?
  var executionAvailable: Bool?
  var unisolatedCommands: Bool?
  var readOnlyChats: Bool?
  var publicationAvailable: Bool?
  var editingAvailable: Bool?
  var githubAvailable: Bool?
  var taskModels: TaskModels?
  /// The message box can take dictation: PCM16 mono audio at this rate.
  var transcription: Transcription?
  var gitlab: [Discovered]?
  var nextCursor: String?
  var tlas: [CatalogTla]
  var warning: String?

  /// Whether chats can belong to projects here.
  var projectsAvailable: Bool {
    projects == true && workspaceEnvironments == true && chatWorkspace == true
  }

  func repository(_ ref: RepoRef) -> CatalogRepo? {
    tlas.first { $0.key == ref.tla }?.repos.first { $0.name == ref.repo }
  }
}

struct RepoRef: Codable, Hashable, Sendable {
  var tla: String
  var repo: String

  /// A connected host's "owner/repo" without the workspace key in front, or "team/repo".
  var label: String { repo.contains("/") ? repo : tla + "/" + repo }
}

/// The toolchain a project's repositories run in.
enum Profile {
  static let all = ["auto", "node", "dotnet", "python", "rust", "go", "universal"]

  static func label(_ profile: String) -> String {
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

/// What a person's chats on one subject share.
struct Project: Codable, Equatable, Identifiable, Sendable {
  var id: String
  /// Counts the saves, so an edit made from an old copy is refused.
  var version: Int
  var name: String
  var profile: String
  var instructions: String?
  /// The default working repository first. Empty for a project that needs no code.
  var repositories: [RepoRef]
}

/// Without `id` and `version` a new project. It replaces the whole of an existing one.
struct ProjectInput: Codable, Equatable, Sendable {
  var id: String?
  var version: Int?
  var name: String
  var profile = "auto"
  var instructions: String?
  var repositories: [RepoRef] = []
}

struct ProjectSuggestion: Codable, Equatable, Identifiable, Sendable {
  struct Request: Codable, Equatable, Sendable {
    var provider: String
    var number: Int
    var title: String
    var url: String
  }

  var id: String
  /// `fix` changes the code, `reply` answers the comment.
  var action: String
  var title: String
  var reason: String
  var tla: String
  var repo: String
  var request: Request
  var createdAt: String
}

struct ProjectSuggestions: Codable, Equatable, Sendable {
  var suggestions: [ProjectSuggestion]
  var checkedAt: String?
  var checking: Bool
}

struct StartSuggestionInput: Codable, Sendable {
  var requestId: String
  var model: String?
  var effort: String?
}

/// What a chat was launched with, when that was a project's own repositories.
struct LaunchEnvironment: Codable, Equatable, Sendable {
  var id: String
  var version: Int
  var name: String
  var profile: String
  var repositories: [RepoRef]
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

struct ChatRepository: Codable, Equatable, Hashable, Sendable {
  var tla: String
  var repo: String
  var slug: String?
  var sha: String?

  var ref: RepoRef { RepoRef(tla: tla, repo: repo) }
}

struct ChatInfo: Codable, Equatable, Sendable {
  /// Present when this chat accepts model changes on follow-up turns.
  var models: TaskModels?
  var intent: String?
  var autoSelectAvailable: Bool?
  /// Plan mode is on: the agent changes nothing until a plan is accepted.
  var planning: Bool?
  var repositories: [ChatRepository]?
  var scopeVersion: Int?
  var ref: String?
  var execute: Bool?
  var unisolatedCommands: Bool?
  var edit: Bool?
  var images: Bool?
  var imageModels: [String]?
}

/// A comment or failed check a suggestion is about, in the words of whoever wrote it.
struct SuggestionSource: Codable, Equatable, Sendable {
  var kind: String
  var author: String?
  var body: String?
  var file: String?
  var line: Int?
  var url: String?
  var name: String?
}

/// A task as the lists return it, with the extra fields the detail route adds.
struct TaskDto: Codable, Equatable, Identifiable, Sendable {
  /// On a sub-agent: the chat that started it, its name there and its icon.
  struct Agent: Codable, Equatable, Sendable {
    var parentId: String
    var name: String
    var ordinal: Int
  }

  struct Review: Codable, Equatable, Sendable {
    var project: Int
    var iid: Int
  }

  struct Suggestion: Codable, Equatable, Sendable {
    var reason: String
    var sources: [SuggestionSource]
  }

  struct Parent: Codable, Equatable, Sendable {
    var id: String
    var title: String
  }

  struct Started: Codable, Equatable, Sendable {
    var taskId: String
    var name: String
    var ordinal: Int
    var model: String?
    var effort: String?
    var title: String
    var status: String
    var archived: Bool?
  }

  var id: String
  var workflow: String?
  /// The project it belongs to now.
  var projectId: String?
  var environment: LaunchEnvironment?
  var archivedAt: String?
  var agent: Agent?
  var reviewOnly: Review?
  var model: String?
  var effort: String?
  /// Where it was started.
  var startSource: String?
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
  /// The chat stopped with a plan that waits for the person to decide.
  var planReady: Bool?
  var createdAt: String
  var updatedAt: String
  var startedAt: String?
  var finishedAt: String?
  var activity: [EventDto]?

  // Detail only.
  var historyOnly: Bool?
  var sideChatAvailable: Bool?
  /// The host whose pull or merge requests can be listed for the task's repository.
  var requestsProvider: String?
  var setupEnvironment: Bool?
  var suggestion: Suggestion?
  var parent: Parent?
  var agents: [Started]?
  var chat: ChatInfo?
  var cancelling: Bool?

  var isConversation: Bool { workflow == "conversation" }
  var isLive: Bool { status == "queued" || status == "running" }

  /// The working repository, by its catalog names.
  var repository: RepoRef? {
    guard let tla, let repo else { return nil }
    return RepoRef(tla: tla, repo: repo)
  }

  /// What the next message lets the agent do, by the web app's rule. A message to a working
  /// chat keeps to what its turn may do.
  var intent: String {
    if isLive { return chat?.intent ?? "ask" }
    // The others may be writable where the working repository is not.
    let several = setupEnvironment != true && (chat?.repositories?.count ?? 0) > 1
    return chat?.execute == true || chat?.edit == true || several ? "edit" : "ask"
  }

  /// A row of the lists leaves out what only the detail route returns.
  mutating func keepDetail(of known: TaskDto?) {
    guard let known, chat == nil else { return }
    chat = known.chat
    historyOnly = historyOnly ?? known.historyOnly
    sideChatAvailable = sideChatAvailable ?? known.sideChatAvailable
    requestsProvider = requestsProvider ?? known.requestsProvider
    setupEnvironment = setupEnvironment ?? known.setupEnvironment
    suggestion = suggestion ?? known.suggestion
    parent = parent ?? known.parent
    agents = agents ?? known.agents
  }
}

struct TaskPage: Codable, Sendable {
  var tasks: [TaskDto]
  var nextCursor: String?
  /// Extra active work beyond a full, unfiltered first page.
  var olderActive: [TaskDto]?
  /// The sub-agents of the chats on this page.
  var agents: [TaskDto]?
}

/// One message on the task-updates stream.
struct TaskUpdate: Codable, Sendable {
  var kind: String
  var task: TaskDto?
  var id: String?
  var activity: [EventDto]?
}

// MARK: - Sub-agents and documents

/// The sub-agent a spawn or a message was for. `ordinal` picks its icon.
struct AgentRef: Codable, Equatable, Hashable, Sendable {
  var taskId: String
  var name: String
  var ordinal: Int
  var model: String?
  var effort: String?
}

/// One version of a document, as activity events name it.
struct DocumentRef: Codable, Equatable, Hashable, Identifiable, Sendable {
  var id: String
  var name: String
  var title: String
  var version: Int
  /// How many of its sections are still to be written.
  var pending: Int?

  var kind: DocumentKind { DocumentKind(name: name) }
  var icon: String { kind.icon }
}

/// How a document is shown, by its extension. Anything unknown is plain text.
enum DocumentKind: String, Sendable {
  case markdown, html, svg, csv, diagram, text

  var icon: String {
    switch self {
    case .markdown, .text: "doc.text"
    case .html: "globe"
    case .svg: "photo"
    case .csv: "tablecells"
    case .diagram: "flowchart"
    }
  }

  init(name: String) {
    switch name.split(separator: ".").last?.lowercased() {
    case "md", "markdown": self = .markdown
    case "html", "htm": self = .html
    case "svg": self = .svg
    case "csv": self = .csv
    case "diagram": self = .diagram
    default: self = .text
    }
  }
}

struct DocumentDto: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var name: String
  var title: String
  var version: Int
  var pending: Int?
  var characters: Int
  var createdAt: String
  var updatedAt: String
}

struct DocumentContent: Codable, Equatable, Sendable {
  struct Version: Codable, Equatable, Sendable {
    var version: Int
    var createdAt: String
  }

  var id: String
  var name: String
  var title: String
  var version: Int
  var pending: Int?
  var content: String
  /// Every version there is, oldest first.
  var versions: [Version]
}

// MARK: - Files

enum FileLimits {
  static let count = 6
  static let characters = 48_000
  static let imageBase64 = 2_000_000
  static let firstPageBase64 = 200_000
  static let edge = 1600
  static let pixels = 1_600_000
}

/// A file sent with a message. Images are PNG, everything else is the text in it.
struct ChatFile: Codable, Equatable, Sendable {
  /// `text` or `image`.
  var kind: String
  var name: String
  var text: String?
  var png: String?
  /// Optional PDF preview for the chat. The model receives only the text.
  var firstPagePng: String?
}

struct ChatUpload: Codable, Equatable, Sendable {
  var id: String
  var expiresAt: String
}

/// Whose files to list: a repository in the catalog, or a slot in a version of a chat.
enum FileSource: Equatable, Hashable, Sendable {
  case repository(RepoRef)
  case chat(task: String, version: Int, source: Int)

  var query: [(String, String?)] {
    switch self {
    case .repository(let ref): [("tla", ref.tla), ("repo", ref.repo)]
    case .chat(let task, let version, let source):
      [("taskId", task), ("version", String(version)), ("source", String(source))]
    }
  }

  /// As a dictation command names it.
  var json: Payload {
    switch self {
    case .repository(let ref): ["tla": .string(ref.tla), "repo": .string(ref.repo)]
    case .chat(let task, let version, let source):
      [
        "taskId": .string(task), "version": .number(Double(version)),
        "source": .number(Double(source)),
      ]
    }
  }
}

struct RepositoryFiles: Codable, Equatable, Sendable {
  var paths: [String]
  var truncated: Bool
}

// MARK: - Changes and publication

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

struct Revision: Codable, Equatable, Sendable {
  var provider: String
  var ref: String
  var sha: String
}

/// A repository the agent found or suggests working in.
struct DiscoveryRepository: Codable, Equatable, Hashable, Sendable {
  var provider: String
  var slug: String
  var sha: String?
  var ref: RepoRef?
  var readOnly: Bool?
  var description: String?
}

/// The lines behind a file that a document names, as the agent read them.
struct DocumentSource: Codable, Equatable, Hashable, Sendable {
  /// As the document spells it.
  var file: String
  var citation: FileCitation

  /// The file is named with its lines, as in `path:12-40`.
  var namesLines: Bool { file.contains(/:\d+(-\d+)?$/) }
}

/// Lines an answer rests on.
struct FileCitation: Codable, Equatable, Hashable, Sendable {
  var repository: String?
  var discovery: DiscoveryRepository?
  var path: String
  var draftRevision: String?
  var startLine: Int
  var endLine: Int
  var sha: String

  /// "format.ts:12-20"
  var label: String {
    let name = path.split(separator: "/").last.map(String.init) ?? path
    return "\(name):\(startLine)" + (endLine > startLine ? "-\(endLine)" : "")
  }
}

struct RequestLink: Codable, Equatable, Sendable {
  var number: Int
  var url: String
}

/// How far a push is, as a chat's events and its saved draft tell it.
struct Publication: Codable, Equatable, Identifiable, Sendable {
  struct Request: Codable, Equatable, Sendable {
    var title: String
    var body: String
  }

  struct Evidence: Codable, Equatable, Sendable {
    struct Check: Codable, Equatable, Sendable {
      var command: String
      var cwd: String?
      var exitCode: Int?
      var failure: String?
    }

    var account: String?
    var repository: String?
    var identity: String?
    var tree: String?
    var commit: String?
    /// Nil where it was not asked for, as in a summary.
    var diff: String?
    var chatChecks: [Check]?
  }

  var id: String
  var revision: String
  var phase: String
  /// `pull-request`, `merge-request`, `push` or `commit`.
  var operation: String?
  var branch: String
  var target: String
  var repository: String
  var commit: String?
  var pushed: Bool
  var link: RequestLink?
  /// The answer the agent was working on when it pushed.
  var answer: String?

  // Only on a draft's own.
  var message: String?
  var request: Request?
  var approval: String?
  var createRequest: Bool?
  var confirmed: Bool?
  var adopted: Bool?
  var evidence: Evidence?
  var issue: String?
  var attempted: Bool?
  var createdAt: String?
  var updatedAt: String?
  // Exactly what is pushed and onto what, for the person who confirms it.
  var actor: String?
  var taskId: String?
  var base: Revision?
  var digest: String?
  /// Nil: the branch must not exist yet.
  var sourceHead: String?
  var targetHead: String?

  private static let working: Set<String> = [
    "preparing", "queued", "pushing", "pushed", "creating", "finishing", "reconciling",
  ]

  /// The service is still at it.
  var isWorking: Bool { Self.working.contains(phase) }
}

struct CommandInput: Codable, Equatable, Sendable {
  var command: String
  var cwd: String?
}

struct CommandOutcome: Codable, Equatable, Sendable {
  /// Files the command left changed: how many the draft now holds, and paths it cannot hold.
  struct Changes: Codable, Equatable, Sendable {
    var saved: Int
    var unsaved: [String]
    /// The shell ran, but the workspace could not be captured.
    var incomplete: Bool?
  }

  /// Only in results that older chats saved.
  struct SetupFailure: Codable, Equatable, Sendable {
    var reason: String
    var services: [String]?
    var dependency: String?
  }

  var exitCode: Int?
  var durationMs: Double?
  var stdout: String?
  var stderr: String?
  var truncated: Bool?
  var failure: String?
  var boxFailure: String?
  var oomKilled: Bool?
  var setupFailure: SetupFailure?
  var services: [String]?
  var warm: Bool?
  var changes: Changes?
}

struct Draft: Codable, Equatable, Sendable {
  struct Saved: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var historical: Bool?
    var parent: String?
    var turn: Int
    var createdAt: String
    var completedAt: String?
    var digest: String
    var action: String
  }

  struct Partial: Codable, Equatable, Sendable {
    var revision: Saved
    var files: [ChangedFile]
  }

  struct Check: Codable, Equatable, Identifiable, Sendable {
    var baseline: Bool?
    var id: String
    var turn: Int
    var sha: String
    var revision: String?
    var digest: String?
    var current: Bool
    var operation: CommandInput
    var result: CommandOutcome
  }

  var editable: Bool?
  var publishable: Bool?
  /// The push that is prepared or under way, and the last one that went through.
  var publication: Publication?
  var published: Publication?
  var id: String
  var base: Revision
  var headSha: String?
  var current: Saved?
  var history: [Saved]
  /// Every edit, those already pushed and unfinished ones included.
  var allChanges: [ChangedFile]?
  var latest: [ChangedFile]
  var partial: Partial?
  var checks: [Check]

  enum BranchIssue { case gone, moved }

  /// What keeps a draft from being pushed: its branch is gone, or someone else pushed to it.
  var branchIssue: BranchIssue? {
    guard let headSha else { return .gone }
    return headSha != base.sha && published?.branch == base.ref ? .moved : nil
  }
}

struct ChangesResponse: Codable, Equatable, Sendable {
  /// One of the repositories a chat changed.
  struct Repository: Codable, Equatable, Hashable, Sendable {
    var tla: String
    var repo: String
    var slug: String
    /// Where the chat works now.
    var working: Bool
    var files: Int
    var additions: Int
    var deletions: Int

    var ref: RepoRef { RepoRef(tla: tla, repo: repo) }
  }

  var baseBranch: String?
  var baseSha: String?
  var branch: String?
  var draft: Draft?
  var files: [ChangedFile]
  /// Each repository the chat changed, the working one first. Missing for a chat with one.
  var repositories: [Repository]?
}

/// The shapes of `publicationActionSchema`.
struct PublicationActionInput: Codable, Equatable, Sendable {
  struct Request: Codable, Equatable, Sendable {
    var title: String
    var body: String
  }

  /// `prepare`, `confirm`, `finish`, `stop` or `reconcile`.
  var action: String
  var requestId: String
  var id: String?
  var approval: String?
  var revision: String?
  var branch: String?
  var message: String?
  var request: Request?
  var createRequest: Bool?
}

struct DraftActionInput: Encodable, Equatable, Sendable {
  var requestId: String
  var expectedRevision: String?
  var expectedPartial: String?
  /// `restore`, `undo`, `discard`, `resume` or `drop`.
  var action: String
  var target: String?

  private enum Key: CodingKey {
    case requestId, expectedRevision, expectedPartial, action, target
  }

  /// The two that are expected are always sent, as null where there is none.
  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: Key.self)
    try container.encode(requestId, forKey: .requestId)
    try container.encode(expectedRevision, forKey: .expectedRevision)
    try container.encode(expectedPartial, forKey: .expectedPartial)
    try container.encode(action, forKey: .action)
    try container.encodeIfPresent(target, forKey: .target)
  }
}

// MARK: - Pull and merge requests

struct ChatRequest: Codable, Equatable, Hashable, Identifiable, Sendable {
  struct Checks: Codable, Equatable, Hashable, Sendable {
    var passed: Int
    var total: Int
  }

  var chatId: String
  var provider: String
  var repository: String
  var number: Int
  var title: String?
  var url: String
  /// Nil while its host cannot be read.
  var state: String?
  var draft: Bool
  var checks: String?
  var additions: Int?
  var deletions: Int?
  var checkCounts: Checks?

  var id: String { url }
}

struct RepositoryRequest: Codable, Equatable, Identifiable, Sendable {
  struct Label: Codable, Equatable, Hashable, Sendable {
    var name: String
    var color: String?
  }

  var number: Int
  var title: String
  var url: String
  var state: String
  var draft: Bool
  var author: String?
  var sourceBranch: String
  var targetBranch: String
  var createdAt: String
  var updatedAt: String
  var labels: [Label]
  var comments: Int
  var approved: Bool
  var checks: String?

  var id: Int { number }
}

struct RepositoryRequests: Codable, Equatable, Sendable {
  struct Counts: Codable, Equatable, Sendable {
    var open: Int
    var merged: Int
    var closed: Int
    var all: Int
  }

  var provider: String
  var url: String
  var counts: Counts
  var items: [RepositoryRequest]
  var next: String?
  /// The branch the chat published, when it has one. Its requests are the chat's own.
  var chatBranch: String?
}

struct RepositoryRequestDetail: Codable, Equatable, Sendable {
  struct Run: Codable, Equatable, Sendable {
    var name: String
    var status: String
    var url: String?
  }

  struct Commit: Codable, Equatable, Sendable {
    var sha: String
    var title: String
    var author: String?
    var at: String
  }

  struct Note: Codable, Equatable, Sendable {
    var author: String?
    var body: String
    var at: String
  }

  var number: Int
  var title: String
  var url: String
  var state: String
  var draft: Bool
  var author: String?
  var sourceBranch: String
  var targetBranch: String
  var createdAt: String
  var updatedAt: String
  var labels: [RepositoryRequest.Label]
  var comments: Int
  var approved: Bool
  var checks: String?
  var provider: String
  var description: String
  var additions: Int?
  var deletions: Int?
  var files: Int?
  var approvedBy: [String]
  var runs: [Run]
  /// Newest last.
  var commits: [Commit]
  var notes: [Note]
}

// MARK: - Side chats

struct SideTurn: Codable, Equatable, Identifiable, Sendable {
  var id: String
  var question: String
  var model: String?
  var effort: String?
  /// `request` is the exact, unsent text to review before it goes to the main chat.
  var kind: String
  var text: String
  var sent: Bool
}

struct SideChatHistory: Codable, Equatable, Sendable {
  struct Chat: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var title: String
  }

  var models: TaskModels?
  var mainModel: String?
  var chats: [Chat]
  var turns: [SideTurn]
}

struct SideQuestion: Codable, Equatable, Sendable {
  var chatId: String
  var id: String
  /// How many turns the side chat had when this was asked.
  var after: Int
  var question: String
  var model: String?
  var effort: String?
}

// MARK: - What the app sends

struct TurnInput: Codable, Equatable, Sendable {
  struct Attachment: Codable, Equatable, Sendable {
    /// `uploads` names files sent ahead of the message, `files` holds them.
    var kind: String
    var ids: [String]?
    var files: [ChatFile]?
  }

  var intent: String
  var autoSelect: Bool?
  /// Turns plan mode on or off, for this message and those after it. Nil leaves it as it is.
  var planning: Bool?
  /// Accepts the plan that this event holds, which turns plan mode off.
  var approvesPlan: Int?
  var attachment: Attachment?
  /// Publish this exact revision, and only with `createRequest` also push it.
  var createRequest: Bool?
  var publicationRevision: String?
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
  var projectId: String?
  var setupEnvironment: Bool?
  var turn: TurnInput?
  var baseBranch: String?
}

struct MessageInput: Codable, Equatable, Sendable {
  var text: String
  var queue: Bool?
  var scopeVersion: Int?
  /// The side chat's turn that this request came from.
  var sideChatId: String?
  var turn: TurnInput?
  var requestId: String?
}

struct QueueActionInput: Codable, Sendable {
  var seq: Int
  var action: String
  var text: String?
}

struct ChatRepositoriesInput: Codable, Equatable, Sendable {
  /// The suggestion of the turn that this answers: it is refused once the chat has gone on.
  struct Expected: Codable, Equatable, Sendable {
    var provider: String
    var slug: String
    var sha: String?
    var turn: Int
  }

  var expected: Expected?
  /// The version of the chat's list that this replaces.
  var version: Int
  /// The working repository first.
  var repositories: [RepoRef]
}
