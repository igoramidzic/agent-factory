import Foundation

// How the agent's work reads: a run of it in one line, and each step in a row under that.
// Follows the web app's `lib/tool-labels.ts`.

/// One step in a row: what was done, to what, and where.
struct StepLabel: Equatable {
  var said: String
  /// What it was about, which stands out in the row.
  var subject: String?
  var rest: String?
}

enum ToolLabel {
  /// While it does it, once it is done, and when it could not, where that is told.
  private struct Words {
    var active: String
    var done: String
    var failed: String?

    init(_ active: String, _ done: String, _ failed: String? = nil) {
      self.active = active
      self.done = done
      self.failed = failed
    }
  }

  /// Several tools do each of these, and they are told as one.
  private static let kinds: [String: String] = [
    "read_file": "read", "read_document": "read", "read_instructions": "read", "read": "read",
    "view_file": "read",
    "edit_document": "edit", "edit": "edit", "edit_file": "edit", "replace_file_content": "edit",
    "multi_replace_file_content": "edit",
    "write_document": "write", "write_file": "write", "write_to_file": "write",
    "search_code": "search", "search_files": "search", "grep_search": "search",
    "find_by_name": "search",
    "list_files": "list", "list_dir": "list",
  ]

  private static func matches(_ text: String, _ pattern: String) -> Bool {
    text.range(of: pattern, options: .regularExpression) != nil
  }

