import SwiftUI

/// What some words of a text lead to, besides the links it has itself.
struct TextLinks: Equatable, Hashable {
  /// The files an answer cites. Their names open them.
  var sources: [CitedFile] = []
  /// What a sent message names, drawn as chips. Its text holds a mark for each.
  var mentions: [Mention] = []

  static let skillScheme = "boxes-skill"

  // Markdown would read a path such as src/__tests__/a.ts as bold text, so each mention is held
  // by a mark while the rest is formatted. The characters around it are ones nobody can type.
  private static let opening: Character = "\u{E000}"
  private static let closing: Character = "\u{E001}"

  /// A message with a mark in place of each mention.
  static func marked(_ text: String, _ mentions: [Mention]) -> String {
    let source = NSMutableString(string: text)
    for (index, mention) in mentions.enumerated().reversed() {
      source.replaceCharacters(in: mention.range, with: "\(opening)\(index)\(closing)")
    }
    return source as String
  }

  /// The next mark at or after a place in the text, and the mention it stands for.
  fileprivate func mark(in text: AttributedString, from: AttributedString.Index) -> (
    range: Range<AttributedString.Index>, mention: Mention
  )? {
    let characters = text.characters
    guard let start = characters[from...].firstIndex(of: Self.opening),
      let end = characters[start...].firstIndex(of: Self.closing),
      let index = Int(String(characters[characters.index(after: start)..<end])),
      mentions.indices.contains(index)
    else { return nil }
    return (start..<characters.index(after: end), mentions[index])
  }
}

/// Inline Markdown as attributed text, cached by its source and how it is styled.
enum InlineMarkdown {
  private final class Box: NSObject {
    let value: AttributedString
    init(_ value: AttributedString) { self.value = value }
  }

  private static let cache: NSCache<NSString, Box> = {
    let cache = NSCache<NSString, Box>()
    cache.countLimit = 3000
    return cache
  }()

  static func render(
    _ source: String, size: CGFloat, palette: Palette, sources: [CitedFile] = []
  ) -> AttributedString {
    let cited = sources.isEmpty ? "" : String(sources.hashValue)
    let key = "\(size)|\(palette.muted.r)|\(palette.isDark)|\(cited)|\(source)" as NSString
    if let known = cache.object(forKey: key) { return known.value }
    var text =
      (try? AttributedString(
        markdown: source,
        options: AttributedString.MarkdownParsingOptions(
          allowsExtendedAttributes: false,
          interpretedSyntax: .inlineOnlyPreservingWhitespace,
          failurePolicy: .returnPartiallyParsedIfPossible
        ))) ?? AttributedString(source)
    var code: [Range<AttributedString.Index>] = []
    var strong: [Range<AttributedString.Index>] = []
    var links: [(range: Range<AttributedString.Index>, url: URL)] = []
    for run in text.runs {
      if let intent = run.inlinePresentationIntent {
        if intent.contains(.code) {
          code.append(run.range)
        } else if intent.contains(.stronglyEmphasized) {
          strong.append(run.range)
        }
      }
      // Pictures are not loaded: an agent writes what a repository tells it to, and a picture's
      // address could carry what it read to any server. They are links instead.
      if let url = run.link ?? run.imageURL { links.append((run.range, url)) }
    }
    for range in strong { text[range].font = .app(size, .semibold) }
    for range in code {
      text[range].font = .mono(size * 0.9)
      text[range].backgroundColor = palette.muted.color
    }
    for link in links {
      text[link.range].link = link.url
      text[link.range].underlineStyle = .single
    }
    if let names = SourceLinks(sources) { cite(&text, names, links, palette) }
    cache.setObject(Box(text), forKey: key)
    return text
  }

