import AppKit
import SwiftUI

/// Words typed into a box of one line or several, for forms and dialogs.
///
/// AppKit's text view, because these boxes hold instructions and commands that must stay as they
/// were typed, up to 16,000 characters of them, and because Return, Escape and leaving the box
/// each mean something here.
struct PlainTextBox: View {
  /// What it is for, to a screen reader.
  let label: String
  var placeholder = ""
  @Binding var text: String
  var mono = false
  var size: CGFloat = 14
  var weight: NSFont.Weight = .regular
  var invalid = false
  var bordered = true
  /// More than this is not taken in.
  var limit: Int?
  /// How many lines it is tall. It grows from the first number to the last, then scrolls.
  var lines = 1...1
  /// Takes the keyboard as soon as it is there, at the end of what it holds.
  var autofocus = false
  /// Bumped to give it the keyboard.
  var focus = 0
  var readOnly = false
  /// Makes what is typed fit, as it is typed.
  var clean: ((String) -> String)?
  /// For Return. Without it, Return breaks the line. With it, Shift-Return does.
  var onReturn: (() -> Void)?
  /// For ⌘Return, which otherwise does nothing.
  var onCommandReturn: (() -> Void)?
  var onEscape: (() -> Void)?
  var onLeave: (() -> Void)?
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) fileprivate var isEnabled
  @State private var height: CGFloat = 0
  @State private var focused = false

  fileprivate var spacing: CGFloat { lines == 1...1 ? 0 : 3 }
  private var line: CGFloat { PlainTextArea.lineHeight(of: self) + spacing }
  private var inset: CGFloat { lines == 1...1 ? (32 - line) / 2 : 8 }

  var body: some View {
    PlainTextArea(box: self, palette: palette, inset: inset, height: $height, focused: $focused)
      .frame(
        height: min(
          max(height, line * CGFloat(lines.lowerBound) + inset * 2),
          line * CGFloat(lines.upperBound) + inset * 2)
      )
      .background(
        bordered && palette.isDark ? palette.input.color.opacity(0.3) : .clear,
        ignoresSafeAreaEdges: []
      )
      .overlay {
        if bordered {
          Rectangle().strokeBorder(
            (invalid ? palette.negative : focused ? palette.ring : palette.input).color,
            lineWidth: 1)
        }
      }
      .opacity(isEnabled ? 1 : 0.5)
  }
}

private struct PlainTextArea: NSViewRepresentable {
  let box: PlainTextBox
  let palette: Palette
  let inset: CGFloat
  @Binding var height: CGFloat
  @Binding var focused: Bool

  static func font(of box: PlainTextBox) -> NSFont {
    box.mono ? Typeface.mono(13) : Typeface.sans(box.size, box.weight)
  }

  static func lineHeight(of box: PlainTextBox) -> CGFloat {
    ceil(NSLayoutManager().defaultLineHeight(for: font(of: box)))
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = PassingScrollView()
    scroll.drawsBackground = false
    scroll.borderType = .noBorder
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.scrollerStyle = .overlay

    let view = PlainTextView(frame: .zero)
    let coordinator = context.coordinator
    view.delegate = coordinator
    view.focusChanged = { [weak coordinator] in coordinator?.focusChanged($0) }
    view.resized = { [weak coordinator] in coordinator?.measure() }
    view.commandReturn = { [weak coordinator] in
      guard let action = coordinator?.parent.box.onCommandReturn else { return false }
      action()
      return true
    }
    view.isRichText = false
    view.importsGraphics = false
    view.allowsUndo = true
    view.drawsBackground = false
    view.isAutomaticQuoteSubstitutionEnabled = false
    view.isAutomaticDashSubstitutionEnabled = false
    view.isAutomaticTextReplacementEnabled = false
    view.isAutomaticSpellingCorrectionEnabled = false
    // The system otherwise floats a button of its own beside the box.
    view.writingToolsBehavior = .none
    view.textContainerInset = NSSize(width: 10, height: inset)
    view.textContainer?.lineFragmentPadding = 0
    view.textContainer?.widthTracksTextView = true
    view.isVerticallyResizable = true
    view.isHorizontallyResizable = false
    view.autoresizingMask = [.width]
    view.minSize = .zero
    view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
    view.string = box.text
    view.setAccessibilityLabel(box.label)
    view.setAccessibilityPlaceholderValue(box.placeholder)
    scroll.documentView = view
    coordinator.view = view
    coordinator.style(view)
    DispatchQueue.main.async {
      coordinator.measure()
      if box.autofocus { coordinator.takeKeyboard() }
    }
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    let coordinator = context.coordinator
    let old = coordinator.parent
    coordinator.parent = self
    guard let view = coordinator.view else { return }
    view.placeholder = box.placeholder
    view.isEditable = !box.readOnly && box.isEnabled
    if view.string != box.text, !view.hasMarkedText() {
      view.string = box.text
      DispatchQueue.main.async { coordinator.measure() }
    }
    if old.palette != palette { coordinator.style(view) }
    if old.box.focus != box.focus {
      DispatchQueue.main.async { coordinator.takeKeyboard() }
    }
  }

