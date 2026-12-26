import Foundation

/// Marks exactly what would be sent, apart from what the agent says about it. Follows
/// `quotedText` in `packages/core/src/proposal.ts`.
enum Quoted {
  /// A link or footnote definition is left out of what Markdown shows. People agree to what
  /// they see, so text with one is shown as it was written.
  static func hides(_ text: String) -> Bool {
    text.range(
      of: #"(?m)^\s*(?:[>*+-]\s*|\d+[.)]\s*)*\[[^\]]+\]:"#, options: .regularExpression) != nil
  }

  static func text(_ text: String) -> String {
    var lines = text.components(separatedBy: "\n")
    if hides(text) {
      var longest = 2
      var run = 0
      for character in text {
        run = character == "`" ? run + 1 : 0
        longest = max(longest, run)
      }
      let fence = String(repeating: "`", count: longest + 1)
      lines = [fence] + lines + [fence]
    }
    return lines.map { line in
      ("> " + line).replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
    }.joined(separator: "\n")
  }
}