  /// Makes the names of cited files open them.
  private static func cite(
    _ text: inout AttributedString, _ names: SourceLinks,
    _ links: [(range: Range<AttributedString.Index>, url: URL)], _ palette: Palette
  ) {
    let quiet = Text.LineStyle(color: palette.mutedForeground.color.opacity(0.6))
    for link in links {
      guard let url = names.target(of: link.url.absoluteString) else { continue }
      text[link.range].link = url
      text[link.range].underlineStyle = quiet
    }
    let plain = String(text.characters)
    for match in names.matches(in: plain) {
      let start = text.characters.index(
        text.startIndex, offsetBy: plain.distance(from: plain.startIndex, to: match.range.lowerBound))
      let end = text.characters.index(
        start, offsetBy: plain.distance(from: match.range.lowerBound, to: match.range.upperBound))
      if links.contains(where: { $0.range.overlaps(start..<end) }) { continue }
      text[start..<end].link = match.url
      text[start..<end].underlineStyle = quiet
    }
  }

  /// The same as one text, with a chip in place of each mention.
  static func text(_ source: String, size: CGFloat, palette: Palette, links: TextLinks) -> Text {
    let rendered = render(source, size: size, palette: palette, sources: links.sources)
    guard !links.mentions.isEmpty else { return Text(rendered) }
    var text = Text(verbatim: "")
    var at = rendered.startIndex
    while let mark = links.mark(in: rendered, from: at) {
      if mark.range.lowerBound > at { text = text + Text(AttributedString(rendered[at..<mark.range.lowerBound])) }
      // Inside code it stays what was typed.
      let run = rendered[mark.range]
      if run.runs.contains(where: { $0.inlinePresentationIntent?.contains(.code) == true }) {
        var raw = AttributedString(mark.mention.raw)
        raw.font = .mono(size * 0.9)
        raw.backgroundColor = palette.muted.color
        text = text + Text(raw)
      } else {
        text = text + chip(mark.mention, size: size, palette: palette)
      }
      at = mark.range.upperBound
    }
    if at < rendered.endIndex { text = text + Text(AttributedString(rendered[at...])) }
    return text
  }

  /// A text as it was typed, with a chip in place of each mention.
  static func plain(_ source: String, size: CGFloat, palette: Palette, mentions: [Mention]) -> Text {
    let whole = source as NSString
    var text = Text(verbatim: "")
    var at = 0
    for mention in mentions {
      let before = NSRange(location: at, length: mention.range.location - at)
      text = text + Text(verbatim: whole.substring(with: before))
        + chip(mention, size: size, palette: palette)
      at = mention.range.location + mention.range.length
    }
    return text + Text(verbatim: whole.substring(from: at))
  }

  /// A mention as a piece of the text around it: an icon and its name. A skill opens.
  static func chip(_ mention: Mention, size: CGFloat, palette: Palette) -> Text {
    if case .command(let name) = mention.kind {
      let color = palette.info.color
      return Text("/").font(.app(size, .medium)).foregroundStyle(color.opacity(0.6))
        + Text(verbatim: name).font(.app(size, .medium)).foregroundStyle(color)
    }
    let color = mention.kind == .jira ? JiraLogo.color(palette) : palette.info.color
    let icon =
      mention.icon.map { Text(Image(systemName: $0)).font(.system(size: size * 0.8)) }
      ?? Text(Image(nsImage: JiraLogo.image)).baselineOffset(-size * 0.1)
    var name = AttributedString("\u{00A0}" + mention.title)
    name.font = .app(size, .medium)
    name.foregroundColor = color
    if case .skill(let skill) = mention.kind {
      name.link = URL(string: TextLinks.skillScheme + ":" + skill)
    }
    return icon.foregroundStyle(color) + Text(name)
  }
}

/// Agent output as Markdown. Plain text comes out as it was, line breaks included.
struct MarkdownView: View, Equatable {
  let text: String
  var size: CGFloat = 15
  var muted = false
  /// Cut to this many lines, for previews.
  var lineLimit: Int?
  /// As wide as its text instead of the space on offer, for message bubbles.
  var hugging = false
  var links = TextLinks()