  @MainActor
  final class Coordinator: NSObject, NSTextViewDelegate {
    var parent: PlainTextArea
    weak var view: PlainTextView?

    init(_ parent: PlainTextArea) { self.parent = parent }

    func style(_ view: PlainTextView) {
      let palette = parent.palette
      let font = PlainTextArea.font(of: parent.box)
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineSpacing = parent.box.spacing
      view.font = font
      view.textColor = palette.foreground.nsColor
      view.insertionPointColor = palette.foreground.nsColor
      view.defaultParagraphStyle = paragraph
      view.typingAttributes = [
        .font: font, .foregroundColor: palette.foreground.nsColor, .paragraphStyle: paragraph,
      ]
      view.selectedTextAttributes = [.backgroundColor: palette.selection.nsColor]
      view.placeholderAttributes = [
        .font: font, .paragraphStyle: paragraph,
        .foregroundColor: palette.mutedForeground.nsColor.withAlphaComponent(0.7),
      ]
      view.placeholder = parent.box.placeholder
      if let storage = view.textStorage, storage.length > 0 {
        storage.setAttributes(
          view.typingAttributes, range: NSRange(location: 0, length: storage.length))
      }
    }

    func takeKeyboard() {
      guard let view else { return }
      guard let window = view.window else {
        view.onWindow = { [weak self] in self?.takeKeyboard() }
        return
      }
      window.makeFirstResponder(view)
      view.setSelectedRange(NSRange(location: (view.string as NSString).length, length: 0))
    }

    func measure() {
      guard let view, let container = view.textContainer, let layout = view.layoutManager else {
        return
      }
      // As tall as the box at least, so that a click anywhere in it lands on the text.
      let room = view.enclosingScrollView?.contentSize.height ?? 0
      if view.minSize.height != room {
        view.minSize = NSSize(width: 0, height: room)
        view.sizeToFit()
      }
      layout.ensureLayout(for: container)
      let height = ceil(layout.usedRect(for: container).height) + parent.inset * 2
      if abs(parent.height - height) > 0.5 { parent.height = height }
    }

    /// Takes in as much of what is typed or pasted as there is room for, like the web's boxes.
    func textView(
      _ textView: NSTextView, shouldChangeTextIn range: NSRange, replacementString: String?
    ) -> Bool {
      guard let limit = parent.box.limit, let new = replacementString, !new.isEmpty else {
        return true
      }
      let room = limit - ((textView.string as NSString).length - range.length)
      guard new.utf16.count > room else { return true }
      if room > 0 {
        var cut = room
        // Never half of a character.
        while cut > 0,
          (new as NSString).rangeOfComposedCharacterSequence(at: cut).location != cut
        { cut -= 1 }
        if cut > 0 {
          textView.insertText((new as NSString).substring(to: cut), replacementRange: range)
        }
      }
      return false
    }

