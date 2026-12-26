import AppKit
import SwiftUI

/// Several lines of writing in a box that grows with them. AppKit's text view, because a Return
/// must break the line here, as in the web app's text areas, and only submit where asked to.
struct WritingBox: View {
  enum Submit {
    case never
    /// Return submits, for one long line that wraps.
    case onReturn
    /// ⌘Return submits, and Return breaks the line.
    case onCommandReturn
  }

  /// What it is for, read out and never drawn.
  let label: String
  @Binding var text: String
  var placeholder = ""
  var limit = 4000
  var minLines = 3
  var maxLines = 14
  var fontSize: CGFloat = 14
  var weight: NSFont.Weight = .regular
  /// Takes the keyboard as soon as it is there, with the caret at the end.
  var autofocus = false
  var readOnly = false
  var invalid = false
  /// Bumped to ask it to take the keyboard.
  var focusToken = 0
  var submits = Submit.never
  var onSubmit: () -> Void = {}
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled
  @State private var height: CGFloat = 0
  @State private var focused = false

  var body: some View {
    let line = ceil(Typeface.sans(fontSize, weight).pointSize * 1.45)
    let inset = WritingView.inset.height * 2
    WritingView(
      box: self, palette: palette, editable: isEnabled && !readOnly, height: $height,
      focused: $focused
    )
    .frame(
      height: min(
        max(height, line * CGFloat(minLines) + inset),
        line * CGFloat(max(minLines, maxLines)) + inset)
    )
    .frame(maxWidth: .infinity)
    .background(
      palette.isDark ? palette.input.color.opacity(0.3) : .clear, ignoresSafeAreaEdges: []
    )
    .overlay {
      Rectangle().strokeBorder(
        (invalid ? palette.negative : focused ? palette.ring : palette.input).color, lineWidth: 1)
    }
    .opacity(isEnabled ? 1 : 0.5)
  }
}

private struct WritingView: NSViewRepresentable {
  static let inset = NSSize(width: 10, height: 8)

