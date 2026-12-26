import Foundation

/// What a skill's name, description and instructions may be, in the words of
/// `packages/core/src/skill-contract.ts`. The server checks the same again.
enum SkillRules {
  enum Field: CaseIterable {
    case name, description, instructions
  }

  /// What the message box and the terminal already do with a slash.
  static let reserved: Set<String> = [
    "archive", "changes", "copy-link", "model", "new", "plan", "share", "side-chat", "stop",
    "cancel", "create-skill", "exit", "help", "list", "open", "quit", "repos", "skills",
    "status", "tasks",
  ]

  /// Turns what someone types into a name as they type it: "Fix tests" becomes "fix-tests".
  static func nameAsTyped(_ text: String) -> String {
    text.lowercased()
      .replacingOccurrences(of: #"[\s_]+"#, with: "-", options: .regularExpression)
      .replacingOccurrences(of: "[^a-z0-9-]", with: "", options: .regularExpression)
      .replacingOccurrences(of: "-{2,}", with: "-", options: .regularExpression)
      .replacingOccurrences(of: "^-", with: "", options: .regularExpression)
  }

  /// What is wrong with a field, or nil.
  static func problem(_ field: Field, _ text: String) -> String? {
    switch field {
    case .name:
      let name = trimmed(text)
      if name.isEmpty { return "Name the skill." }
      if name.utf16.count > SkillLimits.name {
        return "Keep the name under \(SkillLimits.name) characters."
      }
      if name.range(of: #"^[a-z0-9]+(?:-[a-z0-9]+)*$"#, options: .regularExpression) == nil {
        return "Use lowercase letters, numbers and single hyphens, such as fix-tests."
      }
      return reserved.contains(name) ? "This name is already a command. Choose another." : nil
    case .description:
      let description = oneLine(text)
      if description.isEmpty { return "Say what the skill does and when to use it." }
      if description.utf16.count > SkillLimits.description {
        return "Keep the description under \(SkillLimits.description) characters."
      }
      return hidesCharacters(description) ? "Use plain text without hidden characters." : nil
    case .instructions:
      let instructions = trimmed(
        text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
      )
      if instructions.isEmpty { return "Write the instructions." }
      if instructions.utf16.count > SkillLimits.instructions {
        return "Keep the instructions under 16,000 characters."
      }
      return hidesCharacters(instructions, except: ["\n", "\t"])
        ? "The instructions contain hidden characters. Paste them as plain text." : nil
    }
  }

  /// Pasted text can carry instructions nobody sees. The two joiners stay: emoji and some
  /// languages need them.
  private static func hidesCharacters(_ text: String, except allowed: Set<Unicode.Scalar> = [])
    -> Bool
  {
    text.unicodeScalars.contains { scalar in
      switch scalar.properties.generalCategory {
      case .control, .format, .surrogate, .lineSeparator, .paragraphSeparator:
        scalar != "\u{200C}" && scalar != "\u{200D}" && !allowed.contains(scalar)
      default: false
      }
    }
  }

  private static func oneLine(_ text: String) -> String {
    trimmed(text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression))
  }

  /// A byte order mark counts as a space on the web, and is left out there too.
  private static func trimmed(_ text: String) -> String {
    text.trimmingCharacters(
      in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}")))
  }

  /// A link or footnote definition, which Markdown leaves out of what it shows. People agree to
  /// what they see, so text with one is shown as it was written. After `proposal.ts` in core.
  static func hidesText(_ text: String) -> Bool {
    text.range(
      of: #"(?m)^\s*(?:[>*+-]\s*|\d+[.)]\s*)*\[[^\]]+\]:"#, options: .regularExpression) != nil
  }
}
