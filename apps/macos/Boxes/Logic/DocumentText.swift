import Foundation

/// How the documents an agent writes are read here. Follows the web app's `lib/documents.ts`.
enum DocumentText {
  /// The parts a Markdown document is laid out as.
  enum Part: Equatable {
    case heading(Int, String)
    /// What a section will hold, where it is still to be written.
    case pending(String)
    case text(String)
  }

  /// What a line says a section will hold: `<!-- pending: … -->`.
  static func pendingSection(_ line: String) -> String? {
    guard let match = line.firstMatch(of: /(?i)^[ \t]*<!--\s*pending:\s*(.*?)\s*-->[ \t]*$/),
      !match.1.isEmpty
    else { return nil }
    return String(match.1)
  }

  /// Splits a document at its headings and at the sections still to be written. The other
  /// comments are not part of its text.
  static func parts(_ content: String) -> [Part] {
    var parts: [Part] = []
    var lines: [String] = []
    var fence: String?
    var inComment = false
    func flush() {
      let text = lines.joined(separator: "\n")
      if !text.allSatisfy(\.isWhitespace) { parts.append(.text(text)) }
      lines = []
    }
    for line in content.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
      let bare = String(line.drop { $0 == " " })
      if let open = fence {
        lines.append(line)
        if bare.hasPrefix(open), bare.allSatisfy({ $0 == open.first || $0 == " " }) { fence = nil }
        continue
      }
      if inComment {
        guard let end = line.range(of: "-->") else { continue }
        inComment = false
        let rest = String(line[end.upperBound...])
        if !rest.allSatisfy(\.isWhitespace) { lines.append(rest) }
        continue
      }
      if let mark = bare.first, mark == "`" || mark == "~" {
        let run = String(bare.prefix { $0 == mark })
        if run.count >= 3, mark == "~" || !bare.dropFirst(run.count).contains("`") {
          fence = run
          lines.append(line)
          continue
        }
      }
      if let section = pendingSection(line) {
        flush()
        parts.append(.pending(section))
        continue
      }
      if let heading = line.firstMatch(of: /^(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/) {
        flush()
        let said = withoutComments(String(heading.2)).text
        if !said.isEmpty { parts.append(.heading(heading.1.count, said)) }
        continue
      }
      let kept = withoutComments(line)
      inComment = kept.open
      // A line that only held a comment leaves nothing behind.
      if kept.text != line, kept.text.allSatisfy(\.isWhitespace) { continue }
      lines.append(kept.text)
    }
    flush()
    return parts
  }

  /// A line without its comments, apart from those shown as code. `open` says that one goes on
  /// in the next line.
  private static func withoutComments(_ line: String) -> (text: String, open: Bool) {
    guard line.contains("<!--") else { return (line, false) }
    var out = ""
    var rest = line[...]
    while let start = rest.range(of: "<!--") {
      let before = rest[..<start.lowerBound]
      // An odd number of backticks before it: it is inside code.
      if (out + before).filter({ $0 == "`" }).count % 2 == 1 {
        out += rest[..<start.upperBound]
        rest = rest[start.upperBound...]
        continue
      }
      out += before
      guard let end = rest[start.upperBound...].range(of: "-->") else { return (out, true) }
      rest = rest[end.upperBound...]
    }
    return (out + rest, false)
  }

  /// The rows of a comma-separated table. Quotes may hold commas, line breaks and doubled
  /// quotes.
  static func rows(csv content: String) -> [[String]] {
    var rows: [[String]] = []
    var row: [String] = []
    var cell = String.UnicodeScalarView()
    var quoted = false
    func endCell() {
      row.append(String(cell))
      cell = String.UnicodeScalarView()
    }
    func endRow() {
      endCell()
      if row.count > 1 || row.first?.isEmpty == false { rows.append(row) }
      row = []
    }
    // By scalar, since a line break of two is one character.
    let text = Array(content.unicodeScalars.drop { $0 == "\u{FEFF}" })
    var index = 0
    while index < text.count {
      let c = text[index]
      let next = index + 1 < text.count ? text[index + 1] : nil
      if quoted {
        if c != "\"" {
          cell.append(c)
        } else if next == "\"" {
          cell.append(c)
          index += 1
        } else {
          quoted = false
        }
      } else if c == "\"", cell.isEmpty {
        quoted = true
      } else if c == "," {
        endCell()
      } else if c == "\n" {
        endRow()
      } else if c != "\r" || next != "\n" {
        cell.append(c)
      }
      index += 1
    }
    endRow()
    return rows
  }

  // MARK: Pages

  /// What a page the agent wrote may do: run its own inline scripts and styles, and nothing
  /// else. It may have been told what to do by a repository or web page the agent read, so it
  /// can reach no server that it could send anything to.
  private static let pagePolicy = [
    "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
    "img-src data: blob:", "media-src data: blob:", "font-src data:", "frame-src 'none'",
    "form-action 'none'", "base-uri 'none'", "webrtc 'block'",
  ].joined(separator: "; ")

  /// Links lead nowhere from inside the frame, so only those within the page do anything.
  private static let pageLinks =
    ##"<script>addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(!a)return;e.preventDefault();var h=a.getAttribute("href");if(h[0]!=="#")return;var id=h.slice(1);try{id=decodeURIComponent(id)}catch(_){}var t=id&&document.getElementById(id);if(t)t.scrollIntoView();else if(!id||id==="top")scrollTo(0,0)});document.currentScript.remove()</script>"##

  private static func attribute(_ text: String) -> String {
    text.replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "\"", with: "&quot;")
  }

  /// The page sits in a frame of its own: a policy cannot stop a page from leaving for another
  /// address, but it can stop the frames within it, and those inherit everything else.
  static func pageFrame(_ content: String, title: String) -> String {
    #"<!doctype html><meta http-equiv="Content-Security-Policy" content="\#(pagePolicy)">"#
      + "<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}iframe{display:block;width:100%;height:100%;border:0}</style>"
      + #"<iframe sandbox="allow-scripts" title="\#(attribute(title))" srcdoc="\#(attribute(pageLinks + content))"></iframe>"#
  }

  /// Shown as a picture, a drawing runs no scripts and loads nothing. Drawings are usually made
  /// for a light page, and dark lines would vanish on a dark one.
  static func drawingFrame(_ content: String, title: String) -> String {
    let data = Data(content.utf8).base64EncodedString()
    return
      #"<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">"#
      + "<style>html,body{margin:0;height:100%;background:#fff}body{box-sizing:border-box;padding:24px;display:grid;place-items:center}img{max-width:100%;max-height:100%;min-width:0;min-height:0}</style>"
      + #"<img alt="\#(attribute(title))" src="data:image/svg+xml;base64,\#(data)">"#
  }
}
