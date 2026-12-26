import Foundation

// What a message names: files as `@"path"`, a plugin as `@Jira`, and the skill it starts with as
// `/name`. Follows `composerMentions` in `packages/core/src/api-contract.ts` and `skillCommand`
// in `skill-contract.ts`.

struct Mention: Equatable, Hashable {
  enum Kind: Equatable, Hashable {
    case file(path: String)
    case jira
    case skill(String)
    /// A command that the message starts with, such as `/plan`.
    case command(String)
  }

  var kind: Kind
  /// Where it stands in the text, in UTF-16 as text views count.
  var range: NSRange
  var raw: String

  /// What its chip says.
  var title: String {
    switch kind {
    case .file(let path): path.split(separator: "/").last.map(String.init) ?? path
    case .jira: "Jira"
    case .skill(let name): name
    case .command(let name): "/" + name
    }
  }

  /// The symbol before its name. Jira has a logo of its own, and a command reads as it was typed.
  var icon: String? {
    switch kind {
    case .file: "terminal"
    case .jira, .command: nil
    case .skill: "scroll"
    }
  }
}

enum Mentions {
  // A quoted file is taken whole, so an @ inside its path never names a plugin. Bare names must
  // stand alone, so emails and searches like @jira.ts never do either.
  private static let pattern = try! NSRegularExpression(
    pattern: #"@"((?:[^"\\\r\n]|\\["\\])+)"|@\[([\w-]+)\]|@([\w-]+)"#)
  private static let command = try! NSRegularExpression(
    pattern: #"^\s*/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)"#)
  private static let end = try! NSRegularExpression(pattern: #"^(?:$|[\s),!?:;]|\.(?:$|\s))"#)

  /// The files and plugins a text names, in order.
  static func named(in text: String) -> [Mention] {
    guard text.contains("@") else { return [] }
    let source = text as NSString
    return pattern.matches(in: text, range: NSRange(location: 0, length: source.length))
      .compactMap { match in
        func part(_ index: Int) -> String? {
          let range = match.range(at: index)
          return range.location == NSNotFound ? nil : source.substring(with: range)
        }
        let raw = source.substring(with: match.range)
        if let path = part(1) {
          let plain = path.replacingOccurrences(
            of: #"\\(["\\])"#, with: "$1", options: .regularExpression)
          return Mention(kind: .file(path: plain), range: match.range, raw: raw)
        }
        let explicit = part(2)
        guard (explicit ?? part(3))?.lowercased() == "jira",
          explicit != nil || standsAlone(source, match.range)
        else { return nil }
        return Mention(kind: .jira, range: match.range, raw: raw)
      }
  }

  private static func standsAlone(_ text: NSString, _ range: NSRange) -> Bool {
    if range.location > 0 {
      let before = text.substring(with: NSRange(location: range.location - 1, length: 1))
      guard before == "(" || before.allSatisfy(\.isWhitespace) else { return false }
    }
    let at = range.location + range.length
    let after = text.substring(with: NSRange(location: at, length: min(2, text.length - at)))
    return end.firstMatch(in: after, range: NSRange(location: 0, length: (after as NSString).length))
      != nil
  }

  /// The skill a message may start with, as in "/fix-tests in billing". A path such as /usr/bin
  /// is no name. Whether the person has such a skill is for the caller.
  static func command(in text: String) -> String? {
    let source = text as NSString
    guard let match = command.firstMatch(in: text, range: NSRange(location: 0, length: source.length))
    else { return nil }
    return source.substring(with: match.range(at: 1))
  }

  /// All that a message names, with the `/plan` it starts with, or the skill where the person has
  /// that one.
  static func all(in text: String, plans: Bool, hasSkill: (String) -> Bool) -> [Mention] {
    var found = named(in: text)
    if plans, let range = Plans.command(in: text) {
      let raw = (text as NSString).substring(with: range)
      found.insert(Mention(kind: .command("plan"), range: range, raw: raw), at: 0)
    } else if let name = command(in: text), hasSkill(name) {
      let range = (text as NSString).range(of: "/" + name)
      found.insert(Mention(kind: .skill(name), range: range, raw: "/" + name), at: 0)
    }
    return found
  }

  /// How a file is written in a message.
  static func file(_ path: String) -> String {
    "@\""
      + path.replacingOccurrences(of: "\\", with: "\\\\")
      .replacingOccurrences(of: "\"", with: "\\\"") + "\""
  }
}
