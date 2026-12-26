import AppKit

/// A document as a PDF, set as the web app prints one: black on white in 11 points, with two
/// centimetres of margin. See `printablePage` in its `lib/document-export.tsx`.
enum PrintedDocument {
  fileprivate static let size: CGFloat = 11
  private static let margin: CGFloat = 56.7

  /// A4, or US Letter where that is the paper people use.
  private static var paper: CGSize {
    let letter = ["US", "CA", "MX"].contains(Locale.current.region?.identifier ?? "")
    return letter ? CGSize(width: 612, height: 792) : CGSize(width: 595, height: 842)
  }

  static func pdf(title: String, markdown: String) -> Data {
    let paper = paper
    let column = CGSize(width: paper.width - margin * 2, height: paper.height - margin * 2)
    let storage = NSTextStorage(
      attributedString: Typesetter(DocumentTree(markdown), column: column).text)
    let layout = NSLayoutManager()
    storage.addLayoutManager(layout)
    let data = NSMutableData()
    var box = CGRect(origin: .zero, size: paper)
    guard let consumer = CGDataConsumer(data: data),
      let context = CGContext(
        consumer: consumer, mediaBox: &box,
        [kCGPDFContextTitle: title, kCGPDFContextCreator: "Boxes"] as CFDictionary)
    else { return Data() }
    var done = 0
    repeat {
      let container = NSTextContainer(size: column)
      container.lineFragmentPadding = 0
      layout.addTextContainer(container)
      var glyphs = layout.glyphRange(for: container)
      if let end = headingAtEnd(of: glyphs, storage, layout) {
        container.size.height = end
        glyphs = layout.glyphRange(for: container)
      }
      // Something that fits on no page would otherwise be tried for ever.
      if glyphs.length == 0, done > 0 { break }
      context.beginPDFPage(nil)
      context.saveGState()
      // Text is laid out from the top down, and a PDF page counts from the bottom up.
      context.translateBy(x: 0, y: paper.height)
      context.scaleBy(x: 1, y: -1)
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
      let origin = NSPoint(x: margin, y: margin)
      drawFrames(in: glyphs, of: storage, layout, at: origin, width: column.width)
      layout.drawBackground(forGlyphRange: glyphs, at: origin)
      layout.drawGlyphs(forGlyphRange: glyphs, at: origin)
      NSGraphicsContext.restoreGraphicsState()
      context.restoreGState()
      links(in: glyphs, of: storage, layout, container) { url, rect in
        context.setURL(
          url as CFURL,
          for: CGRect(
            x: margin + rect.minX, y: paper.height - margin - rect.maxY, width: rect.width,
            height: rect.height))
      }
      context.endPDFPage()
      done = NSMaxRange(glyphs)
    } while done < layout.numberOfGlyphs
    context.closePDF()
    return data as Data
  }

