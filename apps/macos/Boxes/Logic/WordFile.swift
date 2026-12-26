import Foundation

/// A Word file with a document's headings, lists, tables and links. Follows the web app's
/// `lib/document-export.tsx`.
enum WordFile {
  private static let namespaces =
    #"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#
  private static let head = #"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#
  private static let relations =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  /// The text column of the page, in twentieths of a point: Letter with one-inch margins.
  private static let width = 9360
  private static let bullets = 1

  static func data(title: String, markdown: String) -> Data {
    var body = Body()
    let text = body.render(DocumentTree(markdown))
    func part(_ name: String, _ type: String) -> String {
      #"<Override PartName="\#(name)" ContentType="application/vnd.openxmlformats-\#(type)+xml"/>"#
    }
    let links = body.links.enumerated().map { index, url in
      #"<Relationship Id="link\#(index + 1)" Type="\#(relations)/hyperlink" Target="\#(xml(url))" TargetMode="External"/>"#
    }.joined()
    let files: [(String, String)] = [
      (
        "[Content_Types].xml",
        head
          + #"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>"#
          + part("/word/document.xml", "officedocument.wordprocessingml.document.main")
          + part("/word/styles.xml", "officedocument.wordprocessingml.styles")
          + part("/word/numbering.xml", "officedocument.wordprocessingml.numbering")
          + part("/docProps/core.xml", "package.core-properties") + "</Types>"
      ),
      (
        "_rels/.rels",
        head
          + #"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="\#(relations)/officeDocument" Target="word/document.xml"/><Relationship Id="properties" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>"#
      ),
      (
        "docProps/core.xml",
        head
          + #"<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>\#(xml(title))</dc:title></cp:coreProperties>"#
      ),
      (
        "word/document.xml",
        head
          + #"<w:document \#(namespaces)><w:body>\#(text)<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>"#
      ),
      ("word/styles.xml", styles),
      ("word/numbering.xml", numbering(body.numbered)),
      (
        "word/_rels/document.xml.rels",
        head
          + #"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="\#(relations)/styles" Target="styles.xml"/><Relationship Id="numbering" Type="\#(relations)/numbering" Target="numbering.xml"/>"#
          + links + "</Relationships>"
      ),
    ]
    return Zip.stored(files.map { ($0.0, Data($0.1.utf8)) })
  }

  /// XML cannot hold most control characters, not even escaped.
  private static func xml(_ text: String) -> String {
    var out = ""
    for scalar in text.unicodeScalars {
      switch scalar {
      case "&": out += "&amp;"
      case "<": out += "&lt;"
      case ">": out += "&gt;"
      case "\"": out += "&quot;"
      case "\t", "\n", "\r": out.unicodeScalars.append(scalar)
      case "\u{FFFE}", "\u{FFFF}": break
      default:
        if scalar.properties.generalCategory != .control { out.unicodeScalars.append(scalar) }
      }
    }
    return out
  }

  // MARK: Body

  private struct Place {
    var style: String?
    var indent = 0
    var list: (id: Int, level: Int)?
  }

  private struct Body {
    var links: [String] = []
    /// Where each numbered list starts. A list has numbering of its own, or it would go on.
    var numbered: [(level: Int, start: Int)] = []

    mutating func render(_ tree: DocumentTree) -> String {
      var out = blocks(tree.blocks, Place())
      if !tree.notes.isEmpty {
        out += rule()
        for note in tree.notes {
          out += paragraph(run("\(note.number). "), Place()) + blocks(note.blocks, Place())
        }
      }
      return out
    }