  let box: WritingBox
  let palette: Palette
  let editable: Bool
  @Binding var height: CGFloat
  @Binding var focused: Bool

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = PassingScrollView()
    scroll.drawsBackground = false
    scroll.borderType = .noBorder
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.scrollerStyle = .overlay
    let view = TextView(frame: .zero)
    view.coordinator = context.coordinator
    view.delegate = context.coordinator
    view.isRichText = false
    view.importsGraphics = false
    view.allowsUndo = true
    view.drawsBackground = false
    view.isAutomaticQuoteSubstitutionEnabled = false
    view.isAutomaticDashSubstitutionEnabled = false
    view.isAutomaticTextReplacementEnabled = false
    view.textContainerInset = Self.inset
    view.textContainer?.lineFragmentPadding = 0
    view.textContainer?.widthTracksTextView = true
    view.isVerticallyResizable = true
    view.isHorizontallyResizable = false
    view.autoresizingMask = [.width]
    view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
    view.string = box.text
    scroll.documentView = view
    context.coordinator.view = view
    context.coordinator.style()
    DispatchQueue.main.async { context.coordinator.measure() }
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    let coordinator = context.coordinator
    let restyle = coordinator.parent.palette != palette
    coordinator.parent = self
    guard let view = coordinator.view else { return }
    if view.string != box.text {
      view.string = box.text
      DispatchQueue.main.async { coordinator.measure() }
    }
    if restyle { coordinator.style() }
    if view.isEditable != editable { view.isEditable = editable }
    view.setAccessibilityLabel(box.label)
    view.placeholder = box.placeholder
    if coordinator.focusToken != box.focusToken {
      coordinator.focusToken = box.focusToken
      DispatchQueue.main.async { coordinator.takeKeyboard() }
    }
  }

  @MainActor
  final class Coordinator: NSObject, NSTextViewDelegate {
    var parent: WritingView
    weak var view: TextView?
    var focusToken: Int

    init(_ parent: WritingView) {
      self.parent = parent
      // A box that takes the keyboard at once acts on its first token too.
      focusToken = parent.box.focusToken - (parent.box.autofocus ? 1 : 0)
    }

    func takeKeyboard() {
      guard let view else { return }
      view.window?.makeFirstResponder(view)
      view.setSelectedRange(NSRange(location: (view.string as NSString).length, length: 0))
    }

    func style() {
      guard let view else { return }
      let palette = parent.palette
      let font = Typeface.sans(parent.box.fontSize, parent.box.weight)
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineSpacing = 3
      let attributes: [NSAttributedString.Key: Any] = [
        .font: font, .foregroundColor: palette.foreground.nsColor, .paragraphStyle: paragraph,
      ]
      view.defaultParagraphStyle = paragraph
      view.typingAttributes = attributes
      view.insertionPointColor = palette.foreground.nsColor
      view.selectedTextAttributes = [.backgroundColor: palette.selection.nsColor]
      view.placeholderAttributes = [
        .font: font, .foregroundColor: palette.mutedForeground.nsColor.withAlphaComponent(0.7),
      ]
      if let storage = view.textStorage, storage.length > 0 {
        storage.setAttributes(attributes, range: NSRange(location: 0, length: storage.length))
      }
    }

    func measure() {
      guard let view, let container = view.textContainer, let layout = view.layoutManager else {
        return
      }
      layout.ensureLayout(for: container)
      let height = ceil(layout.usedRect(for: container).height) + WritingView.inset.height * 2
      if abs(parent.height - height) > 0.5 { parent.height = height }
    }

    func textDidChange(_ notification: Notification) {
      guard let view, !view.hasMarkedText() else { return }
      var text = view.string
      // One long line stays one, whatever is pasted into it.
      if parent.box.submits == .onReturn {
        text = text.replacingOccurrences(of: #"\r?\n"#, with: " ", options: .regularExpression)
      }
      if text.count > parent.box.limit { text = String(text.prefix(parent.box.limit)) }
      if text != view.string { view.string = text }
      if parent.box.text != text { parent.box.text = text }
      measure()
    }

    func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      switch selector {
      case #selector(NSResponder.insertNewline(_:)):
        guard parent.box.submits == .onReturn else { return false }
        // Only a key press knows whether it repeats: asking any other event raises.
        let event = NSApp.currentEvent
        if event?.type != .keyDown || event?.isARepeat != true { parent.box.onSubmit() }
        return true
      // The keyboard moves on, as from any other field.
      case #selector(NSResponder.insertTab(_:)):
        textView.window?.selectNextKeyView(nil)
        return true
      case #selector(NSResponder.insertBacktab(_:)):
        textView.window?.selectPreviousKeyView(nil)
        return true
      // Without this, Escape offers completions.
      case #selector(NSResponder.cancelOperation(_:)): return true
      default: return false
      }
    }

    func focusChanged(_ focused: Bool) {
      if parent.focused != focused {
        DispatchQueue.main.async { self.parent.focused = focused }
      }
    }

    func submit() -> Bool {
      guard parent.box.submits != .never else { return false }
      parent.box.onSubmit()
      return true
    }
  }

  /// Hands the wheel on to the page when it has nothing to scroll itself.
  final class PassingScrollView: NSScrollView {
    override func scrollWheel(with event: NSEvent) {
      if (documentView?.frame.height ?? 0) <= contentView.bounds.height + 1 {
        nextResponder?.scrollWheel(with: event)
      } else {
        super.scrollWheel(with: event)
      }
    }
  }

  final class TextView: NSTextView {
    weak var coordinator: Coordinator?
    var placeholder = "" {
      didSet { if placeholder != oldValue { needsDisplay = true } }
    }
    var placeholderAttributes: [NSAttributedString.Key: Any] = [:] {
      didSet { needsDisplay = true }
    }

    override func draw(_ dirtyRect: NSRect) {
      super.draw(dirtyRect)
      guard string.isEmpty, !hasMarkedText(), !placeholder.isEmpty else { return }
      let origin = textContainerOrigin
      (placeholder as NSString).draw(
        with: NSRect(
          x: origin.x, y: origin.y, width: bounds.width - origin.x * 2, height: bounds.height),
        options: [.usesLineFragmentOrigin], attributes: placeholderAttributes)
    }

    override func didChangeText() {
      super.didChangeText()
      needsDisplay = true
    }

    override func becomeFirstResponder() -> Bool {
      let became = super.becomeFirstResponder()
      if became { coordinator?.focusChanged(true) }
      return became
    }

    override func resignFirstResponder() -> Bool {
      let resigned = super.resignFirstResponder()
      if resigned { coordinator?.focusChanged(false) }
      return resigned
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
      if window?.firstResponder === self, submits(event) { return true }
      return super.performKeyEquivalent(with: event)
    }

    /// Where no window is the key one, ⌘Return arrives as a plain press.
    override func keyDown(with event: NSEvent) {
      if !submits(event) { super.keyDown(with: event) }
    }

    /// Whether it was ⌘Return, which is then dealt with.
    private func submits(_ event: NSEvent) -> Bool {
      guard event.type == .keyDown, event.keyCode == 36, !hasMarkedText(),
        event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command
      else { return false }
      return event.isARepeat || coordinator?.submit() == true
    }

    override func setFrameSize(_ newSize: NSSize) {
      let widthChanged = abs(newSize.width - frame.width) > 0.5
      super.setFrameSize(newSize)
      if widthChanged { DispatchQueue.main.async { [weak self] in self?.coordinator?.measure() } }
    }

    override func paste(_ sender: Any?) { pasteAsPlainText(sender) }
  }
}
