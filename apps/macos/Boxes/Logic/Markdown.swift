import Foundation

/// Markdown as the agents write it: paragraphs, headings, lists, quotes, fenced code, tables
/// and rules. Inline styling is left to `AttributedString`; raw HTML stays text.
indirect enum MarkdownBlock: Equatable {
  case paragraph(String)
  case heading(level: Int, text: String)
  case code(language: String?, text: String)
  case list(ordered: Bool, start: Int, items: [[MarkdownBlock]])
  case quote([MarkdownBlock])
  case table(header: [String], rows: [[String]])
  case rule
}

enum MarkdownParser {
  private final class Box: NSObject {
    let blocks: [MarkdownBlock]
    init(_ blocks: [MarkdownBlock]) { self.blocks = blocks }
  }

  private static let cache: NSCache<NSString, Box> = {
    let cache = NSCache<NSString, Box>()
    cache.countLimit = 400
    return cache
  }()

  /// Cached: a finished message is parsed once however often its row is redrawn.
  static func blocks(_ text: String) -> [MarkdownBlock] {
    let key = text as NSString
    if let known = cache.object(forKey: key) { return known.blocks }
    // What is typed into a form on GitHub or GitLab has Windows line endings.
    let blocks = parse(FileReading.lines(text).components(separatedBy: "\n"), depth: 0)
    cache.setObject(Box(blocks), forKey: key)
    return blocks
  }

  private static func indent(of line: String) -> Int {
    var count = 0
    for character in line {
      if character == " " { count += 1 } else if character == "\t" { count += 4 } else { break }
    }
    return count
  }

  /// The line without that many columns of its indent. A tab is as wide as `indent` has it, and
  /// what is left of one stays as spaces.
  private static func outdent(_ line: String, by columns: Int) -> String {
    var rest = line[...]
    var left = columns
    while left > 0, let first = rest.first, first == " " || first == "\t" {
      rest.removeFirst()
      left -= first == "\t" ? 4 : 1
    }
    return String(repeating: " ", count: max(0, -left)) + rest
  }

  private static func isBlank(_ line: String) -> Bool {
    line.allSatisfy { $0 == " " || $0 == "\t" || $0 == "\r" }
  }

  private static func fence(_ line: String) -> (marker: String, info: String)? {
    let trimmed = line.drop { $0 == " " }
    guard line.count - trimmed.count <= 3 else { return nil }
    for marker in ["```", "~~~"] where trimmed.hasPrefix(marker) {
      let run = trimmed.prefix { $0 == marker.first }
      let info = trimmed.dropFirst(run.count).trimmingCharacters(in: .whitespaces)
      if marker == "```" && info.contains("`") { return nil }
      return (String(run), info)
    }
    return nil
  }

  private static func heading(_ line: String) -> (level: Int, text: String)? {
    let trimmed = line.drop { $0 == " " }
    let hashes = trimmed.prefix { $0 == "#" }
    guard (1...6).contains(hashes.count) else { return nil }
    let rest = trimmed.dropFirst(hashes.count)
    guard rest.isEmpty || rest.first == " " else { return nil }
    var text = rest.trimmingCharacters(in: .whitespaces)
    // A closing run of hashes is decoration.
    if let range = text.range(of: #"\s+#+$"#, options: .regularExpression) {
      text.removeSubrange(range)
    }
    return (hashes.count, text)
  }

  private static func isRule(_ line: String) -> Bool {
    let compact = line.filter { $0 != " " && $0 != "\t" }
    guard compact.count >= 3, let first = compact.first, "-*_".contains(first) else { return false }
    return compact.allSatisfy { $0 == first }
  }

  private static func listMarker(_ line: String) -> (indent: Int, width: Int, ordered: Bool, start: Int)? {
    let lead = indent(of: line)
    let rest = line.drop { $0 == " " || $0 == "\t" }
    guard let first = rest.first else { return nil }
    if "-*+".contains(first) {
      let after = rest.dropFirst()
      guard after.first == " " || after.first == "\t" else { return nil }
      return (lead, 2, false, 1)
    }
    let digits = rest.prefix { $0.isASCII && $0.isNumber }
    guard !digits.isEmpty, digits.count <= 9 else { return nil }
    let after = rest.dropFirst(digits.count)
    guard let delimiter = after.first, delimiter == "." || delimiter == ")" else { return nil }
    let tail = after.dropFirst()
    guard tail.first == " " || tail.first == "\t" else { return nil }
    return (lead, digits.count + 2, true, Int(digits) ?? 1)
  }

  private static func tableCells(_ line: String) -> [String] {
    var body = line.trimmingCharacters(in: .whitespaces)
    if body.hasPrefix("|") { body.removeFirst() }
    if body.hasSuffix("|") && !body.hasSuffix("\\|") { body.removeLast() }
    var cells: [String] = []
    var current = ""
    var escaped = false
    for character in body {
      if escaped {
        current.append(character == "|" ? "|" : "\\\(character)")
        escaped = false
      } else if character == "\\" {
        escaped = true
      } else if character == "|" {
        cells.append(current.trimmingCharacters(in: .whitespaces))
        current = ""
      } else {
        current.append(character)
      }
    }
    cells.append(current.trimmingCharacters(in: .whitespaces))
    return cells
  }