  /// What a command is for, where it is one that everybody runs.
  private static func commandKind(_ command: String) -> String {
    if matches(command, #"^(rg|grep|git grep|find)\s"#) { return "search" }
    if matches(
      command,
      #"^((npm|pnpm|yarn|bun) (run )?test|pytest|python3? -m pytest|go test|cargo test)\b"#)
    {
      return "test"
    }
    return matches(command, #"^git diff\b"#) ? "diff" : "command"
  }

  /// The shells of older agents. Today's commands are items of their own.
  private static func isShell(_ name: String) -> Bool {
    name == "bash" || name == "shell" || name == "run_command"
  }

  private static func kind(_ tool: ToolCall) -> String {
    isShell(tool.name) ? commandKind(tool.summary) : kinds[tool.name] ?? tool.name
  }

  /// "a file", or how many.
  private static func many(_ count: Int, _ one: String, _ more: String) -> String {
    count == 1 ? one : "\(count) \(more)"
  }

  private static func lastPart(_ path: String) -> String {
    path.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? path
  }

  private static func file(
    _ active: String, _ done: String, _ summary: String, _ count: Int, _ path: String?
  ) -> Words {
    // Older calls only have "Read src/fee.ts", after the repository where a chat has several.
    let path = (path ?? summary)
      .replacingOccurrences(of: "Inspect relevant source ranges", with: "related files")
      .replacingOccurrences(
        of: #"^(?:.* · )?(?:Read|Inspect)(?: |$)"#, with: "", options: .regularExpression)
      .replacingOccurrences(of: #" \+\d+ −\d+$"#, with: "", options: .regularExpression)
    let name = path.hasPrefix("{") ? "" : lastPart(path)
    let what = many(count, name.isEmpty ? "a file" : name, "files")
    return Words("\(active) \(what)", "\(done) \(what)")
  }

  /// The summary is what it does there, such as "Read Jira issue APP-1".
  private static func lookup(_ place: String, _ summary: String, _ count: Int) -> Words {
    let verbs = [
      "Read": ("Reading", "Read"), "List": ("Listing", "Listed"),
      "Search": ("Searching", "Searched"), "Find": ("Looking for", "Looked for"),
    ]
    let failed = "Couldn’t read " + place
    if count == 1, let space = summary.firstIndex(of: " "),
      let verb = verbs[String(summary[..<space])]
    {
      let what = summary[space...]
      return Words(verb.0 + what, verb.1 + what, failed)
    }
    return Words("Reading " + place, "Read " + place, failed)
  }

  /// From what a call says of itself, and how many there were. Nil for a tool without words.
  private static func words(
    _ kind: String, summary: String, count: Int, detail: ToolDetail
  ) -> Words? {
    switch kind {
    case "read": return file("Reading", "Read", summary, count, detail.path)
    case "edit": return file("Editing", "Edited", summary, count, detail.path)
    case "write": return file("Writing", "Wrote", summary, count, detail.path)
    case "search":
      if count == 1, let query = detail.query {
        return Words("Searching for “\(query)”", "Searched for “\(query)”")
      }
      return Words("Searching code", "Searched code" + (count > 1 ? " \(count) times" : ""))
    case "test": return Words("Running tests", "Ran tests")
    case "diff": return Words("Checking changes", "Checked changes")
    case "command":
      let what = many(count, "a command", "commands")
      return Words("Running " + what, "Ran " + what)
    case "list":
      let what = many(count, detail.path ?? "a directory", "directories")
      return Words("Listing " + what, "Listed " + what)
    case "read_diff": return Words("Reading the changes", "Read the changes")
    case "resolve_revision": return Words("Checking revision", "Checked revision")
    case "search_repositories":
      return Words("Looking for repositories", "Looked for repositories")
    case "search_codebase_index":
      return Words(
        "Searching the codebase index",
        "Searched the codebase index" + (count > 1 ? " \(count) times" : ""))
    case "describe_repository":
      let name = detail.query.map(lastPart) ?? ""
      let what = many(count, name.isEmpty ? "a repository" : name, "repositories")
      return Words("Looking up " + what, "Looked up " + what)
    case "find_dependents":
      let name = detail.query.map(lastPart) ?? ""
      let what = many(count, name.isEmpty ? "a repository" : name, "repositories")
      return Words("Checking what uses " + what, "Checked what uses " + what)
    case "find_references":
      let what = many(count, detail.query ?? "a name", "names")
      return Words("Looking for references to " + what, "Looked for references to " + what)
    case "propose_repository": return Words("Suggesting a repository", "Suggested a repository")
    case "work_in_repository":
      // The summary is the repository, by workspace and name.
      let name = summary.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
        .joined(separator: "/")
      let where_ = many(count, name.isEmpty ? "another repository" : name, "repositories")
      return Words(
        "Moving to " + where_, "Moved to " + where_, count == 1 ? "Couldn’t move to " + where_ : nil)
    case "web_fetch":
      return Words(
        "Reading the web", "Read " + many(count, "a web page", "web pages"),
        "Couldn’t read the page")
    case "ask_codebase_analyst":
      return Words(
        "Asking Codebase Analyst", "Asked Codebase Analyst",
        count == 1 ? "Couldn’t ask Codebase Analyst" : nil)
    case "gitlab_read": return lookup("GitLab", summary, count)
    case "jira_read": return lookup("Jira", summary, count)
    case "jira_propose":
      return Words(
        "Drafting a Jira change", "Drafted a Jira change", "Couldn’t draft a Jira change")
    case "open_request":
      // The summary is the request, such as "pull request #42".
      return Words("Checking " + summary, "Checked " + summary, "Couldn’t check " + summary)
    case "propose_reply":
      return Words("Drafting a reply", "Drafted a reply", "Couldn’t draft a reply")
    case "propose_skill":
      return Words("Drafting a skill", "Drafted a skill", "Couldn’t draft a skill")
    case "read_skill":
      return Words(
        "Reading a skill", "Read " + many(count, "a skill", "skills"), "Couldn’t read a skill")
    case "use_skill": return Words("Using a skill", "Used a skill")
    case "update_memory": return Words("Updating memory", "Updated memory")
    case "present_plan":
      return Words("Writing the plan", "Wrote the plan", "Couldn’t finish the plan")
    case "carry_out":
      // The summary says which kind of proposal it was: mostly a reply.
      switch summary {
      case "jira": return Words("Changing Jira", "Changed Jira", "Couldn’t change Jira")
      case "skill": return Words("Saving the skill", "Saved the skill", "Couldn’t save the skill")
      default:
        let what = many(count, "the reply", "replies")
        return Words("Sending " + what, "Sent " + what, "Couldn’t send " + what)
      }
    case "offer_publication":
      switch summary {
      case "push":
        return Words("Pushing the branch", "Pushed the branch", "Couldn’t push the branch")
      case "pull-request": return Words("Creating the PR", "Created the PR", "Couldn’t create the PR")
      case "merge-request":
        return Words("Creating the MR", "Created the MR", "Couldn’t create the MR")
      default: return Words("Pushing the commit", "Pushed the commit", "Couldn’t push the commit")
      }
    case "spawn_agent":
      let what = many(count, "a sub-agent", "sub-agents")
      return Words("Starting " + what, "Started " + what)
    case "message_agent":
      // The service's own line for it is "Message" and the sub-agent's name.
      let name = summary.hasPrefix("Message ") ? String(summary.dropFirst(8)) : summary
      let whom = many(count, name.isEmpty ? "a sub-agent" : name, "sub-agents")
      return Words(
        "Messaging " + whom, "Messaged " + whom, count == 1 ? "Couldn’t message " + whom : nil)
    case "message_parent":
      return Words(
        "Messaging the main chat", "Messaged the main chat", "Couldn’t message the main chat")
    default: return nil
    }
  }

  /// One line for calls of one kind.
  private static func told(_ calls: [ToolCall], active: Bool) -> String {
    let kind = kind(calls[0])
    let count = calls.reduce(0) { $0 + ($1.detail?.paths?.count ?? 1) }
    if kind == "web_fetch" && !active && count > 1 {
      let read = calls.filter { $0.result?.failed == false }.count
      if read < count { return "Read \(read) of \(count) web pages" }
    }
    // It failed only if no try worked.
    let call = calls.first { $0.result?.failed != true } ?? calls[0]
    var given = call.detail ?? ToolDetail()
    if call.name == "read_instructions", call.detail != nil {
      // Guidance is asked for by the directory it is about.
      given = ToolDetail(path: "AGENTS.md")
    } else if given.path == nil {
      given.path = given.paths?.first
    }
    guard let words = words(kind, summary: call.summary, count: count, detail: given) else {
      let name = kind.replacingOccurrences(of: "_", with: " ")
      return "\(active ? "Using" : "Used") \(name)\(count > 1 ? " × \(count)" : "")"
    }
    if active { return words.active }
    return call.result?.failed == true ? words.failed ?? words.done : words.done
  }

  /// More kinds of work than this do not fit on a line.
  private static let kindsShown = 4

  /// Each kind of work in a run, in the order it began.
  private static func parts(_ tools: [ToolCall], active: Bool) -> [String] {
    var order: [String] = []
    var groups: [String: [ToolCall]] = [:]
    for tool in tools {
      let kind = kind(tool)
      // What one call carries out differs from the next.
      let key = kind == "carry_out" ? kind + " " + tool.summary : kind
      if groups[key] == nil { order.append(key) }
      groups[key, default: []].append(tool)
    }
    return order.map { told(groups[$0]!, active: active) }
  }

  /// "Read a.ts, searched code and ran a command"
  private static func sentence(_ all: [String]) -> String {
    let shown = all.prefix(kindsShown).enumerated().map { index, part in
      index == 0 ? part : part.prefix(1).lowercased() + part.dropFirst()
    }
    let more = all.count > kindsShown ? " +\(all.count - kindsShown) more" : ""
    guard let last = shown.last else { return "" }
    let first = shown.dropLast().joined(separator: ", ")
    return (first.isEmpty ? last : first + " and " + last) + more
  }

  /// One line for a run of tool calls.
  static func label(_ tools: [ToolCall], active: Bool) -> String {
    sentence(parts(tools, active: active))
  }

  private static let serviceLine = try! NSRegularExpression(
    pattern:
      #"^(?:(.+?) · )?(?:Read|List files|Search code|Search filenames|Find repositories)(?: (.+))?$"#
  )

  /// What a call was given. Older calls only say so in their summary, and not what they looked
  /// for.
  static func detail(_ tool: ToolCall) -> ToolDetail {
    if let detail = tool.detail { return detail }
    let summary = tool.summary
    if let match = serviceLine.firstMatch(
      in: summary, range: NSRange(summary.startIndex..., in: summary))
    {
      func group(_ index: Int) -> String? {
        Range(match.range(at: index), in: summary).map { String(summary[$0]) }
      }
      return ToolDetail(repository: group(1), path: group(2))
    }
    // The service's own reads say what they are for, and some agents only gave their raw input.
    if summary.isEmpty || summary.hasPrefix("{") || summary.hasPrefix("Inspect ")
      || isShell(tool.name)
    {
      return ToolDetail()
    }
    switch kind(tool) {
    case "search": return ToolDetail(query: summary)
    case "read", "edit", "write", "list": return ToolDetail(path: summary)
    default: return ToolDetail()
    }
  }

  private static func lines(_ detail: ToolDetail) -> String? {
    guard detail.startLine != nil || detail.endLine != nil else { return nil }
    guard let end = detail.endLine else { return "from line \(detail.startLine!)" }
    return detail.startLine == end ? "line \(end)" : "lines \(detail.startLine ?? 1)–\(end)"
  }

  /// The row of one step under the line that sums up its run.
  static func step(_ tool: ToolCall, active: Bool) -> StepLabel {
    func say(_ doing: String, _ done: String) -> String { active ? doing : done }
    let summary = tool.summary
    if isShell(tool.name) { return StepLabel(said: say("Running", "Ran"), subject: summary) }
    let detail = detail(tool)
    let kind = kind(tool)
    if tool.name == "read_instructions" && tool.detail != nil {
      return StepLabel(
        said: say("Reading", "Read"), subject: "AGENTS.md", rest: detail.path.map { "for " + $0 })
    }
    switch kind {
    case "read":
      if let paths = detail.paths {
        return StepLabel(said: say("Reading", "Read"), subject: paths.joined(separator: ", "))
      }
      if let path = detail.path {
        return StepLabel(said: say("Reading", "Read"), subject: path, rest: lines(detail))
      }
    case "edit":
      if let path = detail.path { return StepLabel(said: say("Editing", "Edited"), subject: path) }
    case "write":
      if let path = detail.path { return StepLabel(said: say("Writing", "Wrote"), subject: path) }
    case "list":
      if detail.path != nil || tool.detail != nil {
        return StepLabel(
          said: say("Listing", "Listed"), subject: detail.path ?? "the root directory")
      }
    case "search":
      if let query = detail.query {
        let what = tool.name == "search_files" ? " file names for" : " code for"
        return StepLabel(
          said: say("Searching", "Searched") + what, subject: query,
          rest: detail.path.map { "in " + $0 })
      }
    case "search_repositories":
      if let query = detail.query {
        return StepLabel(
          said: say("Looking for", "Looked for") + " repositories matching", subject: query)
      }
    case "search_codebase_index":
      if let query = detail.query {
        return StepLabel(
          said: say("Searching", "Searched") + " the codebase index for", subject: query)
      }
    case "describe_repository":
      if let query = detail.query {
        return StepLabel(said: say("Looking up", "Looked up"), subject: query)
      }
    case "find_dependents":
      if let query = detail.query {
        return StepLabel(said: say("Checking", "Checked") + " what uses", subject: query)
      }
    case "find_references":
      if let query = detail.query {
        return StepLabel(
          said: say("Looking for", "Looked for") + " references to", subject: query)
      }
    default: break
    }
    let said = label([tool], active: active)
    if tool.name == "web_fetch" {
      let host = summary.hasPrefix("Fetch ") ? String(summary.dropFirst(6)) : ""
      return StepLabel(
        said: said,
        subject: host.isEmpty || matches(host, #"[\s/?#@]"#) ? nil : host)
    }
    // A tool without words of its own here has only its summary to go by.
    let own =
      tool.name == "propose_skill" || tool.name == "read_skill"
      || words(kind, summary: "", count: 1, detail: ToolDetail()) == nil
    return StepLabel(
      said: said, subject: own && !summary.isEmpty && !summary.hasPrefix("{") ? summary : nil)
  }

  /// Whether a run reads more than one repository, so that its rows have to say which.
  static func readsSeveral(_ tools: [ToolCall]) -> Bool {
    let reads = tools.filter { ["read", "search", "list"].contains(kind($0)) }
    return Set(reads.map { detail($0).repository }).count > 1
  }

  /// One line for a finished run of tool calls, edits and commands.
  static func work(_ tools: [ToolCall], _ commands: [CommandRun]) -> String {
    var edited: [String] = []
    for edit in commands.flatMap({ $0.edits ?? [] }) where !edited.contains(edit.path) {
      edited.append(edit.path)
    }
    let ran = commands.filter { $0.edits == nil }.count
    var all = parts(tools, active: false)
    if let first = edited.first {
      all.append("Edited " + many(edited.count, lastPart(first), "files"))
    }
    if ran > 0 { all.append("Ran " + many(ran, "a command", "commands")) }
    return sentence(all)
  }
}
