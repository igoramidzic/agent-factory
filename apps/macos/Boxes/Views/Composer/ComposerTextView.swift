import AppKit
import SwiftUI

/// The message box's text area. AppKit's text view, because it gets the things a chat box
/// must not get wrong: Return sends, Shift-Return breaks the line, Command-Return queues,
/// and none of them fire while an input method is still composing. Files, plugins and skills
/// that the message names are marks in it, while `text` always holds the message itself.
/// Follows the web app's `composer-input.tsx`.
struct ComposerTextView: NSViewRepresentable {
  /// A key the box may have a use for before the text does.
  enum Key {
    case up
    case down
    case tab
    case escape
    /// With Command it waits for the next turn.
    case enter(command: Bool, again: Bool)
  }

  /// What is being dictated, and where in the message.
  struct Dictated: Equatable {
    var range: NSRange
    /// Stands where the words will go, until there are any.
    var placeholder: String
    /// Still listening, which the blinking caret shows.
    var live: Bool
  }

  @Binding var text: String
  @Binding var height: CGFloat
  @Binding var focused: Bool
  var focusToken: Int
  var field: ComposerField
  var placeholder = ""
  /// The placeholder is something to take over, not a hint about the box.
  var suggested = false
  /// Follows a skill that stands alone.
  var ghost: String?
  var label = "Message"
  var fontSize: CGFloat = 15
  var inset = NSSize(width: 12, height: 12)
  var palette: Palette
  var isEnabled = true
  /// Its message is on the way. It keeps the keyboard and changes nothing.
  var isReadOnly = false
  /// What the message names right now. Asked again after each key, ahead of SwiftUI.
  var mentions: () -> [Mention] = { [] }
  var dictated: Dictated?
  var files: ChatFiles?
  /// Returns whether the key was used.
  var onKey: (Key) -> Bool
  /// A key was typed over dictated text that is only waiting for its last words.
  var onTypeOver: () -> Bool = { false }
  var onCaret: (Int?) -> Void = { _ in }
  /// Before `text` changes: the next text and its caret.
  var onEdit: (String, Int?) -> Void = { _, _ in }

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
    // `ComposerHistory` undoes, because this view knows a named file only as a mark.
    view.allowsUndo = false
    view.drawsBackground = false
    view.isAutomaticQuoteSubstitutionEnabled = false
    view.isAutomaticDashSubstitutionEnabled = false
    view.isAutomaticTextReplacementEnabled = false
    view.isAutomaticSpellingCorrectionEnabled = false
    // The system otherwise floats a button of its own beside the box.
    view.writingToolsBehavior = .none
    view.textContainerInset = inset
    view.textContainer?.lineFragmentPadding = 0
    view.textContainer?.widthTracksTextView = true
    view.isVerticallyResizable = true
    view.isHorizontallyResizable = false
    view.autoresizingMask = [.width]
    view.minSize = .zero
    view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
    scroll.documentView = view
    context.coordinator.view = view
    context.coordinator.style(view)
    context.coordinator.load()
    MessageTextView.takeStrayTyping()
    view.registerForDraggedTypes(view.acceptableDragTypes)
    DispatchQueue.main.async { context.coordinator.measure() }
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    context.coordinator.update(self)
  }

  @MainActor
  final class Coordinator: NSObject, NSTextViewDelegate {
    var parent: ComposerTextView
    weak var view: MessageTextView?
    private var focusToken: Int
    private(set) var history = ComposerHistory()
    /// The marks in the view are being put there by this, not by the person.
    private var isShowing = false
    /// SwiftUI is asking for this, so nothing it reads may change until it is done.
    private var isUpdating = false
    private var base: [NSAttributedString.Key: Any] = [:]

    init(_ parent: ComposerTextView) {
      self.parent = parent
      // The first token is applied too, so a new page takes the keyboard.
      self.focusToken = parent.focusToken - 1
    }

    // MARK: Following SwiftUI

    func load() {
      guard let view else { return }
      isUpdating = true
      defer { isUpdating = false }
      let end = parent.text.utf16.count
      history.reset(parent.text, caret: end)
      show(parent.text, caret: end)
      dress(view)
    }

    func update(_ next: ComposerTextView) {
      let old = parent
      parent = next
      guard let view else { return }
      isUpdating = true
      defer { isUpdating = false }
      let restyle = old.palette != next.palette || old.fontSize != next.fontSize
      if view.textContainerInset != next.inset { view.textContainerInset = next.inset }
      if restyle { style(view) }
      dress(view)
      if !view.hasMarkedText() {
        if view.raw != next.text {
          let end = next.text.utf16.count
          let caret = next.dictated.map { NSMaxRange($0.range) } ?? end
          if next.dictated != nil || old.dictated != nil {
            history.dictated(next.text, caret: min(caret, end))
          } else {
            history.reset(next.text, caret: end)
          }
          show(next.text, caret: min(caret, end))
        } else if restyle || view.marks != next.mentions().map(\.raw) || old.dictated != next.dictated {
          show(next.text, caret: nil)
        }
      }
      if next.dictated == nil, old.dictated != nil { history.endDictation() }
      if focusToken != next.focusToken {
        focusToken = next.focusToken
        DispatchQueue.main.async { view.takeKeyboard() }
      }
      DispatchQueue.main.async { [weak self] in self?.measure() }
    }

    /// What the view shows apart from the text itself.
    private func dress(_ view: MessageTextView) {
      let editable = parent.isEnabled && !parent.isReadOnly && parent.dictated == nil
      if view.isEditable != editable { view.isEditable = editable }
      let alpha: CGFloat = parent.suggested ? 1 : 0.6
      let color = parent.palette.mutedForeground.nsColor.withAlphaComponent(alpha)
      view.hints = MessageTextView.Hints(
        placeholder: parent.placeholder, ghost: parent.ghost, color: color,
        font: Typeface.sans(parent.fontSize), listening: parent.dictated?.live == true)
      view.setAccessibilityLabel(parent.label)
      view.setAccessibilityHelp(
        parent.suggested && !parent.placeholder.isEmpty
          ? "Press Tab to insert “\(parent.placeholder)” or Escape to dismiss it." : nil)
      view.setAccessibilityPlaceholderValue(parent.ghost ?? parent.placeholder)
    }

    func style(_ view: MessageTextView) {
      let palette = parent.palette
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineSpacing = 3
      base = [
        .font: Typeface.sans(parent.fontSize), .foregroundColor: palette.foreground.nsColor,
        .paragraphStyle: paragraph,
      ]
      view.insertionPointColor = palette.foreground.nsColor
      view.defaultParagraphStyle = paragraph
      view.typingAttributes = base
      view.selectedTextAttributes = [.backgroundColor: palette.selection.nsColor]
    }

    /// Puts a message in the view, with marks for what it names. Without a caret, it stays put.
    private func show(_ text: String, caret: Int?) {
      guard let view, let storage = view.textStorage else { return }
      let source = text as NSString
      let font = Typeface.sans(parent.fontSize)
      let selected = caret.map { NSRange(location: $0, length: 0) } ?? view.rawSelection
      let out = NSMutableAttributedString()
      let dictated = parent.dictated
      func append(_ range: NSRange) {
        guard range.length > 0 else { return }
        out.append(NSAttributedString(string: source.substring(with: range), attributes: base))
      }
      func append(_ mark: MentionMark, tip: String? = nil) {
        let part = NSMutableAttributedString(attachment: mark)
        part.addAttributes(base, range: NSRange(location: 0, length: part.length))
        if let tip { part.addAttribute(.toolTip, value: tip, range: NSRange(location: 0, length: 1)) }
        out.append(part)
      }
      var at = 0
      // Where the words will go, the box says that it listens.
      let note = dictated.flatMap { $0.range.length == 0 ? $0 : nil }
      func copy(to end: Int) {
        if let note, note.range.location >= at, note.range.location <= end {
          append(NSRange(location: at, length: note.range.location - at))
          append(MentionMark(note: note.placeholder, font: font, palette: parent.palette))
          at = note.range.location
        }
        append(NSRange(location: at, length: end - at))
        at = end
      }
      var noted = note == nil
      for mention in parent.mentions()
      where mention.range.location >= at && NSMaxRange(mention.range) <= source.length {
        if noted { append(NSRange(location: at, length: mention.range.location - at)) } else {
          noted = note.map { $0.range.location <= mention.range.location } ?? true
          copy(to: mention.range.location)
        }
        var tip: String?
        if case .file(let path) = mention.kind { tip = path }
        append(MentionMark(mention, font: font, palette: parent.palette), tip: tip)
        at = NSMaxRange(mention.range)
      }
      if noted { append(NSRange(location: at, length: source.length - at)) } else {
        copy(to: source.length)
      }

      isShowing = true
      storage.setAttributedString(out)
      if let dictated, dictated.range.length > 0 {
        let start = view.index(ofRaw: dictated.range.location)
        let range = NSRange(
          location: start, length: view.index(ofRaw: NSMaxRange(dictated.range)) - start)
        storage.addAttributes(
          [.obliqueness: 0.18, .foregroundColor: parent.palette.mutedForeground.nsColor],
          range: range)
      }
      view.typingAttributes = base
      let start = view.index(ofRaw: selected.location)
      let end = view.index(ofRaw: NSMaxRange(selected))
      view.setSelectedRange(NSRange(location: start, length: max(0, end - start)))
      isShowing = false
      view.needsDisplay = true
      measure()
      if caret != nil { view.scrollRangeToVisible(view.selectedRange()) }
      view.placeListeningCaret(dictated.map { view.index(ofRaw: NSMaxRange($0.range)) })
    }

    func measure() {
      guard !isUpdating, let view, let container = view.textContainer, let layout = view.layoutManager else {
        return
      }
      layout.ensureLayout(for: container)
      var used = layout.usedRect(for: container).height
      // An empty box is as tall as what it says.
      if view.raw.isEmpty { used = max(used, view.placeholderHeight) }
      let height = ceil(used) + parent.inset.height * 2
      if abs(parent.height - height) > 0.5 { parent.height = height }
    }

    // MARK: Editing

    private static let blank = CharacterSet.whitespacesAndNewlines

    func textDidChange(_ notification: Notification) {
      guard let view, !isShowing else { return }
      let raw = view.raw
      guard !view.hasMarkedText() else {
        // Still being composed: shown as it is, and undone as a whole later.
        if parent.text != raw { parent.text = raw }
        measure()
        return
      }
      let (next, caret) = settled(raw, view.rawCaret)
      take(next, caret: caret, changed: next != raw)
    }

    /// Makes `next` the message, and the view follow it where it differs.
    private func take(_ next: String, caret: Int?, changed: Bool) {
      guard let view else { return }
      history.record(next, caret: caret ?? next.utf16.count)
      parent.onEdit(next, caret)
      if parent.text != next { parent.text = next }
      if changed || view.marks != parent.mentions().map(\.raw) { show(next, caret: caret) }
      measure()
    }

    /// Fills the box as if the text had been typed, so undo takes it out again.
    func fill(_ next: String, caret: Int) {
      guard next.utf16.count <= ComposerTextView.maxLength else { return }
      history.record(next, caret: caret)
      if parent.text != next { parent.text = next }
      show(next, caret: caret)
    }

    /// A mark stays what it is when something is typed right against it: the name of a skill or
    /// command gets the space it ends at, and a plugin's name is written out in full.
    private func settled(_ text: String, _ position: Int?) -> (String, Int?) {
      guard var caret = position else { return (text, nil) }
      var next = text as NSString
      let grown = next.length - parent.text.utf16.count
      let oldEnd = caret - grown
      for mention in parent.mentions().reversed() {
        let raw = mention.raw as NSString
        switch mention.kind {
        case .file: continue
        case .skill, .command:
          let end = NSMaxRange(mention.range)
          guard end < next.length, next.substring(with: mention.range) == mention.raw,
            next.substring(with: NSRange(location: end, length: 1))
              .rangeOfCharacter(from: Self.blank) == nil
          else { continue }
          next = next.replacingCharacters(in: NSRange(location: end, length: 0), with: " ")
            as NSString
          if caret >= end { caret += 1 }
        case .jira:
          let start = mention.range.location >= oldEnd
            ? mention.range.location + grown : mention.range.location
          let end = start + raw.length
          if start != caret && end > caret { continue }
          guard start >= 0, end <= next.length,
            next.substring(with: NSRange(location: start, length: raw.length)) == mention.raw
          else { continue }
          let name =
            mention.raw.hasPrefix("@[")
            ? String(mention.raw.dropFirst(2).dropLast()) : String(mention.raw.dropFirst())
          let range = NSRange(location: start, length: raw.length)
          let short = next.replacingCharacters(in: range, with: "@" + name)
          // Whether the short form still stands alone there.
          let stands = Mentions.named(in: short).contains {
            $0.range.location == start && $0.raw == "@" + name
          }
          let written = stands ? "@" + name : "@[" + name + "]"
          if written == mention.raw { continue }
          next = next.replacingCharacters(in: range, with: written) as NSString
          if end <= caret { caret += written.utf16.count - raw.length }
        }
      }
      return (next as String, caret)
    }

    /// One Backspace or Delete beside a mark removes it whole, with the space after it.
    func markToDelete(backward: Bool) -> NSRange? {
      guard let view, view.selectedRange().length == 0, let caret = view.rawCaret else { return nil }
      let text = parent.text as NSString
      for mention in parent.mentions() {
        let end = NSMaxRange(mention.range)
        guard end <= text.length else { continue }
        let spaced = end < text.length && text.substring(with: NSRange(location: end, length: 1)) == " "
        let after = end + (spaced ? 1 : 0)
        if backward ? caret == after || caret == end : caret == mention.range.location {
          let start = view.index(ofRaw: mention.range.location)
          return NSRange(location: start, length: view.index(ofRaw: after) - start)
        }
      }
      return nil
    }

    func textView(
      _ textView: NSTextView, shouldChangeTextIn range: NSRange, replacementString: String?
    ) -> Bool {
      guard let view, let replacementString, !isShowing else { return true }
      let length = view.raw.utf16.count - view.raw(in: range).utf16.count
      return replacementString.isEmpty
        || length + replacementString.utf16.count <= ComposerTextView.maxLength
    }

    /// As much of a paste as still fits.
    func fitting(_ text: String, replacing range: NSRange) -> String {
      guard let view else { return "" }
      let kept = view.raw.utf16.count - view.raw(in: range).utf16.count
      var room = ComposerTextView.maxLength - kept
      guard text.utf16.count > room else { return text }
      return String(
        text.prefix { character in
          room -= character.utf16.count
          return room >= 0
        })
    }

    func textView(
      _ textView: NSTextView, shouldChangeTypingAttributes old: [String: Any],
      toAttributes new: [NSAttributedString.Key: Any]
    ) -> [NSAttributedString.Key: Any] { base }

    func textViewDidChangeSelection(_ notification: Notification) {
      guard let view, !isShowing, !view.hasMarkedText(), view.raw == history.current.text else {
        return
      }
      if let caret = view.rawCaret { history.moved(to: caret) }
      let caret = view.rawCaret
      // Moved by the view while SwiftUI is updating, in part.
      DispatchQueue.main.async { [weak self] in
        guard let self, let view = self.view, view.rawCaret == caret else { return }
        self.parent.onCaret(caret)
      }
    }

    func step(back: Bool) {
      guard let snapshot = back ? history.undo() : history.redo() else { return }
      parent.onEdit(snapshot.text, snapshot.caret)
      if parent.text != snapshot.text { parent.text = snapshot.text }
      show(snapshot.text, caret: snapshot.caret)
    }

    // MARK: Keys

    func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      switch selector {
      case #selector(NSResponder.insertNewline(_:)):
        let event = view?.pressed
        let flags = event?.modifierFlags ?? []
        if flags.contains(.shift) || flags.contains(.option) {
          textView.insertNewlineIgnoringFieldEditor(nil)
        } else {
          _ = parent.onKey(.enter(command: false, again: event?.isARepeat == true))
        }
        return true
      case #selector(NSResponder.moveUp(_:)): return parent.onKey(.up)
      case #selector(NSResponder.moveDown(_:)): return parent.onKey(.down)
      case #selector(NSResponder.insertTab(_:)):
        if !parent.onKey(.tab) { textView.window?.selectNextKeyView(nil) }
        return true
      case #selector(NSResponder.insertBacktab(_:)):
        textView.window?.selectPreviousKeyView(nil)
        return true
      case #selector(NSResponder.cancelOperation(_:)): return parent.onKey(.escape)
      default: return false
      }
    }

    /// Keys while the text cannot be edited: it is being dictated, or on its way.
    func fixedKey(_ event: NSEvent) -> Bool {
      guard let view, !view.isEditable else { return false }
      let held = event.modifierFlags.intersection([.command, .control, .option])
      if event.keyCode == 53, held.isEmpty { return parent.onKey(.escape) }
      if event.keyCode == 36 || event.keyCode == 76, held.isEmpty,
        !event.modifierFlags.contains(.shift)
      {
        return parent.onKey(.enter(command: false, again: event.isARepeat))
      }
      guard held.isEmpty, let typed = event.characters?.unicodeScalars.first,
        typed.value >= 32, typed.value != 127, !(0xf700...0xf8ff).contains(typed.value)
      else { return false }
      // It lands in the message once the last words have been let go.
      if parent.onTypeOver(), parent.isEnabled, !parent.isReadOnly {
        let end = parent.dictated.map { NSMaxRange($0.range) }
        parent.dictated = nil
        show(parent.text, caret: end)
        view.isEditable = true
        return false
      }
      return true
    }

    func focusChanged(_ focused: Bool) {
      if parent.focused != focused {
        DispatchQueue.main.async { self.parent.focused = focused }
      }
    }
  }
}

