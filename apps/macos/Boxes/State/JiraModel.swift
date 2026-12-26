import AppKit
import Foundation

/// The routes the Jira page uses, so that debug builds can answer them with a sample board.
protocol JiraAPI: Sendable {
  func jiraBoard() async throws -> JiraBoard
  func changeJira(_ change: Payload) async throws -> Int
}

extension APIClient: JiraAPI {}

/// The Jira demo board and what is open of it. Follows the web app's `pages/jira.tsx`.
@MainActor
@Observable
final class JiraModel {
  /// The columns of the board, from left to right. New issues wait in the backlog.
  static let columns = [
    "Ready", "In progress", "In review", "In validation", "Done", "In refinement",
    "Refinement ready",
  ]
  /// Stands for "nobody" among the assignees to filter by, where empty means anyone.
  static let nobody = "none"

  let user: String
  @ObservationIgnored private let api: JiraAPI
  @ObservationIgnored private weak var app: AppModel?

  private(set) var board: JiraBoard?
  private(set) var error: String?
  /// A change is on its way, until the board shows it.
  private(set) var pending = false

  /// The list of every issue in place of the board.
  var backlog = false
  var search = ""
  var assignee = ""
  var kind = ""
  var priority = ""

  /// The issue that is open.
  private(set) var issue: Int?
  /// The status a new issue starts in, while its form is open.
  private(set) var creating: String?

  /// Counts the reads, so that a late answer to an earlier one is dropped.
  @ObservationIgnored private var reads = 0
  @ObservationIgnored private var changes = 0

  init(api: JiraAPI, user: String, app: AppModel) {
    self.api = api
    self.user = user
    self.app = app
  }

  // MARK: Board

  /// Reads the board now and every ten seconds while the window can be seen.
  func follow() async {
    while !Task.isCancelled {
      await load()
      try? await Task.sleep(for: .seconds(10))
      while !Task.isCancelled, !Storage.scripted, !NSApp.occlusionState.contains(.visible) {
        try? await Task.sleep(for: .seconds(1))
      }
    }
  }

  func load() async {
    reads += 1
    let read = reads
    do {
      let board = try await api.jiraBoard()
      guard read == reads else { return }
      if self.board != board { self.board = board }
      error = nil
      if issue != nil, current == nil {
        self.issue = nil
        if creating == nil { app?.jiraDialog = nil }
      }
    } catch {
      if read == reads && !isCancellation(error) { self.error = errorMessage(error) }
    }
  }

  var people: [JiraBoard.Person] { board?.people ?? [] }

  func person(_ id: String?) -> JiraBoard.Person? { people.first { $0.id == id } }

  func name(_ person: JiraBoard.Person) -> String {
    person.name + (person.id == user ? " (you)" : "")
  }

  /// The people to choose from, with nobody first. `none` is how nobody is written.
  func assignees(none: String) -> [JiraOption] {
    [JiraOption(value: none, label: "Unassigned", mark: .person(nil))]
      + people.map { person in
        JiraOption(
          value: person.id,
          label: name(person) + (person.sample && person.id != user ? " (sample)" : ""),
          mark: .person(person))
      }
  }

  func comments(_ issue: Int) -> [JiraBoard.Comment] {
    board?.comments.filter { $0.issueId == issue } ?? []
  }

  // MARK: Filters

  var filtered: Bool { !(search.isEmpty && kind.isEmpty && priority.isEmpty && assignee.isEmpty) }

  func clearFilters() {
    search = ""
    kind = ""
    priority = ""
    assignee = ""
  }

  var visible: [JiraIssue] {
    let needle = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return (board?.issues ?? []).filter { issue in
      (kind.isEmpty || kind == issue.kind)
        && (priority.isEmpty || priority == issue.priority)
        && (assignee.isEmpty || (issue.assignee ?? Self.nobody) == assignee)
        && (needle.isEmpty
          || "CODI-\(issue.id) \(issue.summary) \(issue.description) \(issue.label)".lowercased()
            .contains(needle))
    }
  }

  // MARK: Issues

  var current: JiraIssue? { issue.flatMap { id in board?.issues.first { $0.id == id } } }

  func open(_ id: Int) {
    creating = nil
    issue = id
    app?.jiraDialog = self
  }

  func create(in status: String) {
    issue = nil
    creating = status
    app?.jiraDialog = self
  }

  func close() {
    issue = nil
    creating = nil
    app?.jiraDialog = nil
  }

  /// Sends a change and reads the board again, whatever came of it.
  @discardableResult
  private func change(_ change: Payload) async throws -> Int {
    changes += 1
    let mine = changes
    pending = true
    defer { if mine == changes { pending = false } }
    do {
      let id = try await api.changeJira(change)
      await load()
      return id
    } catch {
      app?.toast(errorMessage(error), isError: true)
      await load()
      throw error
    }
  }

  /// `before` puts it above that issue. Without one it goes to the end of its column.
  func update(_ issue: JiraIssue, _ fields: Payload, revision: Int? = nil, before: Int? = nil)
    async throws
  {
    var payload: Payload = [
      "action": .string("update"), "id": .number(Double(issue.id)),
      "revision": .number(Double(revision ?? issue.revision)), "fields": .object(fields),
    ]
    if let before { payload["before"] = .number(Double(before)) }
    try await change(payload)
  }

  /// Moves an issue on the board. What goes wrong is said in a notice.
  func move(_ issue: JiraIssue, to status: String, before: Int? = nil) {
    guard before != issue.id else { return }
    Task { try? await update(issue, ["status": .string(status)], before: before) }
  }

  func comment(_ issue: JiraIssue, _ body: String, nonce: String) async throws {
    try await change([
      "action": .string("comment"), "id": .number(Double(issue.id)),
      "revision": .number(Double(issue.revision)), "body": .string(body), "nonce": .string(nonce),
    ])
  }

  /// Makes an issue and opens it. The filters go, as they could hide it.
  func create(_ fields: Payload) async throws {
    let id = try await change(["action": .string("create"), "fields": .object(fields)])
    clearFilters()
    if creating != nil { open(id) }
  }
}

/// An answer to one of the page's choices.
struct JiraOption: Identifiable {
  enum Mark {
    case kind(String)
    case priority(String)
    case status(String)
    case person(JiraBoard.Person?)
  }

  var value: String
  var label: String
  var mark: Mark?
  var id: String { value }

  static let kinds = JiraFields.kinds.map { JiraOption(value: $0, label: $0, mark: .kind($0)) }
  static let priorities = JiraFields.priorities.map {
    JiraOption(value: $0, label: $0, mark: .priority($0))
  }
  static let statuses = JiraFields.statuses.map {
    JiraOption(value: $0, label: $0, mark: .status($0))
  }
}

extension AppModel {
  /// Follows a link to the Jira demo board, such as `/jira?issue=12`, which the agent writes.
  func openJira(issue: Int? = nil) {
    palette = nil
    jiraIssue = issue
    route = .jira
  }
}
