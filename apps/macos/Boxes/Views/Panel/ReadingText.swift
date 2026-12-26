import AppKit
import SwiftUI

/// Plain text to read, in one piece to select and search, however long. It ends in empty space,
/// so its last lines can be scrolled up to read. Some of its lines can be marked.
struct ReadingText: NSViewRepresentable {
  struct Content: Equatable {
    var text: String
    var size: CGFloat = 13
    var lineHeight: CGFloat = 22
    var inset = NSSize(width: 16, height: 16)
    /// Marked lines, counted from one, and which of these is meant now.
    var passages: [ClosedRange<Int>] = []
    var current = 0
    var palette: Palette
  }

  let content: Content

  func makeNSView(context: Context) -> ReadingScroll { ReadingScroll() }

  func updateNSView(_ scroll: ReadingScroll, context: Context) { scroll.show(content) }
}

final class ReadingScroll: NSScrollView {
  private let text = MarkedText(usingTextLayoutManager: false)
  private var shown: ReadingText.Content?
  /// What to bring to the middle. The view may still be taking its size, so it is done again
  /// until that settles or the reader scrolls.
  private var reveal: NSRange?

  init() {
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    autohidesScrollers = true
    scrollerStyle = .overlay
    automaticallyAdjustsContentInsets = false
    text.isEditable = false
    text.isSelectable = true
    text.isRichText = false
    text.drawsBackground = false
    text.usesFindBar = true
    text.isVerticallyResizable = true
    text.isHorizontallyResizable = false
    text.autoresizingMask = [.width]
    text.maxSize = NSSize(width: CGFloat.infinity, height: .infinity)
    text.textContainer?.widthTracksTextView = true
    text.textContainer?.lineFragmentPadding = 0
    documentView = text
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("Made in code only") }

  func show(_ content: ReadingText.Content) {
    let before = shown
    guard content != before else { return }
    shown = content
    var plain = content
    plain.current = before?.current ?? 0
    if plain != before {
      text.textContainerInset = content.inset
      text.selectedTextAttributes = [.backgroundColor: content.palette.selection.nsColor]
      text.textStorage?.setAttributedString(Self.styled(content))
      text.passages = Self.places(content)
    }
    text.current = content.current
    if text.passages.indices.contains(content.current) {
      let passage = text.passages[content.current]
      reveal = passage
      needsLayout = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
        if self?.reveal == passage { self?.reveal = nil }
      }
    }
  }

  override func scrollWheel(with event: NSEvent) {
    reveal = nil
    super.scrollWheel(with: event)
  }

  override func layout() {
    super.layout()
    let room = (bounds.height * 0.3).rounded()
    if contentInsets.bottom != room {
      contentInsets.bottom = room
      scrollerInsets.bottom = -room
    }
    // Made without a size, the text view ends up a little above its place.
    if text.frame.origin != .zero { text.setFrameOrigin(.zero) }
    guard let range = reveal, bounds.height > 0, text.frame.width > 0,
      let passage = text.place(of: range)
    else { return }
    let middle = passage.minY - max(0, (bounds.height - passage.height) / 2)
    let end = max(0, text.frame.height + room - bounds.height)
    let place = NSPoint(x: 0, y: min(max(0, middle), end))
    guard contentView.bounds.origin != place else { return }
    contentView.scroll(to: place)
    reflectScrolledClipView(contentView)
  }

  private static func styled(_ content: ReadingText.Content) -> NSAttributedString {
    let style = NSMutableParagraphStyle()
    style.minimumLineHeight = content.lineHeight
    style.maximumLineHeight = content.lineHeight
    // What is marked has a line beside it.
    style.firstLineHeadIndent = content.passages.isEmpty ? 0 : 14
    style.headIndent = style.firstLineHeadIndent
    let font = Typeface.mono(content.size)
    return NSAttributedString(
      string: content.text,
      attributes: [
        .font: font, .foregroundColor: content.palette.foreground.nsColor, .paragraphStyle: style,
        // A line's extra height goes above its text, which this shares out.
        .baselineOffset: ((content.lineHeight - font.ascender + font.descender) / 2).rounded(),
      ])
  }

  /// Where each passage is in the text.
  private static func places(_ content: ReadingText.Content) -> [NSRange] {
    guard !content.passages.isEmpty else { return [] }
    var starts = [0]
    var at = 0
    for unit in content.text.utf16 {
      at += 1
      if unit == 10 { starts.append(at) }
    }
    return content.passages.map { passage in
      let first =
        starts.indices.contains(passage.lowerBound - 1) ? starts[passage.lowerBound - 1] : at
      let end = starts.indices.contains(passage.upperBound) ? starts[passage.upperBound] - 1 : at
      return NSRange(location: first, length: max(0, end - first))
    }
  }
}

/// Draws the passages behind its text, across its whole width.
private final class MarkedText: NSTextView {
  var passages: [NSRange] = [] { didSet { needsDisplay = true } }
  var current = 0 { didSet { if current != oldValue { needsDisplay = true } } }

  func place(of range: NSRange) -> NSRect? {
    guard let layoutManager, let textContainer else { return nil }
    let glyphs = layoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
    let rect = layoutManager.boundingRect(forGlyphRange: glyphs, in: textContainer)
    return NSRect(
      x: 0, y: rect.minY + textContainerOrigin.y, width: bounds.width, height: rect.height)
  }

  override func draw(_ dirtyRect: NSRect) {
    let amber = NSColor(srgbRed: 0.98, green: 0.75, blue: 0.14, alpha: 1)
    let line = NSColor(srgbRed: 0.96, green: 0.62, blue: 0.04, alpha: 1)
    for (index, range) in passages.enumerated() {
      guard let rect = place(of: range), rect.intersects(dirtyRect) else { continue }
      amber.withAlphaComponent(index == current ? 0.3 : 0.15).setFill()
      rect.fill(using: .sourceOver)
      line.setFill()
      NSRect(x: rect.minX, y: rect.minY, width: 2, height: rect.height).fill()
    }
    super.draw(dirtyRect)
  }
}