  var body: some View {
    let blocks = MarkdownParser.blocks(text)
    VStack(alignment: .leading, spacing: size * 0.55) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
        MarkdownBlockView(
          block: block, size: size, muted: muted, lineLimit: lineLimit, links: links)
      }
    }
    .frame(maxWidth: hugging ? nil : .infinity, alignment: .leading)
  }
}

private struct MarkdownBlockView: View {
  let block: MarkdownBlock
  let size: CGFloat
  let muted: Bool
  let lineLimit: Int?
  let links: TextLinks
  @Environment(\.palette) private var palette

  private var color: Color { (muted ? palette.mutedForeground : palette.foreground).color }

  private func inline(_ source: String, weight: Font.Weight = .regular) -> some View {
    InlineMarkdown.text(source, size: size, palette: palette, links: links)
      .font(.app(size, weight))
      .lineSpacing(size * 0.3)
      .foregroundStyle(color)
      .tint(color)
      .lineLimit(lineLimit)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func nested(_ block: MarkdownBlock, muted: Bool) -> some View {
    MarkdownBlockView(block: block, size: size, muted: muted, lineLimit: lineLimit, links: links)
  }

  var body: some View {
    switch block {
    case .paragraph(let text):
      inline(text)

    case .heading(let level, let text):
      inline(text, weight: level <= 3 ? .semibold : .medium)
        .padding(.top, level <= 2 ? 4 : 0)

    case .code(_, let text):
      CodeBlock(text: text)

    case .list(let ordered, let start, let items):
      VStack(alignment: .leading, spacing: 3) {
        ForEach(Array(items.enumerated()), id: \.offset) { index, item in
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(ordered ? "\(start + index)." : "•")
              .font(ordered ? .app(size) : .app(size, .medium))
              .monospacedDigit()
              .foregroundStyle(ordered ? color : palette.mutedForeground.color)
              .frame(minWidth: ordered ? 18 : 10, alignment: .trailing)
            VStack(alignment: .leading, spacing: size * 0.4) {
              ForEach(Array(item.enumerated()), id: \.offset) { _, child in
                nested(child, muted: muted)
              }
            }
          }
        }
      }

    case .quote(let blocks):
      HStack(alignment: .top, spacing: 12) {
        Rectangle().fill(palette.border.color).frame(width: 2)
        VStack(alignment: .leading, spacing: size * 0.5) {
          ForEach(Array(blocks.enumerated()), id: \.offset) { _, child in
            nested(child, muted: true)
          }
        }
      }
      .fixedSize(horizontal: false, vertical: true)

    case .table(let header, let rows):
      TableLayout(columns: header.count) {
        ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
          tableCell(cell, weight: .medium)
        }
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
          ForEach(Array(row.enumerated()), id: \.offset) { _, cell in tableCell(cell) }
        }
      }
      .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }

    case .rule:
      Hairline().padding(.vertical, 4)
    }
  }

  private func tableCell(_ source: String, weight: Font.Weight = .regular) -> some View {
    InlineMarkdown.text(source, size: size - 1, palette: palette, links: links)
      .font(.app(size - 1, weight))
      .lineSpacing(3)
      .foregroundStyle(color)
      .tint(color)
      .textSelection(.enabled)
      .padding(.horizontal, 8)
      .padding(.vertical, 5)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 0.5) }
  }
}

/// Lays cells out row by row. Columns are as wide as their text, and share what there is where
/// that is less: the widest give way first, and their text wraps.
private struct TableLayout: SwiftUI.Layout {
  let columns: Int

  struct Cache {
    var ideal: [CGFloat] = []
    /// Row heights by the width they were measured for.
    var measured: (width: CGFloat, widths: [CGFloat], heights: [CGFloat])?
  }

