import Foundation

/// A chat as Markdown, to paste somewhere else: its name, what was asked, and what was said
/// since. Tool calls, steps and logs are left out, since they only say how the answer was
/// reached. Follows the web app's `lib/transcript.ts`.
enum Transcript {
  /// How the chat that started a sub-agent is named in that sub-agent's own chat.
  private static let mainChat = "Main chat"
  /// Stands for a message that was only files, which a copy leaves out.
  private static let files = "Sent files"

  private static func said(_ who: String, _ text: String) -> String {
    "**\(who):** \(text.trimmingCharacters(in: .whitespacesAndNewlines))"
  }

  static func markdown(_ task: TaskDto, _ items: [TimelineItem]) -> String {
    func or(_ text: String) -> String { text.isEmpty ? files : text }
    // A sub-agent's first message is the brief its chat's agent wrote for it.
    var parts = [
      "# \(task.title)", said(task.agent != nil ? mainChat : "You", or(task.prompt)),
    ]
    if let suggestion = task.suggestion {
      parts.append(said("Suggestion", suggestion.reason))
      parts += suggestion.sources.map(quoted)
    }
    for item in items {
      switch item.kind {
      case .user(let sent) where !sent.automatic:
        parts.append(said(sent.fromParent ? mainChat : "You", or(sent.text)))
      case .agentWord(let word): parts.append(said(word.from.name + " (sub-agent)", word.text))
      case .message(let message):
        if let plan = message.completion?.plan {
          parts.append(plan.markdown)
          continue
        }
        let text = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { continue }
        parts.append(message.role == "reviewer" ? said("Reviewer", text) : text)
      case .question(let question): parts.append(said("Question", question))
      case .answer(_, let text?, _): parts.append(said("You", text))
      case .pullRequest(_, let url?, _): parts.append("Pull request: \(url)")
      case .branch(_, let branch, _): parts.append("Branch: `\(branch)`")
      case .outcome(_, let text?):
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { parts.append(text) }
      default: break
      }
    }
    return parts.joined(separator: "\n\n") + "\n"
  }

  private static func quoted(_ source: SuggestionSource) -> String {
    var lines = [source.url.map { "[\(source.title)](\($0))" } ?? source.title]
    if source.kind == "comment", let body = source.body {
      lines.append("")
      lines += body.components(separatedBy: "\n")
    }
    return lines.map { $0.isEmpty ? ">" : "> " + $0 }.joined(separator: "\n")
  }
}

extension SuggestionSource {
  /// Where a comment or check is, for the line above it: "sam on format.ts:52".
  var title: String {
    if kind == "check" { return "Failed check: " + (name ?? "") }
    let place = file.map { file in
      (file.split(separator: "/").last.map(String.init) ?? file) + (line.map { ":\($0)" } ?? "")
    }
    return (author ?? "A deleted account") + (place.map { " on " + $0 } ?? " commented")
  }
}
