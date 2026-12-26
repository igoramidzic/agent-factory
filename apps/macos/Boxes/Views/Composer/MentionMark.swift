import AppKit
import SwiftUI

/// A named file, plugin or skill inside the message box: one mark to the caret, and its whole
/// name in the message. Follows the web app's `mention-chip.tsx`.
final class MentionMark: NSTextAttachment {
  /// What it stands for in the message.
  let raw: String

  init(_ mention: Mention, font: NSFont, palette: Palette) {
    raw = mention.raw
    super.init(data: nil, ofType: nil)
    attachmentCell = MentionCell(
      words: mention.title, look: MentionLook(mention.kind), font: font, palette: palette)
  }

  /// Words that are only shown, such as "Listening…" where dictated text will go.
  init(note: String, font: NSFont, palette: Palette) {
    raw = ""
    super.init(data: nil, ofType: nil)
    attachmentCell = MentionCell(words: note, look: .note, font: font, palette: palette)
  }

  required init?(coder: NSCoder) { nil }
}

enum MentionLook {
  case symbol(String)
  case jira
  /// As it was typed, with its slash in the background.
  case command
  case note

  init(_ kind: Mention.Kind) {
    switch kind {
    case .file: self = .symbol("terminal")
    case .skill: self = .symbol("scroll")
    case .jira: self = .jira
    case .command: self = .command
    }
  }

  /// Jira keeps a blue of its own, lighter on a dark page.
  static func jiraBlue(_ palette: Palette) -> RGB { RGB(hex: palette.isDark ? 0x85b8ff : 0x0c66e4) }
}

private final class MentionCell: NSTextAttachmentCell {
  private let words: String
  private let look: MentionLook
  private let face: NSFont
  private let palette: Palette
  private static let icon: CGFloat = 14
  private static let gap: CGFloat = 4

  init(words: String, look: MentionLook, font: NSFont, palette: Palette) {
    self.words = words
    self.look = look
    face = font
    self.palette = palette
    super.init()
  }

  required init(coder: NSCoder) { fatalError("Never archived.") }

  private var color: NSColor {
    switch look {
    case .symbol, .command: palette.info.nsColor
    case .jira: MentionLook.jiraBlue(palette).nsColor
    case .note: palette.mutedForeground.nsColor
    }
  }

  private var attributes: [NSAttributedString.Key: Any] {
    let line = NSMutableParagraphStyle()
    line.lineBreakMode = .byTruncatingTail
    var attributes: [NSAttributedString.Key: Any] = [
      .foregroundColor: color, .paragraphStyle: line,
      .font: Typeface.sans(face.pointSize, .medium),
    ]
    if case .note = look {
      attributes[.font] = face
      attributes[.obliqueness] = 0.18
    }
    return attributes
  }

  private var lead: CGFloat {
    switch look {
    case .symbol, .jira: Self.icon + Self.gap
    case .command, .note: 0
    }
  }

  /// As tall as the text around it, so that a line with one is no taller than the others.
  override func cellSize() -> NSSize {
    let size = (words as NSString).size(withAttributes: attributes)
    return NSSize(width: ceil(lead + size.width) + 1, height: ceil(face.ascender - face.descender))
  }

  override func cellBaselineOffset() -> NSPoint { NSPoint(x: 0, y: face.descender) }

  override func cellFrame(
    for textContainer: NSTextContainer, proposedLineFragment line: NSRect,
    glyphPosition position: NSPoint, characterIndex: Int
  ) -> NSRect {
    let size = cellSize()
    // A name wider than the box ends in dots instead of running out of it.
    return NSRect(
      x: 0, y: face.descender, width: min(size.width, max(40, line.width - 2)), height: size.height)
  }

  override func wantsToTrackMouse() -> Bool { false }

  override func draw(withFrame frame: NSRect, in view: NSView?) {
    let box = NSRect(
      x: frame.minX, y: frame.midY - Self.icon / 2, width: Self.icon, height: Self.icon)
    switch look {
    case .symbol(let name):
      let configuration = NSImage.SymbolConfiguration(pointSize: 12, weight: .medium)
        .applying(.init(paletteColors: [color]))
      if let image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
        .withSymbolConfiguration(configuration)
      {
        let fit = min(box.width / image.size.width, box.height / image.size.height, 1)
        let size = NSSize(width: image.size.width * fit, height: image.size.height * fit)
        image.draw(
          in: NSRect(
            x: box.midX - size.width / 2, y: box.midY - size.height / 2, width: size.width,
            height: size.height),
          from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
      }
    case .jira:
      guard let context = NSGraphicsContext.current?.cgContext else { break }
      context.saveGState()
      context.translateBy(x: box.minX, y: box.minY)
      context.scaleBy(x: box.width / 32, y: box.height / 32)
      for (tile, color) in JiraLogo.marks {
        context.setFillColor(color.nsColor.cgColor)
        context.addPath(tile.cgPath)
        context.fillPath()
      }
      context.restoreGState()
    case .command, .note: break
    }
    let shown = NSMutableAttributedString(string: words, attributes: attributes)
    if case .command = look {
      shown.addAttribute(
        .foregroundColor, value: color.withAlphaComponent(0.6),
        range: NSRange(location: 0, length: 1))
    }
    shown.draw(
      with: NSRect(
        x: frame.minX + lead, y: frame.minY, width: max(0, frame.width - lead),
        height: frame.height),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
  }

  override func draw(
    withFrame frame: NSRect, in view: NSView?, characterIndex: Int, layoutManager: NSLayoutManager
  ) {
    draw(withFrame: frame, in: view)
  }
}