  /// Where a page ends for a heading that would be its last line to start the next one. Nil
  /// where the page is fine as it is.
  private static func headingAtEnd(
    of glyphs: NSRange, _ storage: NSTextStorage, _ layout: NSLayoutManager
  ) -> CGFloat? {
    guard glyphs.length > 0, NSMaxRange(glyphs) < layout.numberOfGlyphs else { return nil }
    var top: CGFloat?
    var glyph = NSMaxRange(glyphs) - 1
    while glyph > glyphs.location {
      var line = NSRange()
      let rect = layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: &line)
      let style =
        storage.attribute(
          .paragraphStyle, at: layout.characterIndexForGlyph(at: line.location),
          effectiveRange: nil) as? NSParagraphStyle
      guard style?.headerLevel ?? 0 > 0 else { break }
      // The whole page is headings.
      if line.location <= glyphs.location { return nil }
      top = rect.minY
      glyph = line.location - 1
    }
    return top
  }

  /// Draws what is behind the text. The text system would keep a box in one piece, and leave out
  /// what did not fit on its page.
  private static func drawFrames(
    in glyphs: NSRange, of storage: NSTextStorage, _ layout: NSLayoutManager, at origin: NSPoint,
    width: CGFloat
  ) {
    let characters = layout.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
    var order: [Frame] = []
    var spans: [ObjectIdentifier: (top: CGFloat, bottom: CGFloat)] = [:]
    storage.enumerateAttribute(.frames, in: characters) { value, range, _ in
      guard let frames = value as? [Frame] else { return }
      let part = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
      layout.enumerateLineFragments(forGlyphRange: part) { _, used, _, _, _ in
        for frame in frames {
          let id = ObjectIdentifier(frame)
          if let span = spans[id] {
            spans[id] = (min(span.top, used.minY), max(span.bottom, used.maxY))
          } else {
            order.append(frame)
            spans[id] = (used.minY, used.maxY)
          }
        }
      }
    }
    for frame in order {
      guard let span = spans[ObjectIdentifier(frame)] else { continue }
      let height = span.bottom - span.top
      let left = origin.x + frame.left
      let top = origin.y + span.top
      switch frame.kind {
      case .code:
        NSColor(white: 0.953, alpha: 1).setFill()
        NSRect(
          x: left, y: top - Frame.padding, width: width - frame.left,
          height: height + Frame.padding * 2
        ).fill()
      case .quote:
        NSColor(white: 0.73, alpha: 1).setFill()
        NSRect(x: left, y: top, width: 2, height: height).fill()
      case .rule:
        NSColor(white: 0.73, alpha: 1).setFill()
        NSRect(x: left, y: top + height / 2, width: width - frame.left, height: 1).fill()
      }
    }
  }

  private static func links(
    in glyphs: NSRange, of storage: NSTextStorage, _ layout: NSLayoutManager,
    _ container: NSTextContainer, _ found: @escaping (URL, CGRect) -> Void
  ) {
    let characters = layout.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
    storage.enumerateAttribute(.link, in: characters) { value, range, _ in
      guard let url = value as? URL else { return }
      let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
      layout.enumerateEnclosingRects(
        forGlyphRange: glyphs, withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
        in: container
      ) { rect, _ in found(url, rect) }
    }
  }
}

extension NSAttributedString.Key {
  /// What is drawn behind the text, outermost first.
  fileprivate static let frames = NSAttributedString.Key("boxes.frames")
}

/// A shape behind some of the text, on however many pages that is.
private final class Frame {
  enum Kind { case code, quote, rule }

  static let padding: CGFloat = 7

  let kind: Kind
  let left: CGFloat

  init(_ kind: Kind, left: CGFloat) {
    self.kind = kind
    self.left = left
  }
}

/// A document as styled text.
private struct Typesetter {
  let text = NSMutableAttributedString()
  private let column: CGSize
  private static let size = PrintedDocument.size

  init(_ tree: DocumentTree, column: CGSize) {
    self.column = column
    add(tree.blocks, Place())
    if !tree.notes.isEmpty {
      add(.rule, Place())
      for note in tree.notes {
        var blocks = note.blocks
        let number = DocumentTree.Inline(text: "\(note.number). ")
        if case .paragraph(let inlines)? = blocks.first {
          blocks[0] = .paragraph([number] + inlines)
        } else {
          blocks.insert(.paragraph([number]), at: 0)
        }
        add(blocks, Place())
      }
    }
  }

  private struct Place {
    var indent: CGFloat = 0
    var quoted = false
    var after: CGFloat = Typesetter.size * 0.8
    var frames: [Frame] = []
  }

  private func style(_ place: Place, spacing: CGFloat = 1.25) -> NSMutableParagraphStyle {
    let style = NSMutableParagraphStyle()
    style.firstLineHeadIndent = place.indent
    style.headIndent = place.indent
    style.lineHeightMultiple = spacing
    style.paragraphSpacing = place.after
    return style
  }

  private func add(_ blocks: [DocumentTree.Block], _ place: Place) {
    for block in blocks { add(block, place) }
  }