    func textDidChange(_ notification: Notification) {
      guard let view else { return }
      if let clean = parent.box.clean, !view.hasMarkedText() {
        let fitted = clean(view.string)
        if fitted != view.string {
          // The caret stays where it was in what is left.
          let caret = view.selectedRange().location
          let before = clean((view.string as NSString).substring(to: caret))
          view.string = fitted
          view.setSelectedRange(
            NSRange(
              location: min((before as NSString).length, (fitted as NSString).length), length: 0))
        }
      }
      if parent.box.text != view.string { parent.box.text = view.string }
      measure()
    }

    func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      switch selector {
      case #selector(NSResponder.insertNewline(_:)):
        guard let onReturn = parent.box.onReturn else { return false }
        // Only a key press knows whether it repeats. Dictation, say, has no key at all.
        let key = NSApp.currentEvent.flatMap { $0.type == .keyDown ? $0 : nil }
        let flags = key?.modifierFlags ?? []
        if parent.box.lines != 1...1, flags.contains(.shift) || flags.contains(.option) {
          textView.insertNewlineIgnoringFieldEditor(nil)
        } else if key?.isARepeat != true {
          onReturn()
        }
        return true
      case #selector(NSResponder.cancelOperation(_:)):
        // Left to the text view, Escape would offer completions.
        parent.box.onEscape?()
        return true
      // Tab goes on to the next box, as in any form.
      case #selector(NSResponder.insertTab(_:)):
        textView.window?.selectNextKeyView(nil)
        return true
      case #selector(NSResponder.insertBacktab(_:)):
        textView.window?.selectPreviousKeyView(nil)
        return true
      default:
        return false
      }
    }

    func focusChanged(_ focused: Bool) {
      DispatchQueue.main.async { [self] in
        guard parent.focused != focused else { return }
        parent.focused = focused
        if !focused { parent.box.onLeave?() }
      }
    }
  }
}

/// Hands the wheel on to the page when it has nothing to scroll itself.
private final class PassingScrollView: NSScrollView {
  override func scrollWheel(with event: NSEvent) {
    if (documentView?.frame.height ?? 0) <= contentView.bounds.height + 1 {
      nextResponder?.scrollWheel(with: event)
    } else {
      super.scrollWheel(with: event)
    }
  }
}

private final class PlainTextView: NSTextView {
  var focusChanged: (Bool) -> Void = { _ in }
  var resized: () -> Void = {}
  /// Returns whether it means anything here.
  var commandReturn: () -> Bool = { false }
  /// Drawn by the view itself while it is empty, over as many lines as it takes.
  var placeholder = "" { didSet { if placeholder != oldValue { needsDisplay = true } } }
  var placeholderAttributes: [NSAttributedString.Key: Any] = [:] { didSet { needsDisplay = true } }
  private var showsPlaceholder = true

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard string.isEmpty, !hasMarkedText(), !placeholder.isEmpty else { return }
    let inset = textContainerInset
    (placeholder as NSString).draw(
      with: bounds.insetBy(dx: inset.width, dy: inset.height), options: .usesLineFragmentOrigin,
      attributes: placeholderAttributes)
  }

  override func didChangeText() {
    super.didChangeText()
    // It comes and goes with the first and last character.
    if showsPlaceholder != string.isEmpty {
      showsPlaceholder = string.isEmpty
      needsDisplay = true
    }
  }

  /// It was asked to take the keyboard before it was in the window, and does so once it is.
  var onWindow: (() -> Void)?

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    guard window != nil, let work = onWindow else { return }
    onWindow = nil
    DispatchQueue.main.async(execute: work)
  }

  override func becomeFirstResponder() -> Bool {
    let became = super.becomeFirstResponder()
    if became { focusChanged(true) }
    return became
  }

  override func resignFirstResponder() -> Bool {
    let resigned = super.resignFirstResponder()
    if resigned { focusChanged(false) }
    return resigned
  }

  override func setFrameSize(_ newSize: NSSize) {
    let widthChanged = abs(newSize.width - frame.width) > 0.5
    super.setFrameSize(newSize)
    if widthChanged { DispatchQueue.main.async { [weak self] in self?.resized() } }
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
    return event.isARepeat || commandReturn()
  }

  // As plain text, whatever the clipboard holds.
  override func paste(_ sender: Any?) { pasteAsPlainText(sender) }
}
