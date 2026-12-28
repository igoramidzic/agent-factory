import Foundation

// How the sidebar lists chats. Follows the web app's `lib/sidebar.ts`.

/// The chats of one project.
struct ChatGroup: Identifiable, Equatable {
  /// "project:" and the project's ID, which is also what folds it.
  var id: String
  /// Missing while the list of projects is on its way and no chat can tell it.
  var name: String?
  var project: Project?
  var chats: [TaskDto]
}

struct SidebarChats: Equatable {
  static let projectsSection = "section:projects"
  static let otherSection = "section:other"

  var projects: [ChatGroup] = []
  /// The chats that belong to no project.
  var other: [TaskDto] = []

  static func key(project id: String) -> String { "project:" + id }

  /// Groups with chats come first, ordered by their first chat in the chosen sort. Projects
  /// without chats follow, in the order they are listed.
  init(chats: [TaskDto], projects listed: [Project]?, sort: String) {
    let when: (TaskDto) -> String =
      sort == "created" ? { $0.createdAt } : { $0.lastActivity }
    let known = Dictionary((listed ?? []).map { ($0.id, $0) }, uniquingKeysWith: { $1 })
    var groups: [String: ChatGroup] = [:]
    var order: [String] = []
    for task in chats.sorted(by: { when($0) > when($1) }) {
      guard let id = task.projectId, listed == nil || known[id] != nil else {
        other.append(task)
        continue
      }
      if groups[id] == nil {
        groups[id] = ChatGroup(
          id: Self.key(project: id), name: known[id]?.name, project: known[id], chats: [])
        order.append(id)
      }
      if groups[id]?.name == nil, let launched = task.environment, launched.id == id {
        groups[id]?.name = launched.name
      }
      groups[id]?.chats.append(task)
    }
    for project in listed ?? [] where groups[project.id] == nil {
      groups[project.id] = ChatGroup(
        id: Self.key(project: project.id), name: project.name, project: project, chats: [])
      order.append(project.id)
    }
    projects = order.compactMap { groups[$0] }
  }

  /// Every chat in the order the sidebar shows them.
  var ordered: [TaskDto] { projects.flatMap(\.chats) + other }
}

/// What the glyph beside a chat in the sidebar says.
enum ChatState: Equatable {
  case none
  case working
  case queued
  case failed
  case newResult
  case newFailure
  /// Only a side chat: the text it wrote for the main chat waits to be reviewed.
  case needsYou
  /// A plan waits for the reader to decide.
  case planReady

  /// Worth a bolder row: the reader has something to look at.
  var isLoud: Bool {
    self == .newResult || self == .newFailure || self == .needsYou || self == .planReady
  }

  var label: String? {
    switch self {
    case .none: nil
    case .working: "Working"
    case .queued: "Waiting to start"
    case .failed, .newFailure: "Failed"
    case .newResult: "New result"
    case .needsYou: "Needs your answer"
    case .planReady: "Plan ready for review"
    }
  }

  /// The state that speaks for all of these, the most pressing first.
  static func pressing(_ states: some Sequence<ChatState>) -> ChatState {
    let present = Array(states)
    let order: [ChatState] = [
      .needsYou, .planReady, .newFailure, .newResult, .working, .queued, .failed,
    ]
    return order.first { present.contains($0) } ?? .none
  }
}

/// The rows the list has loaded: chats, and the sub-agents they started.
struct ChatList: Equatable {
  private(set) var chats: [TaskDto] = []
  /// Sub-agents by the chat at the top, which is the only one of them the sidebar lists.
  private(set) var agents: [String: [TaskDto]] = [:]
  private var rows: [String: TaskDto] = [:]

  init() {}

  init(_ tasks: [TaskDto]) {
    for task in tasks where task.archivedAt == nil {
      if let known = rows[task.id], known.updatedAt >= task.updatedAt { continue }
      rows[task.id] = task
    }
    nest()
  }

  /// The list once its first page was read again, and whether it goes on past that page.
  /// `start` is the list as it was when the page was asked for. What changed since is newer than
  /// the page, which can also still have a chat that is gone.
  func refreshed(by page: [TaskDto], oldest: String, since start: ChatList) -> (
    list: ChatList, hasOlder: Bool
  ) {
    let gone = Set(start.rows.keys).subtracting(rows.keys)
    let page = page.filter { row in
      !gone.contains(row.id) && row.agent.map { gone.contains($0.parentId) } != true
    }
    let changed = rows.values.filter { start.rows[$0.id] != $0 }
    // Keep older pages already loaded; the first page is the freshest view of the rest.
    let fresh = Set(page.map(\.id))
    let older = rows.values.filter { row in
      guard !fresh.contains(row.id) else { return false }
      let chat = row.agent.flatMap { rows[$0.parentId] } ?? row
      return chat.createdAt < oldest && !fresh.contains(chat.id)
    }
    // Of two copies that are equally new, the first one stays.
    return (ChatList(changed + page + older), !older.isEmpty)
  }

  var all: [TaskDto] { Array(rows.values) }

  subscript(id: String) -> TaskDto? { rows[id] }

  /// Returns whether it was taken: an older copy is not.
  @discardableResult
  mutating func put(_ task: TaskDto) -> Bool {
    if let known = rows[task.id] {
      guard task.updatedAt >= known.updatedAt, task != known else { return false }
      rows[task.id] = task
      if known.agent == nil, let index = chats.firstIndex(where: { $0.id == task.id }) {
        chats[index] = task
        return true
      }
    } else {
      rows[task.id] = task
    }
    nest()
    return true
  }

  mutating func setActivity(_ id: String, _ activity: [EventDto]) {
    guard var row = rows[id], row.agent != nil else { return }
    row.activity = activity
    rows[id] = row
    nest()
  }

  /// A chat that leaves the list takes its sub-agents with it.
  mutating func remove(_ id: String) {
    guard rows.removeValue(forKey: id) != nil else { return }
    for agent in agents[id] ?? [] { rows[agent.id] = nil }
    nest()
  }

  private mutating func nest() {
    chats = []
    agents = [:]
    for task in rows.values {
      guard task.agent != nil else {
        chats.append(task)
        continue
      }
      // Under the chat at the top, should a sub-agent ever have started one of its own.
      var top = task
      var passed: Set<String> = []
      while let agent = top.agent, passed.insert(top.id).inserted, let parent = rows[agent.parentId]
      {
        top = parent
      }
      if top.agent == nil { agents[top.id, default: []].append(task) }
    }
    for id in agents.keys { agents[id]?.sort { ($0.agent?.ordinal ?? 0) < ($1.agent?.ordinal ?? 0) } }
  }
}
