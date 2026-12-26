import Foundation

/// One row of the conversation. Routine activity is folded into groups so a long chat reads
/// as questions and answers, with the work between them a click away.
struct ThreadEntry: Equatable, Identifiable {
  indirect enum Kind: Equatable {
    case item(TimelineItem.Kind)
    /// A finished stretch of work before an answer: "Worked for 12s".
    case work(items: [ThreadEntry], durationMs: Double)
    case setup(items: [TimelineItem], step: String)
    case tools([ToolCall])
    /// A boundary for timing and grouping tools across passes. Never drawn.
    case agent
    case verification([CheckResult])
  }

  var seq: Int
  var at: String
  var kind: Kind

  var id: Int { seq }

  var isTools: Bool {
    if case .tools = kind { true } else { false }
  }
}

struct ChatThread: Equatable {
  var entries: [ThreadEntry] = []
  /// The agent is between tool calls with nothing to show yet.
  var thinking = false
  /// Tool groups from this index on belong to the turn in progress.
  var liveFrom = 0
}

enum ThreadBuilder {
  /// Keep brief updates intact. A report usually opens with the result, then lists details.
  static func preview(_ text: String) -> String? {
    let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if body.count <= 320 && body.components(separatedBy: "\n").count <= 5 { return nil }
    var lead = body
    if let range = body.range(of: #"\n\s*\n|\n(?=\s*(?:[-*+] |\d+\. ))"#, options: .regularExpression)
    {
      lead = String(body[..<range.lowerBound])
    }
    if lead.count <= 240 { return lead }
    if let range = lead.range(of: #"^.{1,239}[.!?](?=\s)"#, options: .regularExpression) {
      return String(lead[range])
    }
    return lead
  }

  private static func closesWork(_ kind: TimelineItem.Kind) -> Bool {
    switch kind {
    case .message(let message): message.conversation
    case .publication, .execution, .outcome, .user, .answer, .question, .pullRequest, .branch: true
    default: false
    }
  }

  static func build(_ items: [TimelineItem]) -> ChatThread {
    var entries: [ThreadEntry] = []
    var agentStart: Int?
    // A follow-up can be live while earlier turns are already finished.
    let lastOutcome =
      items.lastIndex {
        if case .outcome = $0.kind { true } else { false }
      } ?? -1
    var workStart = 0

    for (index, item) in items.enumerated() {
      if index <= lastOutcome && closesWork(item.kind) {
        if workStart < entries.count {
          let first = entries[workStart]
          var end = item.at
          if case .answer(let requestedAt, _, _) = item.kind, let requestedAt { end = requestedAt }
          let duration = (Format.millis(end) ?? 0) - (Format.millis(first.at) ?? 0)
          let folded = Array(entries[workStart...])
          entries.removeSubrange(workStart...)
          entries.append(
            ThreadEntry(
              seq: first.seq, at: first.at, kind: .work(items: folded, durationMs: duration)))
        }
        entries.append(ThreadEntry(seq: item.seq, at: item.at, kind: .item(item.kind)))
        workStart = entries.count
        agentStart = nil
        continue
      }

      let last = entries.last
      if case .log(_, true) = item.kind {
        agentStart = nil
        continue
      }

      var lastIsSetup = false
      if case .setup = last?.kind { lastIsSetup = true }
      var joinsSetup = false
      switch item.kind {
      case .repo: joinsSetup = true
      case .step(let step, _): joinsSetup = Steps.setup.contains(step)
      case .log: joinsSetup = lastIsSetup
      default: break
      }
      if joinsSetup {
        agentStart = nil
        var stepName: String?
        if case .step(let step, _) = item.kind { stepName = step }
        if case .setup(var grouped, let step)? = last?.kind {
          grouped.append(item)
          entries[entries.count - 1].kind = .setup(items: grouped, step: stepName ?? step)
        } else {
          entries.append(
            ThreadEntry(
              seq: item.seq, at: item.at,
              kind: .setup(items: [item], step: stepName ?? "resolve")))
        }
        continue
      }

      // The author's closing report and the submitted summary often describe the same pass.
      if case .message(let message) = item.kind, message.submitted,
        case .item(.message(var prior))? = last?.kind, prior.role == "author", !prior.submitted
      {
        let duplicate =
          message.text.trimmingCharacters(in: .whitespacesAndNewlines)
          == prior.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if duplicate || preview(prior.text) != nil {
          prior.submitted = true
          if !duplicate { prior.submission = message.text }
          entries[entries.count - 1].kind = .item(.message(prior))
          agentStart = nil
          continue
        }
      }

      switch item.kind {
      case .step(let step, _):
        let role = Steps.agent[step]
        agentStart = role != nil ? entries.count : nil
        if role != nil {
          entries.append(ThreadEntry(seq: item.seq, at: item.at, kind: .agent))
        } else if step == "verify" {
          entries.append(ThreadEntry(seq: item.seq, at: item.at, kind: .verification([])))
        } else {
          entries.append(ThreadEntry(seq: item.seq, at: item.at, kind: .item(item.kind)))
        }
      case .tool(let tool):
        agentStart = agentStart ?? entries.count
        if case .tools(var tools)? = last?.kind, tools.first?.role == tool.role {
          tools.append(tool)
          entries[entries.count - 1].kind = .tools(tools)
        } else {
          entries.append(ThreadEntry(seq: item.seq, at: item.at, kind: .tools([tool])))
        }
      case .checks(let checks):
        if case .verification(let known)? = last?.kind {
          entries[entries.count - 1].kind = .verification(known + checks)
        } else {
          agentStart = nil
          entries.append(ThreadEntry(seq: item.seq, at: item.at, kind: .item(item.kind)))
        }
      default:
        if case .message(let message) = item.kind, !message.submitted {
          agentStart = agentStart ?? entries.count
        } else if case .user(_, true, _, _, _) = item.kind, agentStart != nil {
          agentStart = entries.count
        } else if case .log = item.kind {
          // A log line does not end the agent's turn.
        } else {
          agentStart = nil
        }
        entries.append(ThreadEntry(seq: item.seq, at: item.at, kind: .item(item.kind)))
      }
    }

    var thinking = false
    if let agentStart {
      thinking = !entries[min(agentStart, entries.count)...].contains { entry in
        if case .tools(let tools) = entry.kind { tools.contains { $0.result == nil } } else { false }
      }
    }
    return ChatThread(entries: entries, thinking: thinking, liveFrom: agentStart ?? items.count)
  }
}

// MARK: - Tool labels

enum ToolLabel {
  private static func action(_ tool: ToolCall) -> String {
    func matches(_ pattern: String) -> Bool {
      tool.summary.range(of: pattern, options: .regularExpression) != nil
    }
    switch tool.name {
    case "bash", "shell", "run_command":
      if matches(#"^(rg|grep|git grep|find)\s"#) { return "search" }
      if matches(
        #"^((npm|pnpm|yarn|bun) (run )?test|pytest|python3? -m pytest|go test|cargo test)\b"#)
      {
        return "test"
      }
      if matches(#"^git diff\b"#) { return "diff" }
      return "command"
    case "read_instructions", "view_file", "read_file", "read": return "read"
    case "edit", "edit_file", "replace_file_content", "multi_replace_file_content": return "edit"
    case "write_file", "write_to_file": return "write"
    case "grep_search", "find_by_name": return "search"
    case "list_files", "list_dir": return "list"
    default: return tool.name
    }
  }

  /// The expanded rows keep the raw command, parameters and output.
  static func label(_ tools: [ToolCall], active: Bool) -> String {
    var order: [String] = []
    var groups: [String: [ToolCall]] = [:]
    for tool in tools {
      let key = action(tool)
      if groups[key] == nil { order.append(key) }
      groups[key, default: []].append(tool)
    }
    if order.count > 2 && !active { return "Used \(tools.count) tools" }
    let labels = order.prefix(2).map { kind in
      actionLabel(kind, first: groups[kind]![0], count: groups[kind]!.count, active: active)
    }
    guard let first = labels.first else { return "" }
    guard labels.count > 1 else { return first }
    let second = labels[1]
    let more = order.count > 2 ? " +\(order.count - 2) more" : ""
    return "\(first) and \(second.prefix(1).lowercased())\(second.dropFirst())\(more)"
  }

  private static func actionLabel(_ kind: String, first: ToolCall, count: Int, active: Bool)
    -> String
  {
    switch kind {
    case "resolve_revision": return active ? "Checking revision" : "Checked revision"
    case "search_code", "search_files", "search": return active ? "Searching code" : "Searched code"
    case "test": return active ? "Running tests" : "Ran tests"
    case "diff": return active ? "Checking changes" : "Checked changes"
    case "command":
      return "\(active ? "Running" : "Ran") \(count == 1 ? "a command" : "\(count) commands")"
    case "list":
      return "\(active ? "Listing" : "Listed") \(count == 1 ? "a directory" : "\(count) directories")"
    case "read", "edit", "write":
      let verb =
        switch kind {
        case "read": active ? "Reading" : "Read"
        case "edit": active ? "Editing" : "Edited"
        default: active ? "Writing" : "Wrote"
        }
      var file: String?
      if !first.summary.hasPrefix("{") {
        file = first.summary.components(separatedBy: "/").last?
          .replacingOccurrences(of: #" \+\d+ −\d+$"#, with: "", options: .regularExpression)
      }
      let name = (file?.isEmpty ?? true) ? "a file" : file!
      return "\(verb) \(count > 1 ? "\(count) files" : name)"
    default:
      let name = kind.replacingOccurrences(of: "_", with: " ")
      return "\(active ? "Using" : "Used") \(name)\(count > 1 ? " × \(count)" : "")"
    }
  }
}
