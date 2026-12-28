import Foundation

/// A Markdown document as a tree, to be written out in another form: a Word file, a PDF, or what
/// a copy puts on the clipboard. Comments are not part of it, and raw HTML stays text.
struct DocumentTree {
  indirect enum Block: Equatable {
    case heading(Int, [Inline])
    case paragraph([Inline])
    case quote([Block])
    case code(String)
    /// `start` is nil for a list without numbers.
    case list(start: Int?, items: [[Block]])
    case table(columns: [Alignment], rows: [[[Inline]]])
    case rule
  }

  enum Alignment: String { case left, center, right }

  struct Inline: Equatable {
    enum Kind: Equatable {
      case text
      /// A line break in the source of a paragraph, which most readers show as a space.
      case softBreak
      case lineBreak
      /// Leads to a note at the end.
      case note(Int)
    }

    var kind = Kind.text
    var text = ""
    var bold = false
    var italic = false
    var strike = false
    var code = false
    var link: String?
  }

  struct Note: Equatable {
    var number: Int
    var blocks: [Block]
  }

  private(set) var blocks: [Block] = []
  /// In the order they are first referred to.
  private(set) var notes: [Note] = []

  init(_ markdown: String) {
    var source = NoteSource(FileReading.lines(markdown))
    blocks = Self.parse(source.body, &source)
    // A note can refer to another one, which the list then goes on to.
    var next = 0
    while next < source.order.count {
      let text = source.texts[source.order[next]] ?? ""
      notes.append(Note(number: next + 1, blocks: Self.parse(text, &source)))
      next += 1
    }
  }

  /// Only a link to another site leads anywhere from a file.
  static func leadsOutside(_ url: String) -> Bool {
    url.range(of: "^(https?|mailto):", options: [.regularExpression, .caseInsensitive]) != nil
  }

  // MARK: Parsing

  /// The notes of a document. Foundation's parser does not know them, so they are taken out
  /// first.
  private struct NoteSource {
    var body = ""
    var texts: [String: String] = [:]
    var order: [String] = []

    init(_ markdown: String) {
      var kept: [String] = []
      var note: String?
      var fence: Character?
      for line in markdown.components(separatedBy: "\n") {
        let bare = line.drop { $0 == " " }
        if let mark = bare.first, mark == "`" || mark == "~",
          bare.prefix(3).allSatisfy({ $0 == mark }),
          bare.count >= 3
        {
          if fence == nil { fence = mark } else if fence == mark { fence = nil }
        }
        if fence == nil, let (id, text) = Self.definition(line) {
          note = id
          if texts[id] == nil { texts[id] = text } else { note = "" }
        } else if let id = note, line.hasPrefix("    ") || line.hasPrefix("\t") || (line.isEmpty) {
          texts[id]? += "\n" + line.trimmingPrefix(while: { $0 == " " || $0 == "\t" })
        } else {
          note = nil
          if fence == nil { Self.add(line, to: &kept) } else { kept.append(line) }
        }
      }
      body = kept.joined(separator: "\n")
    }

