import Foundation

// What a comment on a Jira issue would start, and where. Follows `packages/core/src/jira.ts`, so
// that the page says the same as what the server then does.

/// A repository by the names people call it.
struct JiraRepository: Equatable {
  var tla: String
  var name: String
  var slug: String
  var aliases: [String] = []

  var label: String { tla + "/" + name }
}

enum JiraCommand {
  private static func regex(_ pattern: String) -> NSRegularExpression? {
    try? NSRegularExpression(pattern: pattern, options: .caseInsensitive)
  }

  private static let command = regex(
    #"^@Codi-Integration\b[:,]?\s+(?:please\s+)?(?:implement|start|kick off|build|fix|run)\b"#)
  private static let field = regex(
    #"\brepo(?:sitory)?\s*[:=]\s*[`"']?((?:gitlab:)?[A-Za-z0-9_./-]+)[`"']?(?=\z|[\s,;!?)])"#)
  private static let inRepository = regex(#"\bin repo(?:sitory)?\s+([A-Za-z0-9_./-]+)\z"#)
  private static let project = regex(#"^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+$"#)
  private static let aboutTicket = regex(#"\b(?:for|on) (?:this|the) (?:issue|ticket|story)\b"#)
  private static let namesPlace = regex(#"\b(?:in|for|repo|repository|on)\s+\S"#)
  private static let mention = regex(#"^@Codi-Integration\s*"#)

  private static func trim(_ text: String) -> String {
    text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func matches(_ regex: NSRegularExpression?, _ text: String) -> Bool {
    regex?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
  }

  private static func removing(_ regex: NSRegularExpression?, _ text: String) -> String {
    regex?.stringByReplacingMatches(
      in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "") ?? text
  }

  /// The first group of every match.
  private static func captures(_ regex: NSRegularExpression?, _ text: String) -> [String] {
    (regex?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? []).compactMap {
      Range($0.range(at: 1), in: text).map { String(text[$0]) }
    }
  }

  private static func withoutDots(_ name: String) -> String {
    name.replacingOccurrences(of: #"\.+$"#, with: "", options: .regularExpression)
  }

  /// Whether the comment starts work.
  static func isCommand(_ text: String) -> Bool { matches(command, trim(text)) }

  /// The bot's name can finish what is being typed.
  static func suggestsBot(_ text: String) -> Bool {
    let typed = String(text.drop { $0.isWhitespace }).lowercased()
    return typed.hasPrefix("@") && JiraFields.bot.lowercased().hasPrefix(typed)
  }

  /// Turns what is typed into a command. A command stays as it is.
  static func command(from text: String) -> String {
    isCommand(text)
      ? text : JiraFields.bot + " implement this ticket " + removing(mention, text)
  }

  /// Replaces explicit fields, so that choosing again never leaves two targets.
  static func with(repository name: String, _ text: String) -> String {
    removing(field, text).replacingOccurrences(
      of: #"\s+$"#, with: "", options: .regularExpression) + "\nRepo: " + name
  }

  /// A GitLab project the comment names by its path. Paths are never taken from the ticket.
  static func gitlabPath(_ text: String, _ repositories: [JiraRepository]) -> String? {
    let text = trim(text)
    let fields = captures(field, text)
    guard fields.count <= 1, let raw = fields.first ?? captures(inRepository, text).first else {
      return nil
    }
    var path = withoutDots(raw)
    // Names that are already saved, ambiguous ones too, are left to the catalog.
    if path.lowercased().hasPrefix("gitlab:") {
      path = String(path.dropFirst(7))
    } else if repositories.contains(where: { resolve([$0], path) != nil }) {
      return nil
    }
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    guard path.count <= 500, matches(project, path), !parts.contains("."), !parts.contains("..")
    else { return nil }
    return path
  }

  /// The one repository a command is for: what it names, or else what the ticket names. Nil
  /// where that is none or more than one.
  static func repository(
    _ issue: JiraIssue, _ text: String, _ repositories: [JiraRepository]
  ) -> JiraRepository? {
    func candidates(_ text: String) -> [String] {
      let fields = captures(field, text)
      if !fields.isEmpty { return fields }
      let words = text.split { character in
        !(character.isASCII && (character.isLetter || character.isNumber)
          || "_./-".contains(character))
      }
      return words.map { withoutDots(String($0)) }.filter { word in
        let wanted = word.lowercased()
        return !word.isEmpty
          && repositories.contains { repository in
            ([repository.name, repository.slug, repository.label] + repository.aliases)
              .contains { $0.lowercased() == wanted }
          }
      }
    }
    let instruction = removing(aboutTicket, removing(command, trim(text)))
    var names = candidates(instruction)
    if names.isEmpty && !matches(namesPlace, instruction) {
      names = candidates(issue.summary + "\n" + issue.description)
    }
    let found = names.map { resolve(repositories, withoutDots($0)) }
    guard let first = found.first, found.allSatisfy({ $0 == first }) else { return nil }
    return first
  }

  /// Follows `resolveRepo` in `packages/core/src/catalog/resolver.ts`.
  private static func resolve(_ repositories: [JiraRepository], _ selection: String)
    -> JiraRepository?
  {
    let wanted = trim(selection).lowercased()
    guard !wanted.isEmpty else { return nil }
    // An alias must never shadow the catalog's own name for another repository.
    let named = repositories.filter { $0.label.lowercased() == wanted }
    if !named.isEmpty { return named.count == 1 ? named[0] : nil }
    let matches = repositories.filter { repository in
      ([repository.name, repository.slug] + repository.aliases).contains {
        $0.lowercased() == wanted
      }
    }
    return matches.count == 1 ? matches[0] : nil
  }
}
