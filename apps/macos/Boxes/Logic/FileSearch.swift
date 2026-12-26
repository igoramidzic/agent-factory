import Foundation

// Finding a file or a plugin to name in a message. Follows the web app's
// `hooks/use-file-suggestions.ts`.

/// The @name being typed, in UTF-16 as text views count.
struct MentionQuery: Equatable {
  /// Where its @ stands.
  var start: Int
  /// The caret, which it reaches up to.
  var end: Int
  var text: String
}

extension Mentions {
  private static let typing = try! NSRegularExpression(pattern: #"(?:^|[\s(])@([^\s@"]*)$"#)

  /// The name being typed right before the caret, if it is one.
  static func query(in text: String, caret: Int) -> MentionQuery? {
    let source = text as NSString
    guard caret <= source.length else { return nil }
    let before = source.substring(to: caret)
    guard
      let match = typing.firstMatch(
        in: before, range: NSRange(location: 0, length: (before as NSString).length))
    else { return nil }
    let query = source.substring(with: match.range(at: 1))
    // A plugin's written-out form is complete, not a name being typed.
    if query.lowercased().hasPrefix("[jira]") { return nil }
    return MentionQuery(start: match.range(at: 1).location - 1, end: caret, text: query)
  }
}

/// Where the files that a message can name are.
struct FileScope: Equatable {
  /// A version of a chat, whose files can differ from the repository's.
  struct Chat: Equatable {
    var id: String
    var version: Int
    /// Changes when the chat's own files did.
    var revision: Int
  }

  var repositories: [RepoRef]
  var chat: Chat?

  func source(_ index: Int) -> FileSource {
    if let chat { return .chat(task: chat.id, version: chat.version, source: index) }
    return .repository(repositories[index])
  }

  /// Where a file that someone names out loud can be, with paths as the file list writes them.
  var spoken: [(source: FileSource, prefix: String)] {
    repositories.prefix(5).indices.map { index in
      (source(index), index > 0 ? FileSearch.prefix(repositories[index]) : "")
    }
  }
}

struct FileMatch: Equatable {
  /// How it is written in a message.
  var name: String
  var title: String
  var label: String
  /// A repository to look in, not a file yet.
  var repository = false
}

enum FileSearch {
  static let limit = 50
  /// A catalog with more repositories than this is narrowed down to one by name first.
  static let maxTrees = 8

  static func prefix(_ ref: RepoRef) -> String { ref.label + "/" }

  struct Group {
    var prefix: String
    var paths: [String]
  }

  /// Exact names first, then those that start with the text, contain it, or lie in a folder
  /// that does.
  static func match(_ groups: [Group], _ query: String) -> [FileMatch] {
    let lower = query.lowercased()
    let named = groups.first { !$0.prefix.isEmpty && lower.hasPrefix($0.prefix.lowercased()) }
    let sources = named.map { [$0] } ?? groups
    let needle = String(lower.dropFirst(named?.prefix.count ?? 0))
    var ranks: [[FileMatch]] = [[], [], [], []]
    // Takes turns between repositories, so a large one cannot fill the list on its own.
    for row in 0..<(sources.map(\.paths.count).max() ?? 0) {
      for source in sources where row < source.paths.count {
        let path = source.paths[row]
        guard needle.isEmpty || path.lowercased().contains(needle) else { continue }
        let name = source.prefix + path
        let title = path.split(separator: "/").last.map(String.init) ?? path
        let file = title.lowercased()
        let rank =
          file == needle ? 0 : file.hasPrefix(needle) ? 1 : file.contains(needle) ? 2 : 3
        guard ranks[rank].count < limit else { continue }
        let folder = name.lastIndex(of: "/").map { String(name[..<$0]) } ?? ""
        ranks[rank].append(FileMatch(name: name, title: title, label: folder))
        if needle.isEmpty, ranks[rank].count == limit { return ranks[rank] }
      }
    }
    return Array(ranks.joined().prefix(limit))
  }

  /// Repositories by name, to look into one of them.
  static func repositories(_ choices: [RepoRef], _ query: String) -> [FileMatch] {
    choices.filter { prefix($0).lowercased().contains(query.lowercased()) }
      .prefix(limit)
      .map { ref in
        let parts = ref.label.split(separator: "/").map(String.init)
        return FileMatch(
          name: prefix(ref), title: parts.last ?? ref.label,
          label: parts.dropLast().joined(separator: "/"), repository: true)
      }
  }
}