/// What the rest of the box asks of its text view.
@MainActor
final class ComposerField {
  fileprivate(set) weak var view: MessageTextView?

  /// Fills the box as if the text had been typed.
  func fill(_ text: String, caret: Int) { view?.coordinator?.fill(text, caret: caret) }

  /// Takes the keyboard, with the caret at that place in the message or at its end.
  func focus(at position: Int? = nil) {
    guard let view, !MessageTextView.locked else { return }
    view.window?.makeFirstResponder(view)
    let end = view.raw.utf16.count
    view.setSelectedRange(NSRange(location: view.index(ofRaw: min(position ?? end, end)), length: 0))
    view.scrollRangeToVisible(view.selectedRange())
  }

  var isFocused: Bool { view.map { $0.window?.firstResponder === $0 } ?? false }

  /// Where new text goes, if the person is in the box.
  var caret: Int? { isFocused ? view.map { NSMaxRange($0.rawSelection) } : nil }
}

final class MessageTextView: NSTextView {
  weak var coordinator: ComposerTextView.Coordinator? {
    didSet { coordinator?.parent.field.view = self }
  }

  /// Set while a search box, sheet, menu or panel covers the page. The message box then
  /// refuses the keyboard, so nothing typed for what is in front can land in a draft.
  static var locked = false