    private func paragraph(_ runs: String, _ place: Place, _ extra: String = "") -> String {
      var properties = place.style.map { #"<w:pStyle w:val="\#($0)"/>"# } ?? ""
      if let list = place.list {
        properties +=
          #"<w:numPr><w:ilvl w:val="\#(list.level)"/><w:numId w:val="\#(list.id)"/></w:numPr>"#
      }
      properties += extra
      if place.indent > 0, place.list == nil {
        properties += #"<w:ind w:left="\#(place.indent)"/>"#
      }
      return "<w:p>" + (properties.isEmpty ? "" : "<w:pPr>\(properties)</w:pPr>") + runs + "</w:p>"
    }

    private func rule() -> String {
      paragraph(
        "", Place(),
        #"<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>"#)
    }

    private func run(_ text: String, _ properties: String = "") -> String {
      let lines = text.components(separatedBy: "\n").map {
        #"<w:t xml:space="preserve">\#(xml($0))</w:t>"#
      }
      return "<w:r>" + (properties.isEmpty ? "" : "<w:rPr>\(properties)</w:rPr>")
        + lines.joined(separator: "<w:br/>") + "</w:r>"
    }

    private mutating func inline(_ inlines: [DocumentTree.Inline], bold: Bool = false) -> String {
      var out = ""
      for inline in inlines {
        switch inline.kind {
        case .softBreak: out += run(" ")
        case .lineBreak: out += "<w:r><w:br/></w:r>"
        case .note(let number):
          out +=
            #"<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>\#(number)</w:t></w:r>"#
        case .text:
          let outside = inline.link.flatMap { DocumentTree.leadsOutside($0) ? $0 : nil }
          var properties = ""
          if inline.code {
            properties += #"<w:rStyle w:val="Code"/>"#
          } else if outside != nil {
            properties += #"<w:rStyle w:val="Hyperlink"/>"#
          }
          if inline.bold || bold { properties += "<w:b/>" }
          if inline.italic { properties += "<w:i/>" }
          if inline.strike { properties += "<w:strike/>" }
          let said = run(inline.text, properties)
          if let outside {
            links.append(outside)
            out += #"<w:hyperlink r:id="link\#(links.count)">\#(said)</w:hyperlink>"#
          } else {
            out += said
          }
        }
      }
      return out
    }

    private mutating func blocks(_ blocks: [DocumentTree.Block], _ place: Place) -> String {
      var out = ""
      for block in blocks { out += self.block(block, place) }
      return out
    }

    private mutating func block(_ block: DocumentTree.Block, _ place: Place) -> String {
      switch block {
      case .heading(let level, let inlines):
        var place = place
        place.style = "Heading\(level)"
        return paragraph(inline(inlines), place)
      case .paragraph(let inlines): return paragraph(inline(inlines), place)
      case .quote(let blocks):
        return self.blocks(blocks, Place(style: "Quote", indent: place.indent + 360))
      case .code(let text):
        return paragraph(run(text), Place(style: "CodeBlock", indent: place.indent))
      case .rule: return rule()
      case .list(let start, let items):
        return list(start, items, place.list.map { $0.level + 1 } ?? 0)
      case .table(let columns, let rows): return table(columns, rows)
      }
    }

    private mutating func list(_ start: Int?, _ items: [[DocumentTree.Block]], _ depth: Int)
      -> String
    {
      // Word numbers nine levels.
      let level = min(depth, 8)
      var id = bullets
      if let start {
        numbered.append((level, start))
        id = bullets + numbered.count
      }
      var out = ""
      for item in items {
        let task = DocumentTree.task(item)
        var rest = (task?.item ?? item)[...]
        let box = task.map { run($0.done ? "☒ " : "☐ ") } ?? ""
        let marker = Place(style: "ListParagraph", list: (id, level))
        if case .paragraph(let inlines)? = rest.first {
          out += paragraph(box + inline(inlines), marker)
          rest = rest.dropFirst()
        } else {
          out += paragraph(box, marker)
        }
        for child in rest {
          if case .list(let start, let items) = child {
            out += list(start, items, depth + 1)
          } else {
            out += block(child, Place(style: "ListParagraph", indent: 720 * (level + 1)))
          }
        }
      }
      return out
    }

    private mutating func table(
      _ columns: [DocumentTree.Alignment], _ rows: [[[DocumentTree.Inline]]]
    )
      -> String
    {
      let count = max(1, columns.count)
      let width = WordFile.width / count
      var lines = ""
      for (index, row) in rows.enumerated() {
        var cells = ""
        for column in 0..<count {
          let align = columns.indices.contains(column) ? columns[column] : .left
          let runs = inline(row.indices.contains(column) ? row[column] : [], bold: index == 0)
          cells += #"<w:tc><w:tcPr><w:tcW w:w="\#(width)" w:type="dxa"/>"#
          if index == 0 { cells += #"<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>"# }
          cells +=
            "</w:tcPr>"
            + paragraph(
              runs, Place(style: "TableText"),
              align == .left ? "" : #"<w:jc w:val="\#(align.rawValue)"/>"#) + "</w:tc>"
        }
        lines +=
          "<w:tr>" + (index == 0 ? "<w:trPr><w:tblHeader/></w:trPr>" : "") + cells + "</w:tr>"
      }
      let grid = String(repeating: #"<w:gridCol w:w="\#(width)"/>"#, count: count)
      // Without a paragraph after it, a table would touch the next one.
      return
        #"<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="\#(width * count)" w:type="dxa"/></w:tblPr>"#
        + "<w:tblGrid>\(grid)</w:tblGrid>\(lines)</w:tbl>"
        + paragraph("", Place(style: "TableText"))
    }
  }

  // MARK: Styles

  private static func heading(_ level: Int, _ size: Int, before: Int) -> String {
    #"<w:style w:type="paragraph" w:styleId="Heading\#(level)"><w:name w:val="heading \#(level)"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="\#(before)" w:after="100"/><w:outlineLvl w:val="\#(level - 1)"/></w:pPr><w:rPr><w:b/><w:sz w:val="\#(size)"/></w:rPr></w:style>"#
  }

  private static func paragraphStyle(
    _ id: String, _ name: String, _ paragraph: String, _ run: String = ""
  ) -> String {
    #"<w:style w:type="paragraph" w:styleId="\#(id)"><w:name w:val="\#(name)"/><w:basedOn w:val="Normal"/><w:pPr>\#(paragraph)</w:pPr>"#
      + (run.isEmpty ? "" : "<w:rPr>\(run)</w:rPr>") + "</w:style>"
  }

  private static let mono = #"<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>"#

  private static let styles: String = {
    var out =
      head
      + #"<w:styles \#(namespaces)><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>"#
    out +=
      #"<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>"#
    for (index, size) in [40, 30, 26, 24, 22, 22].enumerated() {
      out += heading(index + 1, size, before: index == 0 ? 0 : 280)
    }
    out += paragraphStyle("ListParagraph", "List Paragraph", #"<w:spacing w:after="60"/>"#)
    out += paragraphStyle(
      "Quote", "Quote",
      #"<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="BFBFBF"/></w:pBdr>"#,
      #"<w:color w:val="595959"/>"#)
    out += paragraphStyle(
      "CodeBlock", "Code Block",
      #"<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:line="240" w:lineRule="auto"/>"#,
      mono + #"<w:sz w:val="18"/>"#)
    out += paragraphStyle(
      "TableText", "Table Text", #"<w:spacing w:before="40" w:after="40"/>"#)
    out +=
      #"<w:style w:type="character" w:styleId="Code"><w:name w:val="Inline Code"/><w:rPr>\#(mono)<w:sz w:val="20"/></w:rPr></w:style>"#
    out +=
      #"<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>"#
    let borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map {
      #"<w:\#($0) w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>"#
    }.joined()
    out +=
      #"<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>\#(borders)</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>"#
    return out
  }()

  private static func numbering(_ lists: [(level: Int, start: Int)]) -> String {
    func levels(_ format: String, _ text: (Int) -> String) -> String {
      (0..<9).map { level in
        #"<w:lvl w:ilvl="\#(level)"><w:start w:val="1"/><w:numFmt w:val="\#(format)"/><w:lvlText w:val="\#(text(level))"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="\#(720 * (level + 1))" w:hanging="360"/></w:pPr></w:lvl>"#
      }.joined()
    }
    var out = head + "<w:numbering \(namespaces)>"
    out +=
      #"<w:abstractNum w:abstractNumId="0">\#(levels("bullet") { ["•", "◦", "▪"][$0 % 3] })</w:abstractNum>"#
    out +=
      #"<w:abstractNum w:abstractNumId="1">\#(levels("decimal") { "%\($0 + 1)." })</w:abstractNum>"#
    out += #"<w:num w:numId="\#(bullets)"><w:abstractNumId w:val="0"/></w:num>"#
    for (index, list) in lists.enumerated() {
      out +=
        #"<w:num w:numId="\#(bullets + index + 1)"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="\#(list.level)"><w:startOverride w:val="\#(list.start)"/></w:lvlOverride></w:num>"#
    }
    return out + "</w:numbering>"
  }
}

/// The simplest ZIP archive there is: every file as it is, without compression.
enum Zip {
  static func stored(_ files: [(name: String, data: Data)]) -> Data {
    var out = Data()
    var index = Data()
    for (name, data) in files {
      let path = Data(name.utf8)
      let offset = UInt32(out.count)
      var entry = Data()
      // Version 2.0, names in UTF-8, stored, at midnight on 1 January 1980.
      entry.add(UInt16(20))
      entry.add(UInt16(0x0800))
      entry.add(UInt16(0))
      entry.add(UInt16(0))
      entry.add(UInt16(0x21))
      entry.add(crc(data))
      entry.add(UInt32(data.count))
      entry.add(UInt32(data.count))
      entry.add(UInt16(path.count))
      entry.add(UInt16(0))
      out.add(UInt32(0x0403_4b50))
      out += entry + path + data
      index.add(UInt32(0x0201_4b50))
      index.add(UInt16(20))
      index += entry
      index.add(UInt16(0))
      index.add(UInt16(0))
      index.add(UInt16(0))
      index.add(UInt32(0))
      index.add(offset)
      index += path
    }
    let start = UInt32(out.count)
    out += index
    out.add(UInt32(0x0605_4b50))
    out.add(UInt16(0))
    out.add(UInt16(0))
    out.add(UInt16(files.count))
    out.add(UInt16(files.count))
    out.add(UInt32(index.count))
    out.add(start)
    out.add(UInt16(0))
    return out
  }

  private static let table: [UInt32] = (0..<256).map { value in
    (0..<8).reduce(UInt32(value)) { sum, _ in
      sum & 1 == 1 ? 0xEDB8_8320 ^ (sum >> 1) : sum >> 1
    }
  }

  static func crc(_ data: Data) -> UInt32 {
    ~data.reduce(~UInt32(0)) { sum, byte in table[Int((sum ^ UInt32(byte)) & 0xFF)] ^ (sum >> 8) }
  }
}

extension Data {
  /// Little-endian, as ZIP has every number.
  fileprivate mutating func add(_ value: some FixedWidthInteger) {
    Swift.withUnsafeBytes(of: value.littleEndian) { append(contentsOf: $0) }
  }
}