  func makeCache(subviews: LayoutSubviews) -> Cache {
    guard columns > 0 else { return Cache() }
    var ideal = Array(repeating: CGFloat(0), count: columns)
    for (index, cell) in subviews.enumerated() {
      ideal[index % columns] = max(
        ideal[index % columns], cell.sizeThatFits(.unspecified).width.rounded(.up))
    }
    return Cache(ideal: ideal)
  }

  func updateCache(_ cache: inout Cache, subviews: LayoutSubviews) {
    cache = makeCache(subviews: subviews)
  }

  private func widths(_ ideal: [CGFloat], in room: CGFloat?) -> [CGFloat] {
    guard let room, room.isFinite, ideal.reduce(0, +) > room else { return ideal }
    var left = room
    var result = ideal
    // From the narrowest on, each column takes what it needs, up to an even share of the rest.
    for (place, column) in ideal.indices.sorted(by: { ideal[$0] < ideal[$1] }).enumerated() {
      result[column] = min(ideal[column], (left / CGFloat(ideal.count - place)).rounded(.down))
      left -= result[column]
    }
    return result
  }

  private func measure(_ room: CGFloat?, _ subviews: LayoutSubviews, _ cache: inout Cache) -> (
    widths: [CGFloat], heights: [CGFloat]
  ) {
    let key = room ?? .infinity
    if let known = cache.measured, known.width == key { return (known.widths, known.heights) }
    let widths = widths(cache.ideal, in: room)
    var heights: [CGFloat] = []
    for (index, cell) in subviews.enumerated() {
      let column = index % columns
      if column == 0 { heights.append(0) }
      let height = cell.sizeThatFits(.init(width: widths[column], height: nil)).height
      heights[heights.count - 1] = max(heights[heights.count - 1], height.rounded(.up))
    }
    cache.measured = (key, widths, heights)
    return (widths, heights)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: LayoutSubviews, cache: inout Cache) -> CGSize {
    guard columns > 0 else { return .zero }
    let size = measure(proposal.width, subviews, &cache)
    return CGSize(width: size.widths.reduce(0, +), height: size.heights.reduce(0, +))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: LayoutSubviews, cache: inout Cache
  ) {
    guard columns > 0 else { return }
    let size = measure(proposal.width ?? bounds.width, subviews, &cache)
    var origin = bounds.origin
    for (index, cell) in subviews.enumerated() {
      let column = index % columns
      let row = index / columns
      cell.place(
        at: origin, proposal: .init(width: size.widths[column], height: size.heights[row]))
      origin.x += size.widths[column]
      if column == columns - 1 {
        origin = CGPoint(x: bounds.minX, y: origin.y + size.heights[row])
      }
    }
  }
}

/// A fenced block: mono text on the muted surface, with a copy button on hover.
struct CodeBlock: View {
  let text: String
  var maxHeight: CGFloat?
  @Environment(\.palette) private var palette
  @State private var hovering = false
  @State private var copied = false

  var body: some View {
    ScrollView(maxHeight == nil ? .horizontal : [.horizontal, .vertical], showsIndicators: false) {
      Text(text)
        .font(.mono(12.5))
        .lineSpacing(4)
        .foregroundStyle(palette.foreground.color)
        .textSelection(.enabled)
        .fixedSize(horizontal: true, vertical: true)
        .padding(10)
    }
    .frame(maxWidth: .infinity, maxHeight: maxHeight, alignment: .topLeading)
    .background(palette.muted.color, ignoresSafeAreaEdges: [])
    .overlay(alignment: .topTrailing) {
      if hovering {
        Button {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(text, forType: .string)
          copied = true
          Task {
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            copied = false
          }
        } label: {
          Image(systemName: copied ? "checkmark" : "doc.on.doc")
            .font(.system(size: 11, weight: .medium))
        }
        .buttonStyle(.icon(.secondary, size: 24))
        .help("Copy")
        .padding(4)
        .transition(.opacity)
      }
    }
    .onHover { hovering = $0 }
    .animation(.quick, value: hovering)
  }
}
