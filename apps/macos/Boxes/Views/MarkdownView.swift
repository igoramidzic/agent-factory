import SwiftUI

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

  static func render(_ source: String, size: CGFloat, palette: Palette) -> AttributedString {
    let key = "\(size)|\(palette.muted.r)|\(palette.isDark)|\(source)" as NSString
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
    var links: [Range<AttributedString.Index>] = []
    for run in text.runs {
      if let intent = run.inlinePresentationIntent {
        if intent.contains(.code) {
          code.append(run.range)
        } else if intent.contains(.stronglyEmphasized) {
          strong.append(run.range)
        }
      }
      if run.link != nil { links.append(run.range) }
    }
    for range in strong { text[range].font = .app(size, .semibold) }
    for range in code {
      text[range].font = .mono(size * 0.9)
      text[range].backgroundColor = palette.muted.color
    }
    for range in links { text[range].underlineStyle = .single }
    cache.setObject(Box(text), forKey: key)
    return text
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

  var body: some View {
    let blocks = MarkdownParser.blocks(text)
    VStack(alignment: .leading, spacing: size * 0.55) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
        MarkdownBlockView(block: block, size: size, muted: muted, lineLimit: lineLimit)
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
  @Environment(\.palette) private var palette

  private var color: Color { (muted ? palette.mutedForeground : palette.foreground).color }

  private func inline(_ source: String, weight: Font.Weight = .regular) -> some View {
    Text(InlineMarkdown.render(source, size: size, palette: palette))
      .font(.app(size, weight))
      .lineSpacing(size * 0.3)
      .foregroundStyle(color)
      .tint(color)
      .lineLimit(lineLimit)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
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
                MarkdownBlockView(block: child, size: size, muted: muted, lineLimit: lineLimit)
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
            MarkdownBlockView(block: child, size: size, muted: true, lineLimit: lineLimit)
          }
        }
      }
      .fixedSize(horizontal: false, vertical: true)

    case .table(let header, let rows):
      ScrollView(.horizontal, showsIndicators: false) {
        Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
          GridRow {
            ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
              tableCell(cell, weight: .medium)
            }
          }
          ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
            GridRow {
              ForEach(Array(row.enumerated()), id: \.offset) { _, cell in tableCell(cell) }
            }
          }
        }
        .overlay(alignment: .topLeading) {
          Rectangle().strokeBorder(palette.border.color, lineWidth: 1)
        }
      }

    case .rule:
      Hairline().padding(.vertical, 4)
    }
  }

  private func tableCell(_ source: String, weight: Font.Weight = .regular) -> some View {
    Text(InlineMarkdown.render(source, size: size - 1, palette: palette))
      .font(.app(size - 1, weight))
      .foregroundStyle(color)
      .tint(color)
      .textSelection(.enabled)
      .frame(maxWidth: 360, alignment: .leading)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 8)
      .padding(.vertical, 5)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 0.5) }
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
