import Foundation

// The files an answer rests on, and the places in its text that lead to them. Follows the web
// app's `components/source-links.tsx` and `source-preview.tsx`.

/// One file an answer cites, with the lines it used, in order.
struct CitedFile: Equatable, Hashable, Identifiable {
  struct Lines: Equatable, Hashable {
    var start: Int
    var end: Int
    /// Which of the answer's citations names them.
    var index: Int
  }

  /// The first of the answer's citations that names it.
  var index: Int
  var label: String
  /// As the answer spells it: "folder/path" in a chat with several repositories, and
  /// "repository//path" in one that it found.
  var path: String
  var passages: [Lines]

  var id: Int { index }
}

enum Citations {
  static let scheme = "boxes-source"

  static func files(_ citations: [FileCitation]) -> [CitedFile] {
    var order: [String] = []
    var known: [String: CitedFile] = [:]
    for (index, citation) in citations.enumerated() {
      let key = [citation.repository, citation.path, citation.sha, citation.draftRevision]
        .map { $0 ?? "\u{0}" }.joined(separator: "\n")
      if known[key] == nil {
        order.append(key)
        known[key] = CitedFile(
          index: index,
          label: [
            citation.repository, citation.draftRevision == nil ? nil : "Draft", citation.path,
          ].compactMap { $0 }.joined(separator: " · "),
          path: citation.folder.map { $0 + "/" + citation.path }
            ?? citation.repository.map { $0 + "//" + citation.path } ?? citation.path,
          passages: [])
      }
      known[key]?.passages.append(
        .init(start: citation.startLine, end: citation.endLine, index: index))
    }
    return order.compactMap { known[$0] }.map { file in
      var file = file
      file.passages = merged(file.passages)
      return file
    }
  }

  private static func merged(_ passages: [CitedFile.Lines]) -> [CitedFile.Lines] {
    var merged: [CitedFile.Lines] = []
    for next in passages.sorted(by: { $0.start < $1.start }) {
      if let last = merged.last, next.start <= last.end + 1 {
        merged[merged.count - 1].end = max(last.end, next.end)
      } else {
        merged.append(next)
      }
    }
    return merged
  }

  /// An answer without the citations older replies repeated after each claim and at the end.
  static func prose(_ answer: String, _ files: [CitedFile]) -> String {
    func verified(_ reference: String) -> Bool {
      guard
        let match = reference.wholeMatch(of: /`(.+):(\d+)(?:-(\d+))?`/),
        let start = Int(match.1.isEmpty ? "" : match.2)
      else { return false }
      let end = match.3.flatMap { Int($0) } ?? start
      return files.contains { file in
        file.path == match.1
          && file.passages.contains { $0.start <= start && start <= end && end <= $0.end }
      }
    }
    var text = answer
    let footer = "\n\nFiles inspected\n"
    if let range = text.range(of: footer, options: .backwards),
      text[range.upperBound...].components(separatedBy: "\n").allSatisfy({
        $0.hasPrefix("- ") && verified(String($0.dropFirst(2)))
      })
    {
      text = String(text[..<range.lowerBound])
    }
    guard text.contains(" (`") else { return text }
    var fence: String?
    return text.components(separatedBy: "\n").map { line in
      if let match = line.prefixMatch(of: /\ {0,3}(`{3,}|~{3,})/) {
        let marker = String(match.1)
        if let open = fence {
          if marker.hasPrefix(open) { fence = nil }
        } else {
          fence = marker
        }
        return line
      }
      if fence != nil { return line }
      return line.replacing(/\ \((`[^`]+`(?:,\ *`[^`]+`)*)\)/) { match in
        let all = match.1.split(separator: /,\ */).allSatisfy { verified(String($0)) }
        return all ? "" : String(match.0)
      }
    }.joined(separator: "\n")
  }
}

/// Finds the names of cited files in a text, with or without lines.
struct SourceLinks {
  private let paths: [String: CitedFile]
  private let pattern: NSRegularExpression

  /// Files of the chat's own repositories can go by their short name, where only one has it.
  init?(_ files: [CitedFile]) {
    guard !files.isEmpty else { return nil }
    var paths: [String: CitedFile?] = [:]
    for file in files { paths[file.path] = .some(paths[file.path] == nil ? file : nil) }
    for file in files where !file.path.contains("//") {
      guard let name = file.path.split(separator: "/").last.map(String.init), name != file.path,
        !files.contains(where: { $0.path == name })
      else { continue }
      paths[name] = .some(paths[name] == nil ? file : nil)
    }
    self.paths = paths.compactMapValues { $0 }
    let names = paths.keys.sorted { ($0.count, $0) > ($1.count, $1) }
      .map(NSRegularExpression.escapedPattern).joined(separator: "|")
    let source =
      #"(?<![\p{L}\p{N}_./@-])(?:\./)?("# + names
      + #")(?:[:#]L?(\d+)(?:[-–]L?(\d+))?)?(?![\p{L}\p{N}_/@-]|\.\w|[:#]L?\d)"#
    guard let pattern = try? NSRegularExpression(pattern: source) else { return nil }
    self.pattern = pattern
  }

  /// Where in a text files are named, and the citation each name opens.
  func matches(in text: String) -> [(range: Range<String.Index>, url: URL)] {
    pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
      func part(_ index: Int) -> String? {
        Range(match.range(at: index), in: text).map { String(text[$0]) }
      }
      guard let name = part(1), let file = paths[name], let range = Range(match.range, in: text)
      else { return nil }
      var index = file.passages.first?.index ?? file.index
      if let start = part(2).flatMap(Int.init) {
        let end = part(3).flatMap(Int.init) ?? start
        guard
          let passage = file.passages.first(where: {
            $0.start <= start && start <= end && end <= $0.end
          })
        else { return nil }
        index = passage.index
      }
      return URL(string: Citations.scheme + ":\(index)").map { (range, $0) }
    }
  }

  /// The citation a link to a file opens, where the whole of it names one.
  func target(of link: String) -> URL? {
    matches(in: link).first { $0.range == link.startIndex..<link.endIndex }?.url
  }
}