  private func add(_ block: DocumentTree.Block, _ place: Place) {
    switch block {
    case .heading(let level, let inlines):
      let size: CGFloat = level == 1 ? 20 : level == 2 ? 15 : level == 3 ? 13 : Self.size
      let style = style(place, spacing: 1.05)
      style.paragraphSpacingBefore = text.length == 0 ? 0 : size * 0.8
      style.paragraphSpacing = size * 0.4
      style.headerLevel = level
      line(inlines, style, place, size: size, bold: true)
    case .paragraph(let inlines): line(inlines, style(place), place)
    case .quote(let blocks):
      var inner = place
      inner.quoted = true
      inner.indent += 2 + Self.size
      inner.frames.append(Frame(.quote, left: place.indent))
      add(blocks, inner)
    case .code(let code): self.code(code, place)
    case .rule:
      var place = place
      place.frames.append(Frame(.rule, left: place.indent))
      append("\u{200B}\n", place, [.font: font(4), .paragraphStyle: style(place)])
    case .list(let start, let items): list(start, items, place)
    case .table(let columns, let rows):
      if fits(rows, columns.count) {
        table(columns, rows, place)
      } else {
        spelledOut(rows, place)
      }
    }
  }

  private func code(_ code: String, _ place: Place) {
    var inner = place
    inner.indent += 8
    inner.frames.append(Frame(.code, left: place.indent))
    let lines = code.components(separatedBy: "\n")
    for (index, line) in lines.enumerated() {
      let style = style(inner, spacing: 1.2)
      style.tailIndent = -8
      style.paragraphSpacingBefore = index == 0 ? Frame.padding : 0
      style.paragraphSpacing = index == lines.count - 1 ? place.after + Frame.padding : 0
      append(line + "\n", inner, [.font: mono(Self.size), .paragraphStyle: style])
    }
  }

  private func list(_ start: Int?, _ items: [[DocumentTree.Block]], _ place: Place) {
    let step: CGFloat = 22
    for (index, item) in items.enumerated() {
      let task = DocumentTree.task(item)
      var rest = (task?.item ?? item)[...]
      var inner = place
      inner.indent += step
      inner.after = index == items.count - 1 ? place.after : 3
      let marker = task.map { $0.done ? "☒" : "☐" } ?? start.map { "\($0 + index)." } ?? "•"
      var inlines: [DocumentTree.Inline] = []
      if case .paragraph(let first)? = rest.first {
        inlines = first
        rest = rest.dropFirst()
      }
      var lead = inner
      if !rest.isEmpty { lead.after = 3 }
      let style = style(lead)
      style.firstLineHeadIndent = place.indent
      style.tabStops = [
        NSTextTab(textAlignment: .right, location: place.indent + step - 7),
        NSTextTab(textAlignment: .left, location: place.indent + step),
      ]
      line([DocumentTree.Inline(text: "\t\(marker)\t")] + inlines, style, inner)
      add(Array(rest), inner)
    }
  }

  // MARK: Tables

  /// The text system never splits a row over two pages, and leaves out what does not fit.
  private func fits(_ rows: [[[DocumentTree.Inline]]], _ columns: Int) -> Bool {
    let width = column.width / CGFloat(max(1, columns)) - 14
    guard width > 24 else { return false }
    return rows.allSatisfy { row in
      row.allSatisfy { cell in
        let said = NSAttributedString(
          string: DocumentTree.plain(cell),
          attributes: [.font: font(Self.size, bold: true), .paragraphStyle: style(Place(after: 0))])
        let height = said.boundingRect(
          with: CGSize(width: width, height: .greatestFiniteMagnitude),
          options: [.usesLineFragmentOrigin]
        ).height
        return height < column.height * 0.6
      }
    }
  }