    /// Foundation drops a line break inside a link's text, which would glue two words. So the
    /// line that ends such a text goes behind the one that starts it.
    private static func add(_ line: String, to kept: inout [String]) {
      let margin = { (character: Character) in " \t>".contains(character) }
      guard line.prefixMatch(of: /[^\[\]`]+\][(\[]/) != nil,
        let start = kept.lastIndex(where: { line in
          line.allSatisfy(margin) || line.contains { "[]`".contains($0) }
        }), kept[start].contains(/\[[^\[\]`]*$/)
      else { return kept.append(line) }
      let rest = (kept[(start + 1)...] + [line]).map { String($0.drop(while: margin)) }
      kept[start...] = [([kept[start]] + rest).joined(separator: " ")]
    }

    private static func definition(_ line: String) -> (String, String)? {
      guard let match = line.firstMatch(of: /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/) else {
        return nil
      }
      return (String(match.1).lowercased(), String(match.2))
    }

    mutating func number(_ id: String) -> Int? {
      let id = id.lowercased()
      guard texts[id] != nil else { return nil }
      if let known = order.firstIndex(of: id) { return known + 1 }
      order.append(id)
      return order.count
    }
  }

  /// One element, as Foundation numbers them.
  private final class Node {
    let kind: PresentationIntent.Kind?
    let identity: Int
    var children: [Node] = []
    var inlines: [Inline] = []

    init(_ kind: PresentationIntent.Kind?, _ identity: Int) {
      self.kind = kind
      self.identity = identity
    }
  }

  private static func parse(_ markdown: String, _ notes: inout NoteSource) -> [Block] {
    guard
      let text = try? AttributedString(
        markdown: markdown,
        options: .init(
          allowsExtendedAttributes: false, interpretedSyntax: .full,
          failurePolicy: .returnPartiallyParsedIfPossible))
    else { return [.paragraph([Inline(text: markdown)])] }
    let root = Node(nil, 0)
    for run in text.runs {
      let said = String(text[run.range].characters)
      let intent = run.inlinePresentationIntent ?? []
      if intent.contains(.blockHTML) {
        // Pieces that follow each other come as one, so a comment can have more behind it.
        let html = said.replacing(/<!--[\s\S]*?(?:-->|$)/, with: "")
          .trimmingCharacters(in: .whitespacesAndNewlines)
        if html.isEmpty { continue }
        let node = Node(nil, -1)
        node.inlines = [Inline(text: html)]
        root.children.append(node)
        continue
      }
      var node = root
      // Innermost first.
      for part in (run.presentationIntent?.components ?? []).reversed() {
        if let last = node.children.last, last.identity == part.identity, last.kind != nil {
          node = last
        } else {
          let next = Node(part.kind, part.identity)
          node.children.append(next)
          node = next
        }
      }
      if intent.contains(.inlineHTML), isComment(said) { continue }
      var inline = Inline(text: said)
      inline.bold = intent.contains(.stronglyEmphasized)
      inline.italic = intent.contains(.emphasized)
      inline.strike = intent.contains(.strikethrough)
      inline.code = intent.contains(.code)
      inline.link = run.link?.absoluteString
      if intent.contains(.softBreak) {
        inline.kind = .softBreak
      } else if intent.contains(.lineBreak) {
        inline.kind = .lineBreak
      } else if let picture = run.imageURL?.absoluteString {
        // As in the chat, pictures are links: nothing is loaded on the reader's behalf.
        inline.link = picture
        if said.isEmpty || said == "\u{FFFC}" { inline.text = picture }
      }
      if inline.kind == .text, !inline.code, said.contains("[^") {
        node.inlines += referring(inline, &notes)
      } else {
        node.inlines.append(inline)
      }
    }
    return root.children.compactMap(block)
  }

  private static func isComment(_ html: String) -> Bool {
    html.drop(while: \.isWhitespace).hasPrefix("<!--")
  }

  /// Text with its references to notes told apart.
  private static func referring(_ inline: Inline, _ notes: inout NoteSource) -> [Inline] {
    var parts: [Inline] = []
    var rest = inline.text[...]
    var before = ""
    func said(_ text: String) -> Inline {
      var part = inline
      part.text = text
      return part
    }
    while let match = rest.firstMatch(of: /\[\^([^\]\s]+)\]/) {
      before += rest[..<match.range.lowerBound]
      rest = rest[match.range.upperBound...]
      if let number = notes.number(String(match.1)) {
        if !before.isEmpty { parts.append(said(before)) }
        before = ""
        var reference = said(String(number))
        reference.kind = .note(number)
        parts.append(reference)
      } else {
        before += match.0
      }
    }
    before += rest
    if !before.isEmpty { parts.append(said(before)) }
    return parts
  }

  private static func block(_ node: Node) -> Block? {
    // Raw HTML is the one block Foundation gives no kind.
    guard let kind = node.kind else { return .paragraph(node.inlines) }
    switch kind {
    case .paragraph: return .paragraph(node.inlines)
    case .header(let level): return .heading(level, node.inlines)
    case .blockQuote: return .quote(node.children.compactMap(block))
    case .codeBlock:
      let text = node.inlines.map(\.text).joined()
      return .code(text.hasSuffix("\n") ? String(text.dropLast()) : text)
    case .thematicBreak: return .rule
    case .unorderedList: return .list(start: nil, items: node.children.map(item))
    case .orderedList:
      var start = 1
      if let first = node.children.first?.kind, case .listItem(let ordinal) = first {
        start = ordinal
      }
      return .list(start: start, items: node.children.map(item))
    case .table(let columns):
      return .table(
        columns: columns.map {
          switch $0.alignment {
          case .center: .center
          case .right: .right
          default: .left
          }
        },
        rows: node.children.map { row in
          // Empty cells are left out, so each says which column it is in.
          var cells = Array(repeating: [Inline](), count: columns.count)
          for cell in row.children {
            if case .tableCell(let column) = cell.kind, cells.indices.contains(column) {
              cells[column] = cell.inlines
            }
          }
          return cells
        })
    default: return node.inlines.isEmpty ? nil : .paragraph(node.inlines)
    }
  }

  private static func item(_ node: Node) -> [Block] {
    // A line of its own inside a tight item has no paragraph around it.
    node.inlines.isEmpty ? node.children.compactMap(block) : [.paragraph(node.inlines)]
  }

  /// Whether a list item is a task, whether that is done, and the item without its box.
  static func task(_ item: [Block]) -> (done: Bool, item: [Block])? {
    guard case .paragraph(var inlines)? = item.first, var first = inlines.first,
      first.kind == .text, !first.code,
      let match = first.text.firstMatch(of: /^\[([ xX])\]\s+/)
    else { return nil }
    first.text = String(first.text[match.range.upperBound...])
    inlines[0] = first
    return (match.1 != " ", [.paragraph(inlines)] + item.dropFirst())
  }
}

// MARK: - Copying

extension DocumentTree {
  /// Plain elements, so a copy takes on the style of wherever it is pasted. The chat shows a
  /// line break inside a paragraph as one, and so does the copy. Follows the web app's
  /// `copy-message.tsx`.
  var html: String {
    var out = Self.html(blocks)
    if !notes.isEmpty {
      out += "<hr><ol>" + notes.map { "<li>\(Self.html($0.blocks))</li>" }.joined() + "</ol>"
    }
    return out
  }

  private static func escaped(_ text: String) -> String {
    text.replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
      .replacingOccurrences(of: "\"", with: "&quot;")
  }

  private static func html(_ blocks: [Block]) -> String {
    blocks.map { block in
      switch block {
      case .heading(let level, let inlines): "<h\(level)>\(html(inlines))</h\(level)>"
      case .paragraph(let inlines): "<p>\(html(inlines))</p>"
      case .quote(let blocks): "<blockquote>\(html(blocks))</blockquote>"
      case .code(let text): "<pre><code>\(escaped(text))\n</code></pre>"
      case .rule: "<hr>"
      case .list(let start, let items): html(start, items)
      case .table(let columns, let rows): html(columns, rows)
      }
    }.joined(separator: "\n")
  }

  private static func html(_ start: Int?, _ items: [[Block]]) -> String {
    let rows = items.map { item in
      let task = task(item)
      let blocks = task?.item ?? item
      // An item of one line is only that line.
      var text = html(blocks)
      if case .paragraph(let inlines)? = blocks.first {
        text = html(inlines) + html(Array(blocks.dropFirst()))
      }
      return "<li>" + (task.map { $0.done ? "☒ " : "☐ " } ?? "") + text + "</li>"
    }.joined()
    guard let start else { return "<ul>\(rows)</ul>" }
    return "<ol\(start == 1 ? "" : " start=\"\(start)\"")>\(rows)</ol>"
  }

  private static func html(_ columns: [Alignment], _ rows: [[[Inline]]]) -> String {
    let lines = rows.enumerated().map { index, row in
      let tag = index == 0 ? "th" : "td"
      let cells = row.enumerated().map { column, cell in
        let align =
          columns[column] == .left ? "" : " style=\"text-align:\(columns[column].rawValue)\""
        return "<\(tag)\(align)>\(html(cell))</\(tag)>"
      }
      return "<tr>\(cells.joined())</tr>"
    }
    return "<table>\(lines.joined())</table>"
  }

  private static func html(_ inlines: [Inline]) -> String {
    inlines.map { inline in
      switch inline.kind {
      case .softBreak, .lineBreak: return "<br>"
      case .note(let number): return "<sup>\(number)</sup>"
      case .text: break
      }
      // Only raw HTML has lines of its own.
      var text = escaped(inline.text).replacingOccurrences(of: "\n", with: "<br>")
      if inline.code { text = "<code>\(text)</code>" }
      if inline.strike { text = "<del>\(text)</del>" }
      if inline.italic { text = "<em>\(text)</em>" }
      if inline.bold { text = "<strong>\(text)</strong>" }
      if let link = inline.link, leadsOutside(link) {
        text = "<a href=\"\(escaped(link))\">\(text)</a>"
      }
      return text
    }.joined()
  }

  /// What it reads as where only text can go: no Markdown, lists still listed.
  var plainText: String {
    var out = Self.plain(blocks, gap: "\n\n")
    if !notes.isEmpty {
      out +=
        "\n\n"
        + notes.map { "\($0.number). " + Self.plain($0.blocks, gap: "\n") }.joined(separator: "\n")
    }
    return out
  }

  static func plain(_ inlines: [Inline]) -> String {
    inlines.map {
      switch $0.kind {
      case .softBreak, .lineBreak: "\n"
      case .note, .text: $0.text
      }
    }.joined()
  }

  private static func plain(_ blocks: [Block], gap: String) -> String {
    blocks.compactMap { block -> String? in
      switch block {
      case .heading(_, let inlines), .paragraph(let inlines):
        plain(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
      case .quote(let blocks): plain(blocks, gap: "\n\n")
      case .code(let text): text
      case .rule: nil
      case .list(let start, let items):
        items.enumerated().map { index, item in
          let marker = start.map { "\($0 + index). " } ?? "• "
          return marker
            + plain(item, gap: "\n").replacingOccurrences(
              of: "\n", with: "\n" + String(repeating: " ", count: marker.count))
        }.joined(separator: "\n")
      case .table(_, let rows):
        rows.map { row in
          row.map { plain($0).trimmingCharacters(in: .whitespaces) }.joined(separator: "\t")
        }.joined(separator: "\n")
      }
    }.filter { !$0.isEmpty }.joined(separator: gap)
  }
}
