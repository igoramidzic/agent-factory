import AppKit
import SwiftUI

/// A box for text of any length: Return makes a new line, and it scrolls once it is `maxLines`
/// tall. SwiftUI's own field ends editing on Return and hides what does not fit.
struct LongTextBox: View {
  let label: String
  let placeholder: String
  @Binding var text: String
  /// More is cut off as it is typed.
  var limit: Int?
  var minLines = 3
  var maxLines = 9
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled
  @State private var focused = false
  @State private var height: CGFloat = 0

  private static let font = Typeface.sans(14)
  static let lineSpacing: CGFloat = 3

  private static func height(lines: Int) -> CGFloat {
    let line = NSLayoutManager().defaultLineHeight(for: font) + lineSpacing
    return (line * CGFloat(lines)).rounded(.up) + 16
  }

  var body: some View {
    LongTextView(
      label: label, text: $text, focused: $focused, height: $height, limit: limit,
      font: Self.font, palette: palette, isEnabled: isEnabled
    )
    .frame(
      height: min(max(height, Self.height(lines: minLines)), Self.height(lines: maxLines))
    )
    .overlay(alignment: .topLeading) {
      if text.isEmpty {
        Text(placeholder)
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color.opacity(0.7))
          .padding(.horizontal, 10)
          .padding(.vertical, 8)
          .allowsHitTesting(false)
          .accessibilityHidden(true)
      }
    }
    .background(
      palette.isDark ? palette.input.color.opacity(0.3) : .clear, ignoresSafeAreaEdges: []
    )
    .overlay {
      Rectangle().strokeBorder((focused ? palette.ring : palette.input).color, lineWidth: 1)
        .allowsHitTesting(false)
    }
    .opacity(isEnabled ? 1 : 0.5)
  }
}

private struct LongTextView: NSViewRepresentable {
  let label: String
  @Binding var text: String
  @Binding var focused: Bool
  /// How tall the text is, with the space around it.
  @Binding var height: CGFloat
  let limit: Int?
  let font: NSFont
  let palette: Palette
  let isEnabled: Bool

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = TextView.scrollableTextView(delegate: context.coordinator)
    if let view = scroll.documentView as? TextView {
      view.string = text
      style(view)
    }
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    let restyle = context.coordinator.parent.palette != palette
    context.coordinator.parent = self
    guard let view = scroll.documentView as? TextView else { return }
    if view.string != text, !view.hasMarkedText() {
      view.string = text
      context.coordinator.measure(view)
    }
    if restyle { style(view) }
    view.isEditable = isEnabled
    view.setAccessibilityLabel(label)
  }

  private func style(_ view: TextView) {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineSpacing = LongTextBox.lineSpacing
    view.defaultParagraphStyle = paragraph
    view.font = font
    view.textColor = palette.foreground.nsColor
    view.insertionPointColor = palette.foreground.nsColor
    view.typingAttributes = [
      .font: font, .foregroundColor: palette.foreground.nsColor, .paragraphStyle: paragraph,
    ]
    view.textStorage?.addAttribute(
      .paragraphStyle, value: paragraph,
      range: NSRange(location: 0, length: view.textStorage?.length ?? 0))
  }

  @MainActor
  final class Coordinator: NSObject, NSTextViewDelegate {
    var parent: LongTextView

    init(_ parent: LongTextView) { self.parent = parent }

    func textDidChange(_ notification: Notification) {
      guard let view = notification.object as? TextView else { return }
      if let limit = parent.limit, view.string.count > limit, !view.hasMarkedText() {
        view.string = String(view.string.prefix(limit))
      }
      if parent.text != view.string { parent.text = view.string }
      measure(view)
    }

    /// Tab goes on to the next field, as in any form.
    func textView(_ view: NSTextView, doCommandBy selector: Selector) -> Bool {
      if selector == #selector(NSResponder.insertTab(_:)) {
        view.window?.selectNextKeyView(nil)
      } else if selector == #selector(NSResponder.insertBacktab(_:)) {
        view.window?.selectPreviousKeyView(nil)
      } else {
        return false
      }
      return true
    }

    func measure(_ view: NSTextView) {
      guard let layout = view.layoutManager, let container = view.textContainer else { return }
      layout.ensureLayout(for: container)
      let height = layout.usedRect(for: container).height + view.textContainerInset.height * 2
      guard abs(height - parent.height) > 0.5 else { return }
      // Not while SwiftUI is still updating the view.
      DispatchQueue.main.async { [self] in parent.height = height }
    }

    func focusChanged(_ focused: Bool) {
      DispatchQueue.main.async { [self] in parent.focused = focused }
    }
  }

  /// Its text view is at least as tall as it is, so a click anywhere in the box lands on it.
  final class FillingScrollView: NSScrollView {
    override func tile() {
      super.tile()
      guard let view = documentView as? NSTextView, view.minSize.height != contentSize.height
      else { return }
      view.minSize = NSSize(width: 0, height: contentSize.height)
      view.sizeToFit()
    }
  }

  final class TextView: NSTextView {
    static func scrollableTextView(delegate: Coordinator) -> NSScrollView {
      let scroll = FillingScrollView()
      scroll.drawsBackground = false
      scroll.hasVerticalScroller = true
      scroll.autohidesScrollers = true
      scroll.scrollerStyle = .overlay
      let view = TextView(usingTextLayoutManager: false)
      view.delegate = delegate
      view.drawsBackground = false
      view.isRichText = false
      view.importsGraphics = false
      view.allowsUndo = true
      view.focusRingType = .none
      view.textContainerInset = NSSize(width: 5, height: 8)
      view.isVerticallyResizable = true
      view.isHorizontallyResizable = false
      view.autoresizingMask = .width
      view.maxSize = NSSize(width: CGFloat.infinity, height: CGFloat.infinity)
      view.textContainer?.widthTracksTextView = true
      // Instructions name commands and flags, which have to stay as they are typed.
      view.isAutomaticQuoteSubstitutionEnabled = false
      view.isAutomaticDashSubstitutionEnabled = false
      view.isAutomaticTextReplacementEnabled = false
      view.isAutomaticSpellingCorrectionEnabled = false
      scroll.documentView = view
      return scroll
    }

    private var owner: Coordinator? { delegate as? Coordinator }

    override func setFrameSize(_ size: NSSize) {
      let rewraps = size.width != frame.width
      super.setFrameSize(size)
      if rewraps { owner?.measure(self) }
    }

    override func becomeFirstResponder() -> Bool {
      let became = super.becomeFirstResponder()
      if became { owner?.focusChanged(true) }
      return became
    }

    override func resignFirstResponder() -> Bool {
      let resigned = super.resignFirstResponder()
      if resigned { owner?.focusChanged(false) }
      return resigned
    }
  }
}