  override var acceptsFirstResponder: Bool { !Self.locked && super.acceptsFirstResponder }

  // MARK: The message behind the marks

  /// The message, with what each mark stands for.
  var raw: String { raw(in: NSRange(location: 0, length: (string as NSString).length)) }

  func raw(in range: NSRange) -> String {
    guard let storage = textStorage, storage.length > 0 else { return "" }
    var out = ""
    var plain = true
    storage.enumerateAttribute(.attachment, in: range) { value, part, _ in
      if let mark = value as? MentionMark {
        out += mark.raw
        plain = false
      } else {
        out += (storage.string as NSString).substring(with: part)
      }
    }
    return plain ? (storage.string as NSString).substring(with: range) : out
  }

  /// What the marks stand for, in order.
  var marks: [String] {
    var found: [String] = []
    guard let storage = textStorage else { return found }
    storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) {
      value, _, _ in
      if let mark = value as? MentionMark, !mark.raw.isEmpty { found.append(mark.raw) }
    }
    return found
  }

  private func rawIndex(_ index: Int) -> Int {
    raw(in: NSRange(location: 0, length: min(index, (string as NSString).length))).utf16.count
  }

  func index(ofRaw position: Int) -> Int {
    guard let storage = textStorage else { return 0 }
    var left = position
    var result = storage.length
    storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) {
      value, part, stop in
      if let mark = value as? MentionMark {
        let length = mark.raw.utf16.count
        // Inside of a mark counts as after it.
        if left <= 0 && length > 0 {
          result = part.location
          stop.pointee = true
        } else {
          left -= length
        }
      } else if left <= part.length {
        result = part.location + max(0, left)
        stop.pointee = true
      } else {
        left -= part.length
      }
    }
    return result
  }

  var rawSelection: NSRange {
    let selected = selectedRange()
    let start = rawIndex(selected.location)
    return NSRange(location: start, length: raw(in: selected).utf16.count)
  }

  /// Nil while something is selected.
  var rawCaret: Int? { selectedRange().length == 0 ? rawIndex(selectedRange().location) : nil }

  override func accessibilityValue() -> String? { raw }

  // MARK: What it says while there is nothing to read

  struct Hints: Equatable {
    var placeholder = ""
    var ghost: String?
    var color = NSColor.clear
    var font = NSFont.systemFont(ofSize: 15)
    var listening = false
  }

  /// The text view draws these itself: text laid over it from outside is drawn again whenever
  /// the box moves.
  var hints = Hints() {
    didSet { if hints != oldValue { needsDisplay = true } }
  }
  private var showsPlaceholder = true

  private var hintAttributes: [NSAttributedString.Key: Any] {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineSpacing = 3
    return [.font: hints.font, .foregroundColor: hints.color, .paragraphStyle: paragraph]
  }

  private func placeholderSize(_ width: CGFloat) -> CGFloat {
    (hints.placeholder as NSString).boundingRect(
      with: NSSize(width: width, height: .greatestFiniteMagnitude),
      options: [.usesLineFragmentOrigin], attributes: hintAttributes
    ).height
  }

  var placeholderHeight: CGFloat {
    guard !hints.placeholder.isEmpty, let width = textContainer?.size.width, width > 40 else {
      return 0
    }
    return placeholderSize(width)
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard !hasMarkedText() else { return }
    let origin = textContainerOrigin
    let width = textContainer?.size.width ?? bounds.width
    if string.isEmpty {
      (hints.placeholder as NSString).draw(
        with: NSRect(
          x: origin.x, y: origin.y, width: width, height: bounds.height - origin.y),
        options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], attributes: hintAttributes)
    } else if let ghost = hints.ghost, let layout = layoutManager, let container = textContainer {
      let last = layout.glyphRange(
        forCharacterRange: NSRange(location: (string as NSString).length - 1, length: 1),
        actualCharacterRange: nil)
      let end = layout.boundingRect(forGlyphRange: last, in: container)
      let x = origin.x + end.maxX + 1
      (ghost as NSString).draw(
        with: NSRect(x: x, y: origin.y + end.minY, width: origin.x + width - x, height: end.height),
        options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], attributes: hintAttributes)
    }
  }

  override func didChangeText() {
    super.didChangeText()
    // It comes and goes with the first and last character.
    if showsPlaceholder != string.isEmpty {
      showsPlaceholder = string.isEmpty
      needsDisplay = true
    }
  }

  /// The caret where dictated words are arriving. The text itself has none then.
  private var listeningCaret: NSTextInsertionIndicator?

  func placeListeningCaret(_ index: Int?) {
    guard let index, hints.listening, let layout = layoutManager, let container = textContainer
    else {
      listeningCaret?.removeFromSuperview()
      listeningCaret = nil
      return
    }
    layout.ensureLayout(for: container)
    // Before the note that stands in for the words, or after the words themselves.
    let glyph = layout.glyphIndexForCharacter(at: max(0, index - 1))
    var line = layout.boundingRect(
      forGlyphRange: NSRange(location: glyph, length: index > 0 ? 1 : 0), in: container)
    if index == 0 { line = NSRect(x: 0, y: 0, width: 0, height: hints.font.boundingRectForFont.height) }
    let caret = listeningCaret ?? NSTextInsertionIndicator(frame: .zero)
    let height = ceil(hints.font.ascender - hints.font.descender)
    caret.frame = NSRect(
      x: textContainerOrigin.x + (index > 0 ? line.maxX : 0), y: textContainerOrigin.y + line.minY,
      width: 1, height: height)
    caret.color = insertionPointColor ?? .labelColor
    caret.displayMode = .automatic
    if caret.superview == nil { addSubview(caret) }
    listeningCaret = caret
  }

  // MARK: Keyboard

  /// It was asked to take the keyboard before it was in the window.
  private var waitsForWindow = false

  func takeKeyboard() {
    waitsForWindow = window == nil
    window?.makeFirstResponder(self)
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    guard waitsForWindow, window != nil else { return }
    // The window is still putting its views in place.
    DispatchQueue.main.async { [weak self] in self?.takeKeyboard() }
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

  /// The key being handled. An input method can turn it into a command of its own.
  private(set) var pressed: NSEvent?

  override func keyDown(with event: NSEvent) {
    if coordinator?.fixedKey(event) == true { return }
    pressed = event
    super.keyDown(with: event)
    pressed = nil
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard window?.firstResponder === self, event.type == .keyDown, !hasMarkedText() else {
      return super.performKeyEquivalent(with: event)
    }
    let held = event.modifierFlags.intersection([.command, .shift, .option, .control])
    // Command-Return queues the message for the next turn.
    if event.keyCode == 36, held == .command,
      coordinator?.parent.onKey(.enter(command: true, again: event.isARepeat)) == true
    {
      return true
    }
    // With Shift, even a long paste stays in the message.
    if held == [.command, .shift], event.charactersIgnoringModifiers?.lowercased() == "v" {
      pasteAsPlainText(nil)
      return true
    }
    return super.performKeyEquivalent(with: event)
  }

  override func deleteBackward(_ sender: Any?) {
    if !hasMarkedText(), let range = coordinator?.markToDelete(backward: true) {
      insertText("", replacementRange: range)
    } else {
      super.deleteBackward(sender)
    }
  }

  override func deleteForward(_ sender: Any?) {
    if !hasMarkedText(), let range = coordinator?.markToDelete(backward: false) {
      insertText("", replacementRange: range)
    } else {
      super.deleteForward(sender)
    }
  }

  @objc func undo(_ sender: Any?) { coordinator?.step(back: true) }
  @objc func redo(_ sender: Any?) { coordinator?.step(back: false) }

  override func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool {
    switch item.action {
    case #selector(undo(_:)): isEditable && coordinator?.history.canUndo == true
    case #selector(redo(_:)): isEditable && coordinator?.history.canRedo == true
    case #selector(paste(_:)) where takesFiles && !PickedFile.on(.general).isEmpty: true
    default: super.validateUserInterfaceItem(item)
    }
  }

  override func setFrameSize(_ newSize: NSSize) {
    let widthChanged = abs(newSize.width - frame.width) > 0.5
    super.setFrameSize(newSize)
    if widthChanged { DispatchQueue.main.async { [weak self] in self?.coordinator?.measure() } }
  }

  // MARK: Copy, paste and drop

  private var files: ChatFiles? { coordinator?.parent.files }
  private var takesFiles: Bool { isEditable && files?.accepts == true }

  /// Copies the message, not its marks.
  override func copy(_ sender: Any?) {
    let text = raw(in: selectedRange())
    guard !text.isEmpty else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }

  override func cut(_ sender: Any?) {
    guard isEditable, selectedRange().length > 0 else { return }
    copy(sender)
    insertText("", replacementRange: selectedRange())
  }

  /// What is dragged out of the box, or asked for by a service.
  override func writeSelection(to board: NSPasteboard, types: [NSPasteboard.PasteboardType]) -> Bool
  {
    board.clearContents()
    return board.setString(raw(in: selectedRange()), forType: .string)
  }

  /// Files are attached, and so is a text too long to read in a message. The rest is pasted as
  /// plain text, whatever the clipboard holds.
  override func paste(_ sender: Any?) { paste(from: .general, whole: false) }

  override func pasteAsPlainText(_ sender: Any?) { paste(from: .general, whole: true) }

  func paste(from board: NSPasteboard, whole: Bool) {
    guard isEditable else { return }
    if takesFiles, let files {
      let picked = PickedFile.on(board)
      if !picked.isEmpty { return files.add(picked) }
      if !whole, let long = board.string(forType: .string).flatMap(FileReading.longPaste),
        // Steering and queueing stay usable while files cannot be sent, unless the message
        // would cut the text short.
        !files.restricted || raw.utf16.count + long.utf16.count > ComposerTextView.maxLength
      {
        return files.addText(long)
      }
    }
    guard let text = board.string(forType: .string) else { return }
    let range = selectedRange()
    let kept = coordinator?.fitting(FileReading.lines(text), replacing: range) ?? ""
    if !kept.isEmpty { insertText(kept, replacementRange: range) }
  }

  override var acceptableDragTypes: [NSPasteboard.PasteboardType] {
    [.string, .fileURL, .png, .tiff]
  }

  /// What is held over the text is held over the page, which says where it goes.
  private func holdsFiles(_ drag: NSDraggingInfo) -> Bool {
    !PickedFile.on(drag.draggingPasteboard).isEmpty
  }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    guard holdsFiles(sender) else { return super.draggingEntered(sender) }
    guard takesFiles else { return [] }
    files?.dropping = true
    return .copy
  }

  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
    guard holdsFiles(sender) else { return super.draggingUpdated(sender) }
    return takesFiles ? .copy : []
  }

  override func draggingExited(_ sender: NSDraggingInfo?) {
    files?.dropping = false
    super.draggingExited(sender)
  }

  override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
    holdsFiles(sender) ? takesFiles : super.prepareForDragOperation(sender)
  }

  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    let picked = PickedFile.on(sender.draggingPasteboard)
    guard !picked.isEmpty else { return super.performDragOperation(sender) }
    files?.dropping = false
    guard takesFiles else { return false }
    files?.add(picked)
    return true
  }

  override func concludeDragOperation(_ sender: NSDraggingInfo?) {
    if let sender, holdsFiles(sender) { return }
    super.concludeDragOperation(sender)
  }

  // MARK: Typing anywhere

  private static var strayKeys: Any?
  private static var lastPress: CGFloat?

  /// Typing while nothing else takes it goes to the end of the message box, first character
  /// included. Follows the web app's `use-stray-typing.ts`.
  static func takeStrayTyping() {
    guard strayKeys == nil else { return }
    strayKeys = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown]) { event in
      MainActor.assumeIsolated {
        if event.type == .leftMouseDown {
          lastPress = event.locationInWindow.x
        } else if let box = boxForStray(event) {
          box.coordinator?.parent.field.focus()
        }
      }
      // The key itself lands wherever the keyboard now is.
      return event
    }
  }

  private static func boxForStray(_ event: NSEvent) -> MessageTextView? {
    guard !locked, let window = event.window, window.styleMask.contains(.fullSizeContentView),
      event.modifierFlags.intersection([.command, .control]).isEmpty,
      // Named keys and Space do something of their own on a page.
      let typed = event.characters?.unicodeScalars.first, typed.value > 32, typed.value != 127,
      !(0xf700...0xf8ff).contains(typed.value)
    else { return nil }
    if let text = window.firstResponder as? NSTextView, text.isEditable || text is MessageTextView {
      return nil
    }
    var boxes: [MessageTextView] = []
    func walk(_ view: NSView) {
      if view.isHidden { return }
      if let box = view as? MessageTextView {
        if box.isEditable { boxes.append(box) }
      } else {
        for child in view.subviews { walk(child) }
      }
    }
    if let content = window.contentView { walk(content) }
    // The side panel has a box of its own, meant by whoever last clicked in the panel.
    func frame(_ box: MessageTextView) -> NSRect {
      let scroll = box.enclosingScrollView ?? box
      return scroll.convert(scroll.bounds, to: nil)
    }
    let ordered = boxes.sorted { frame($0).minX < frame($1).minX }
    guard let press = lastPress else { return ordered.first }
    return ordered.min { away(frame($0), press) < away(frame($1), press) }
  }

  private static func away(_ frame: NSRect, _ x: CGFloat) -> CGFloat {
    max(0, frame.minX - x, x - frame.maxX)
  }
}

extension PickedFile {
  /// The files on a clipboard or in a drag. A picture that comes with text is left alone: the
  /// text is what was copied then, as from a spreadsheet.
  @MainActor
  static func on(_ board: NSPasteboard) -> [PickedFile] {
    let urls =
      board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
      as? [URL] ?? []
    if !urls.isEmpty { return urls.map { PickedFile($0) } }
    guard board.string(forType: .string) == nil else { return [] }
    if let png = board.data(forType: .png) { return [PickedFile(name: "image.png", data: png)] }
    // Not compressed, so a picture of a whole screen would be over the limit for files.
    if let tiff = board.data(forType: .tiff) {
      let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
      return [PickedFile(name: "image.png", data: png ?? tiff)]
    }
    return []
  }
}
