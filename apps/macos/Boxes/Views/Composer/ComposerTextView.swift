import AppKit
import SwiftUI

/// The message box's text area. AppKit's text view, because it gets the things a chat box
/// must not get wrong: Return sends, Shift-Return breaks the line, Command-Return queues,
/// and none of them fire while an input method is still composing.
struct ComposerTextView: NSViewRepresentable {
  @Binding var text: String
  @Binding var height: CGFloat
  @Binding var focused: Bool
  var focusToken: Int
  var placeholder = ""
  var fontSize: CGFloat = 15
  var palette: Palette
  var isEnabled = true
  var onSubmit: () -> Void
  var onQueue: (() -> Void)?
  /// Returns whether Escape did something here.
  var onEscape: (() -> Bool)?

  static let inset: CGFloat = 12
  static let maxLength = 20_000

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = NSScrollView()
    scroll.drawsBackground = false
    scroll.borderType = .noBorder
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.scrollerStyle = .overlay

    let view = MessageTextView(frame: .zero)
    view.delegate = context.coordinator
    view.coordinator = context.coordinator
    view.isRichText = false
    view.importsGraphics = false
    view.allowsUndo = true
    view.drawsBackground = false
    view.isAutomaticQuoteSubstitutionEnabled = false
    view.isAutomaticDashSubstitutionEnabled = false
    view.isAutomaticTextReplacementEnabled = false
    view.isAutomaticSpellingCorrectionEnabled = false
    view.textContainerInset = NSSize(width: Self.inset, height: Self.inset)
    view.textContainer?.lineFragmentPadding = 0
    view.textContainer?.widthTracksTextView = true
    view.isVerticallyResizable = true
    view.isHorizontallyResizable = false
    view.autoresizingMask = [.width]
    view.minSize = .zero
    view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
    view.string = text
    view.placeholder = placeholder
    scroll.documentView = view
    context.coordinator.view = view
    context.coordinator.style(view)
    DispatchQueue.main.async { context.coordinator.measure() }
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    let coordinator = context.coordinator
    let restyle = coordinator.parent.palette != palette || coordinator.parent.fontSize != fontSize
    coordinator.parent = self
    guard let view = coordinator.view else { return }
    if view.placeholder != placeholder { view.placeholder = placeholder }
    if view.string != text {
      view.string = text
      DispatchQueue.main.async { coordinator.measure() }
    }
    if restyle { coordinator.style(view) }
    view.isEditable = isEnabled
    if coordinator.focusToken != focusToken {
      coordinator.focusToken = focusToken
      DispatchQueue.main.async { view.window?.makeFirstResponder(view) }
    }
  }

  @MainActor
  final class Coordinator: NSObject, NSTextViewDelegate {
    var parent: ComposerTextView
    weak var view: MessageTextView?
    var focusToken: Int

    init(_ parent: ComposerTextView) {
      self.parent = parent
      // The first token is applied too, so a new page takes the keyboard.
      self.focusToken = parent.focusToken - 1
    }

    func style(_ view: NSTextView) {
      let palette = parent.palette
      let font = Typeface.sans(parent.fontSize)
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineSpacing = 3
      view.font = font
      view.textColor = palette.foreground.nsColor
      view.insertionPointColor = palette.foreground.nsColor
      view.defaultParagraphStyle = paragraph
      view.typingAttributes = [
        .font: font,
        .foregroundColor: palette.foreground.nsColor,
        .paragraphStyle: paragraph,
      ]
      view.selectedTextAttributes = [.backgroundColor: palette.selection.nsColor]
      (view as? MessageTextView)?.placeholderAttributes = [
        .font: font, .foregroundColor: palette.mutedForeground.nsColor,
      ]
      if let storage = view.textStorage, storage.length > 0 {
        storage.setAttributes(
          view.typingAttributes, range: NSRange(location: 0, length: storage.length))
      }
    }

    func measure() {
      guard let view, let container = view.textContainer, let layout = view.layoutManager else {
        return
      }
      layout.ensureLayout(for: container)
      let height = ceil(layout.usedRect(for: container).height) + ComposerTextView.inset * 2
      if abs(parent.height - height) > 0.5 { parent.height = height }
    }

    func textDidChange(_ notification: Notification) {
      guard let view else { return }
      if view.string.count > ComposerTextView.maxLength {
        view.string = String(view.string.prefix(ComposerTextView.maxLength))
      }
      if parent.text != view.string { parent.text = view.string }
      measure()
    }

    func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      if selector == #selector(NSResponder.insertNewline(_:)) {
        let flags = NSApp.currentEvent?.modifierFlags ?? []
        if flags.contains(.shift) || flags.contains(.option) {
          textView.insertNewlineIgnoringFieldEditor(nil)
        } else if NSApp.currentEvent?.isARepeat != true {
          parent.onSubmit()
        }
        return true
      }
      if selector == #selector(NSResponder.cancelOperation(_:)) {
        return parent.onEscape?() ?? false
      }
      return false
    }

    func focusChanged(_ focused: Bool) {
      if parent.focused != focused {
        DispatchQueue.main.async { self.parent.focused = focused }
      }
    }

    func queue() -> Bool {
      guard let onQueue = parent.onQueue else { return false }
      onQueue()
      return true
    }
  }
}