  private func table(
    _ columns: [DocumentTree.Alignment], _ rows: [[[DocumentTree.Inline]]], _ place: Place
  ) {
    let table = NSTextTable()
    table.numberOfColumns = max(1, columns.count)
    table.layoutAlgorithm = .automaticLayoutAlgorithm
    table.collapsesBorders = true
    table.hidesEmptyCells = false
    for (index, row) in rows.enumerated() {
      for (column, cell) in row.enumerated() {
        let box = NSTextTableBlock(
          table: table, startingRow: index, rowSpan: 1, startingColumn: column, columnSpan: 1)
        box.setWidth(1, type: .absoluteValueType, for: .border)
        box.setBorderColor(NSColor(white: 0.73, alpha: 1))
        box.setWidth(3, type: .absoluteValueType, for: .padding, edge: .minY)
        box.setWidth(3, type: .absoluteValueType, for: .padding, edge: .maxY)
        box.setWidth(6, type: .absoluteValueType, for: .padding, edge: .minX)
        box.setWidth(6, type: .absoluteValueType, for: .padding, edge: .maxX)
        if column == 0, place.indent > 0 {
          box.setWidth(place.indent, type: .absoluteValueType, for: .margin, edge: .minX)
        }
        if index == 0 { box.backgroundColor = NSColor(white: 0.953, alpha: 1) }
        let style = style(Place(after: 0))
        style.textBlocks = [box]
        style.alignment =
          columns[column] == .center ? .center : columns[column] == .right ? .right : .left
        line(cell, style, place, bold: index == 0)
      }
    }
    // A table has no room of its own under it.
    let under = style(place, spacing: 1)
    under.maximumLineHeight = 1
    under.paragraphSpacing = max(0, place.after - 1)
    append("\u{200B}\n", place, [.font: font(1), .paragraphStyle: under])
  }

  /// A table with a cell too tall for a page, as its rows one after the other.
  private func spelledOut(_ rows: [[[DocumentTree.Inline]]], _ place: Place) {
    let head = rows.first ?? []
    for row in rows.dropFirst() {
      for (column, cell) in row.enumerated() where !cell.isEmpty {
        var name = head.indices.contains(column) ? head[column] : []
        for index in name.indices { name[index].bold = true }
        if !name.isEmpty { name.append(DocumentTree.Inline(text: ": ", bold: true)) }
        var part = place
        part.after = 2
        line(name + cell, style(part), place)
      }
      add(.rule, place)
    }
  }

  // MARK: Lines

  private func line(
    _ inlines: [DocumentTree.Inline], _ style: NSParagraphStyle, _ place: Place,
    size: CGFloat = Typesetter.size, bold: Bool = false
  ) {
    for inline in inlines {
      var attributes: [NSAttributedString.Key: Any] = [.paragraphStyle: style]
      var font = inline.code ? mono(size) : font(size, bold: bold || inline.bold)
      if inline.italic { font = NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask) }
      attributes[.font] = font
      var said = inline.text
      switch inline.kind {
      case .softBreak: said = " "
      case .lineBreak: said = "\u{2028}"
      case .note:
        attributes[.font] = self.font(size * 0.7)
        attributes[.baselineOffset] = size * 0.35
      case .text: break
      }
      if inline.strike { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
      if let link = inline.link, DocumentTree.leadsOutside(link), let url = URL(string: link) {
        attributes[.link] = url
        attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
      }
      append(said, place, attributes)
    }
    append("\n", place, [.paragraphStyle: style, .font: font(size)])
  }

  private func font(_ size: CGFloat, bold: Bool = false) -> NSFont {
    .systemFont(ofSize: size, weight: bold ? .bold : .regular)
  }

  private func mono(_ size: CGFloat) -> NSFont {
    .monospacedSystemFont(ofSize: size * 0.88, weight: .regular)
  }

  private func append(
    _ said: String, _ place: Place, _ attributes: [NSAttributedString.Key: Any]
  ) {
    var attributes = attributes
    attributes[.foregroundColor] = NSColor(white: place.quoted ? 0.27 : 0, alpha: 1)
    if !place.frames.isEmpty { attributes[.frames] = place.frames }
    text.append(NSAttributedString(string: said, attributes: attributes))
  }
}
