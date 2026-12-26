#if DEBUG
  import Foundation

  /// A made-up board that changes in memory, to try edits, comments and dragging without
  /// touching the one on the server: `-snapshotSample YES`.
  final class JiraSample: JiraAPI, @unchecked Sendable {
    static let asked: JiraSample? =
      UserDefaults.standard.bool(forKey: "snapshotSample") ? JiraSample() : nil
    /// Who is looking, as the page sees it.
    static let user = "sam"

    private let lock = NSLock()
    private var board = JiraSample.make()

    private static func make() -> JiraBoard {
      let people = [("sam", "Sam Lee"), ("ada", "Ada Park"), ("ben", "Ben Cole")]
      let rows: [(String, String, String, String, String, String?)] = [
        ("Ready", "Show the build's time on every card", "Story", "High", "Experience", "sam"),
        ("Ready", "Retry a job that lost its runner", "Task", "Medium", "Reliability", nil),
        ("Ready", "Rename the staging bucket", "Task", "Low", "", "ada"),
        (
          "In progress", "Totals are off by a cent after a discount", "Bug", "High", "Billing",
          "sam"
        ),
        ("In progress", "Search issues by their label", "Story", "Medium", "Experience", "ben"),
        ("In review", "Keep the last ten exports", "Task", "Low", "Platform", "ada"),
        ("Done", "Sign in with a passkey", "Story", "High", "Security", "ben"),
        ("New", "Write down how a release is cut", "Task", "Medium", "Docs", nil),
        ("New", "Dark chart colours are hard to tell apart", "Bug", "Low", "Experience", nil),
        ("In refinement", "Archive projects nobody opens", "Story", "Medium", "Platform", "ada"),
      ]
      return JiraBoard(
        people: people.map { .init(id: $0.0, name: $0.1, sample: $0.0 != "sam") },
        issues: rows.enumerated().map { index, row in
          JiraIssue(
            id: 101 + index, revision: 1, label: row.4, summary: row.1,
            description: index == 1 ? "" : "What is there now, and what should be.\n\nNo repo yet.",
            status: row.0, kind: row.2, priority: row.3, assignee: row.5,
            reporter: index % 2 == 0 ? "ada" : nil)
        },
        comments: [
          .init(
            id: "a", issueId: 104, body: "It happens when the discount is 12.5%.", author: "ada",
            bot: false, createdAt: "2026-12-18T09:20:00Z"),
          .init(
            id: "b", issueId: 104, body: "@Codi-Integration implement this ticket", author: "sam",
            bot: false, createdAt: "2026-12-18T10:02:00Z"),
          .init(
            id: "c", issueId: 104, body: "I am on it. The change comes as a merge request.",
            author: nil, bot: true, createdAt: "2026-12-18T10:02:05Z",
            task: .init(
              id: "sample", status: "awaiting_input",
              mr: "https://gitlab.example/demo/shop/api/-/merge_requests/9")),
          .init(
            id: "d", issueId: 104, body: "Thanks!\nI will look at it tomorrow.", author: "gone",
            bot: false, createdAt: "2026-12-18T10:30:00Z"),
        ])
    }

    func jiraBoard() async throws -> JiraBoard { lock.withLock { board } }

    func changeJira(_ change: Payload) async throws -> Int {
      try await Task.sleep(for: .milliseconds(200))
      print("jira change: \(change)")
      return try lock.withLock { try apply(change) }
    }

    private func apply(_ change: Payload) throws -> Int {
      var fields: Payload = [:]
      if case .object(let given)? = change["fields"] { fields = given }
      func text(_ value: JSONValue?) -> String? {
        if case .string(let text)? = value { return text }
        return nil
      }
      func number(_ value: JSONValue?) -> Int? {
        if case .number(let number)? = value { return Int(number) }
        return nil
      }
      func edited(_ old: JiraIssue) -> JiraIssue {
        var issue = old
        issue.summary = text(fields["summary"]) ?? issue.summary
        issue.description = text(fields["description"]) ?? issue.description
        issue.label = text(fields["label"]) ?? issue.label
        issue.status = text(fields["status"]) ?? issue.status
        issue.kind = text(fields["kind"]) ?? issue.kind
        issue.priority = text(fields["priority"]) ?? issue.priority
        if let assignee = fields["assignee"] { issue.assignee = text(assignee) }
        return issue
      }
      if text(change["action"]) == "create" {
        let blank = JiraIssue(
          id: (board.issues.map(\.id).max() ?? 100) + 1, revision: 1, label: "", summary: "",
          description: "", status: "New", kind: "Task", priority: "Medium", reporter: Self.user)
        board.issues.append(edited(blank))
        return blank.id
      }
      guard let id = number(change["id"]),
        let index = board.issues.firstIndex(where: { $0.id == id })
      else { throw APIError(status: 404, message: "The issue is gone.") }
      if text(change["action"]) == "comment" {
        board.comments.append(
          .init(
            id: text(change["nonce"]) ?? "", issueId: id, body: text(change["body"]) ?? "",
            author: Self.user, bot: false, createdAt: "2026-12-19T10:00:00Z"))
        return id
      }
      var issue = edited(board.issues.remove(at: index))
      issue.revision += 1
      let before = number(change["before"])
      let place = board.issues.firstIndex { $0.id == before } ?? board.issues.count
      board.issues.insert(issue, at: place)
      return id
    }
  }
#endif
