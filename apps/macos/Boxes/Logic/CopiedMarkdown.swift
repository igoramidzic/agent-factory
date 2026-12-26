import AppKit

/// A message for the clipboard: with its formatting, and as clean text where only text can go.
/// Follows the web app's `lib/copy-message.tsx`.
enum CopiedMarkdown {
  static func copy(_ markdown: String) {
    let blocks = MarkdownParser.blocks(markdown)
    let board = NSPasteboard.general
    board.clearContents()
    board.setString(html(blocks), forType: .html)
    board.setString(plain(blocks), forType: .string)
  }

  // MARK: HTML

  private static func escaped(_ text: String) -> String {
    text.replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
      .replacingOccurrences(of: "\"", with: "&quot;")
  }

  private static func parsed(_ source: String) -> AttributedString {
    (try? AttributedString(
      markdown: source,
      options: .init(
        allowsExtendedAttributes: false, interpretedSyntax: .inlineOnlyPreservingWhitespace,
        failurePolicy: .returnPartiallyParsedIfPossible))) ?? AttributedString(source)
  }

  private static func inline(_ source: String) -> String {
    let text = parsed(source)
    return text.runs.map { run in
      var html = escaped(String(text[run.range].characters))
        .replacingOccurrences(of: "\n", with: "<br>")
      if let intent = run.inlinePresentationIntent {
        if intent.contains(.code) { html = "<code>\(html)</code>" }
        if intent.contains(.emphasized) { html = "<em>\(html)</em>" }
        if intent.contains(.stronglyEmphasized) { html = "<strong>\(html)</strong>" }
        if intent.contains(.strikethrough) { html = "<del>\(html)</del>" }
      }
      // Pictures are links here, as they are in the chat.
      if let url = run.link ?? run.imageURL {
        html = "<a href=\"\(escaped(url.absoluteString))\">\(html)</a>"
      }
      return html
    }.joined()
  }

  static func html(_ blocks: [MarkdownBlock]) -> String {
    blocks.map { block in
      switch block {
      case .paragraph(let text): return "<p>\(inline(text))</p>"
      case .heading(let level, let text): return "<h\(level)>\(inline(text))</h\(level)>"
      case .code(_, let text): return "<pre><code>\(escaped(text))</code></pre>"
      case .list(let ordered, let start, let items):
        let rows = items.map { item in
          // One line is the item itself, not a paragraph of its own.
          if case .paragraph(let text)? = item.first {
            return "<li>\(inline(text))\(html(Array(item.dropFirst())))</li>"
          }
          return "<li>\(html(item))</li>"
        }.joined()
        return ordered ? "<ol start=\"\(start)\">\(rows)</ol>" : "<ul>\(rows)</ul>"
      case .quote(let blocks): return "<blockquote>\(html(blocks))</blockquote>"
      case .table(let header, let rows):
        let head = header.map { "<th>\(inline($0))</th>" }.joined()
        let body = rows.map { "<tr>\($0.map { "<td>\(inline($0))</td>" }.joined())</tr>" }.joined()
        return "<table><thead><tr>\(head)</tr></thead><tbody>\(body)</tbody></table>"
      case .rule: return "<hr>"
      }
    }.joined()
  }

  // MARK: Plain text

  /// What the message reads as: no Markdown, lists still listed.
  static func plain(_ blocks: [MarkdownBlock], gap: String = "\n\n") -> String {
    blocks.map { block in
      switch block {
      case .paragraph(let text), .heading(_, let text): return String(parsed(text).characters)
      case .code(_, let text): return text
      case .list(let ordered, let start, let items):
        return items.enumerated().map { index, item in
          let marker = ordered ? "\(start + index). " : "• "
          let indent = "\n" + String(repeating: " ", count: marker.count)
          return marker + plain(item, gap: "\n").replacingOccurrences(of: "\n", with: indent)
        }.joined(separator: "\n")
      case .quote(let blocks): return plain(blocks)
      case .table(let header, let rows):
        return ([header] + rows)
          .map { $0.map { String(parsed($0).characters) }.joined(separator: "\t") }
          .joined(separator: "\n")
      case .rule: return ""
      }
    }.filter { !$0.isEmpty }.joined(separator: gap)
  }
}