final class MessageTextView: NSTextView {
  weak var coordinator: ComposerTextView.Coordinator?

  /// Set while a search box, sheet, menu or panel covers the page. The message box then
  /// refuses the keyboard, so nothing typed for what is in front can land in a draft.
  static var locked = false

  override var acceptsFirstResponder: Bool { !Self.locked && super.acceptsFirstResponder }

  /// Shown while the box is empty. The text view draws it itself: text laid over it from
  /// outside is drawn again whenever the box moves.
  var placeholder = "" {
    didSet { needsDisplay = true }
  }
  var placeholderAttributes: [NSAttributedString.Key: Any] = [:] {
    didSet { needsDisplay = true }
  }
  private var showsPlaceholder = true

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard string.isEmpty, !hasMarkedText(), !placeholder.isEmpty else { return }
    let origin = textContainerOrigin
    (placeholder as NSString).draw(
      at: NSPoint(x: origin.x + (textContainer?.lineFragmentPadding ?? 0), y: origin.y),
      withAttributes: placeholderAttributes)
  }

  override func didChangeText() {
    super.didChangeText()
    // It comes and goes with the first and last character.
    if showsPlaceholder != string.isEmpty {
      showsPlaceholder = string.isEmpty
      needsDisplay = true
    }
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
    // Command-Return queues the message for the next turn.
    if window?.firstResponder === self, event.type == .keyDown, event.keyCode == 36,
      event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
      !hasMarkedText(), !event.isARepeat, coordinator?.queue() == true
    {
      return true
    }
    return super.performKeyEquivalent(with: event)
  }

  override func setFrameSize(_ newSize: NSSize) {
    let widthChanged = abs(newSize.width - frame.width) > 0.5
    super.setFrameSize(newSize)
    if widthChanged { DispatchQueue.main.async { [weak self] in self?.coordinator?.measure() } }
  }

  // Paste as plain text, whatever the clipboard holds.
  override func paste(_ sender: Any?) {
    pasteAsPlainText(sender)
  }
}

/// The bordered message box: text area above, a row of controls below.
struct ComposerBox<Footer: View>: View {
  @Binding var text: String
  var placeholder: String
  var focusToken: Int
  var isEnabled = true
  var onSubmit: () -> Void
  var onQueue: (() -> Void)?
  var onEscape: (() -> Bool)?
  @ViewBuilder var footer: () -> Footer

  @Environment(\.palette) private var palette
  @State private var height: CGFloat = 72
  @State private var focused = false

  private let minHeight: CGFloat = 72
  private let maxHeight: CGFloat = 256

  var body: some View {
    VStack(spacing: 0) {
      ZStack(alignment: .topLeading) {
        ComposerTextView(
          text: $text,
          height: $height,
          focused: $focused,
          focusToken: focusToken,
          placeholder: placeholder,
          palette: palette,
          isEnabled: isEnabled,
          onSubmit: onSubmit,
          onQueue: onQueue,
          onEscape: onEscape
        )
      }
      .frame(height: min(max(height, minHeight), maxHeight))

      HStack(spacing: 8) { footer() }
        .padding(.horizontal, 8)
        .padding(.bottom, 8)
        .frame(minHeight: 40)
    }
    .background(palette.composer.color, ignoresSafeAreaEdges: [])
    .overlay {
      Rectangle().strokeBorder(
        focused ? palette.ring.color.opacity(0.6) : palette.input.color, lineWidth: 1)
    }
    .animation(.quick, value: focused)
  }
}

/// The round-cornered-nowhere send button at the end of every message box.
struct SendButton: View {
  var busy = false
  var stop = false
  var label = "Send message"
  var action: () -> Void

  var body: some View {
    Button(action: action) {
      if busy {
        Spinner(size: 14)
      } else {
        Image(systemName: stop ? "stop.fill" : "arrow.up")
          .font(.system(size: stop ? 11 : 14, weight: .semibold))
      }
    }
    .buttonStyle(.icon(.primary, size: 28))
    .help(label)
    .accessibilityLabel(label)
  }
}
