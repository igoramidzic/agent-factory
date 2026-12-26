import Foundation

// What answers from before 2026-12-26 proposed: a reply, a change in Jira or a skill, in the
// words the agent says it in. Since then the text is a part of the answer. Follows
// `packages/core/src/proposal.ts`.

enum Proposals {
  /// Marks exactly what would be sent, apart from what the agent says about it.
  private static func quoted(_ text: String) -> String {
    var text = text
    // People agree to what they see, and Markdown leaves link definitions out.
    let hidden = #"(?m)^\s*(?:[>*+-]\s*|\d+[.)]\s*)*\[[^\]]+\]:"#
    if text.range(of: hidden, options: .regularExpression) != nil {
      let longest = text.matches(of: /`+/).map(\.0.count).max() ?? 0
      let fence = String(repeating: "`", count: max(2, longest) + 1)
      text = [fence, text, fence].joined(separator: "\n")
    }
    return text.components(separatedBy: "\n")
      .map { $0.isEmpty ? ">" : "> " + $0 }
      .joined(separator: "\n")
  }

  private static func parts(_ all: String?...) -> String {
    all.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n\n")
  }

  /// Missing: it stays. Null: nobody.
  private static func assignee(_ write: Payload) -> String? {
    guard let value = write["assignee"] else { return nil }
    return "Assignee: " + (value.string ?? "nobody")
  }

  static func text(_ action: PluginAction) -> String {
    let write = action.write
    let issue = write.str("issue") ?? "the issue"
    var text: String
    switch write.str("action") {
    case "reply":
      let to = write.record("to")
      let author = to?.str("author")?.replacingOccurrences(
        of: #"([\\`*_{}\[\]<>()#+!|~])"#, with: #"\\$1"#, options: .regularExpression)
      let comment = author.map { $0 + "’s comment" } ?? "the comment"
      let named = to?.str("url").map { "[\(comment)](<\($0)>)" } ?? comment
      text = "I’d reply to \(named):\n\n" + quoted(write.str("body") ?? "")
    case "comment":
      text = "I’d add this comment to \(issue):\n\n" + quoted(write.str("body") ?? "")
    case "transition":
      text = "I’d move \(issue) to “\(write.str("transitionName") ?? "")”."
    case "create":
      let type = write.str("issueType").map { "Type: " + $0 }
      let facts = [type, assignee(write)].compactMap { $0 }.joined(separator: "\n")
      text =
        "I’d create this issue in \(write.str("project") ?? "Jira"):\n\n"
        + quoted(
          parts(write.str("summary").map { "**\($0)**" }, write.str("description"), facts))
    case "update":
      text =
        "I’d change \(issue) to this:\n\n"
        + quoted(
          parts(
            write.str("summary").map { "**\($0)**" }, write.str("description"), assignee(write)))
    default: return ""
    }
    if let url = action.result?.url { text += "\n\nDone: [view it](\(url))" }
    return text
  }

  static func text(_ skill: SkillDraft) -> String {
    (skill.revision ? "This is the new version of" : "This is the skill,")
      + " `/\(skill.name)`:\n\n"
      + quoted(parts("*\(skill.description)*", skill.instructions))
  }
}