  private static func isTableDivider(_ line: String) -> Bool {
    guard line.contains("-") else { return false }
    let cells = tableCells(line)
    return !cells.isEmpty
      && cells.allSatisfy { cell in
        cell.range(of: #"^:?-+:?$"#, options: .regularExpression) != nil
      }
  }

  private static func startsBlock(_ line: String) -> Bool {
    fence(line) != nil || heading(line) != nil || isRule(line) || listMarker(line) != nil
      || line.drop { $0 == " " }.hasPrefix(">")
  }

  private static func parse(_ lines: [String], depth: Int) -> [MarkdownBlock] {
    var blocks: [MarkdownBlock] = []
    var index = 0
    while index < lines.count {
      let line = lines[index]
      if isBlank(line) {
        index += 1
        continue
      }

      if let open = fence(line) {
        var body: [String] = []
        index += 1
        while index < lines.count {
          if let close = fence(lines[index]), close.info.isEmpty,
            close.marker.first == open.marker.first, close.marker.count >= open.marker.count
          {
            index += 1
            break
          }
          body.append(lines[index])
          index += 1
        }
        let language = open.info.split(separator: " ").first.map(String.init)
        blocks.append(.code(language: language, text: body.joined(separator: "\n")))
        continue
      }

      if let found = heading(line) {
        blocks.append(.heading(level: found.level, text: found.text))
        index += 1
        continue
      }

      if isRule(line) && listMarker(line) == nil {
        blocks.append(.rule)
        index += 1
        continue
      }

      if line.drop(while: { $0 == " " }).hasPrefix(">") {
        var quoted: [String] = []
        while index < lines.count, !isBlank(lines[index]) {
          let trimmed = lines[index].drop { $0 == " " }
          if trimmed.hasPrefix(">") {
            let rest = trimmed.dropFirst()
            quoted.append(String(rest.first == " " ? rest.dropFirst() : rest))
          } else if startsBlock(lines[index]) {
            break
          } else {
            quoted.append(lines[index])
          }
          index += 1
        }
        blocks.append(.quote(depth < 6 ? parse(quoted, depth: depth + 1) : [.paragraph(quoted.joined(separator: "\n"))]))
        continue
      }

      if let first = listMarker(line), depth < 8 {
        var items: [[String]] = []
        var current: [String] = []
        let content = first.indent + first.width
        var open = false
        while index < lines.count {
          let next = lines[index]
          if isBlank(next) {
            // A blank line stays in the item only when indented text or another item follows.
            var ahead = index + 1
            while ahead < lines.count, isBlank(lines[ahead]) { ahead += 1 }
            guard ahead < lines.count else { break }
            let following = lines[ahead]
            let marker = listMarker(following)
            let continues =
              indent(of: following) >= content
              || (marker != nil && marker!.indent == first.indent
                && marker!.ordered == first.ordered)
            guard continues else { break }
            current.append("")
            index += 1
            continue
          }
          if let marker = listMarker(next), marker.indent <= first.indent + 1 {
            guard marker.indent >= first.indent - 1, marker.ordered == first.ordered else { break }
            if open { items.append(current) }
            current = [String(outdent(next, by: marker.indent).dropFirst(marker.width))]
            open = true
            index += 1
            continue
          }
          let lead = indent(of: next)
          if lead >= content || listMarker(next) != nil {
            current.append(outdent(next, by: min(lead, content)))
          } else if fence(next) != nil || heading(next) != nil || isRule(next) {
            break
          } else {
            current.append(next.trimmingCharacters(in: .whitespaces))
          }
          index += 1
        }
        if open { items.append(current) }
        blocks.append(
          .list(
            ordered: first.ordered, start: first.start,
            items: items.map { parse($0, depth: depth + 1) }))
        continue
      }

      if line.contains("|"), index + 1 < lines.count, isTableDivider(lines[index + 1]) {
        let header = tableCells(line)
        var rows: [[String]] = []
        index += 2
        while index < lines.count, !isBlank(lines[index]), lines[index].contains("|") {
          var cells = tableCells(lines[index])
          if cells.count < header.count {
            cells += Array(repeating: "", count: header.count - cells.count)
          }
          rows.append(Array(cells.prefix(header.count)))
          index += 1
        }
        blocks.append(.table(header: header, rows: rows))
        continue
      }

      var paragraph = [line]
      index += 1
      while index < lines.count, !isBlank(lines[index]), !startsBlock(lines[index]) {
        if lines[index].contains("|"), index + 1 < lines.count, isTableDivider(lines[index + 1]) {
          break
        }
        paragraph.append(lines[index])
        index += 1
      }
      blocks.append(
        .paragraph(
          paragraph.map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: "\n")))
    }
    return blocks
  }
}
