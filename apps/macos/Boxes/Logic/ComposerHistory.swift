import Foundation

/// What can be undone in a message box. The text view's own undo knows only what it holds, and
/// a named file is one mark there but a whole path in the message. This keeps the message itself.
/// Follows the web app's `hooks/use-composer-history.ts`.
struct ComposerHistory {
  struct Snapshot: Equatable {
    var text = ""
    /// In UTF-16, as text views count.
    var caret = 0
  }

  private enum Kind {
    case typing
    case deleting
  }

  private(set) var current = Snapshot()
  private var undos: [Snapshot] = []
  private var redos: [Snapshot] = []
  /// What the last edit was, while the next one like it still belongs to the same step.
  private var kind: Kind?
  private var dictating = false

  var canUndo: Bool { !undos.isEmpty }
  var canRedo: Bool { !redos.isEmpty }

  /// A different text came from elsewhere: it was sent, cleared or loaded.
  mutating func reset(_ text: String, caret: Int) {
    self = ComposerHistory()
    current = Snapshot(text: text, caret: caret)
  }

  /// The caret moved without an edit, which ends the step.
  mutating func moved(to caret: Int) {
    guard caret != current.caret else { return }
    current.caret = caret
    kind = nil
  }

  mutating func record(_ text: String, caret: Int) {
    guard text != current.text else {
      current.caret = caret
      return
    }
    let grown = text.utf16.count - current.text.utf16.count
    var next: Kind?
    if grown == 1, caret == current.caret + 1 {
      let typed = (text as NSString).substring(with: NSRange(location: caret - 1, length: 1))
      if typed != "\n" { next = .typing }
    } else if grown == -1, caret == current.caret - 1 {
      next = .deleting
    }
    if next == nil || next != kind { push() }
    redos = []
    kind = next
    current = Snapshot(text: text, caret: caret)
    dictating = false
  }

  /// All that is dictated in one go is undone in one step.
  mutating func dictated(_ text: String, caret: Int) {
    guard text != current.text else { return }
    if !dictating { push() }
    dictating = true
    redos = []
    kind = nil
    current = Snapshot(text: text, caret: caret)
  }

  mutating func endDictation() { dictating = false }

  private mutating func push() {
    undos.append(current)
    if undos.count > 100 { undos.removeFirst() }
  }

  mutating func undo() -> Snapshot? {
    guard let next = undos.popLast() else { return nil }
    redos.append(current)
    return go(to: next)
  }

  mutating func redo() -> Snapshot? {
    guard let next = redos.popLast() else { return nil }
    undos.append(current)
    return go(to: next)
  }

  private mutating func go(to next: Snapshot) -> Snapshot {
    kind = nil
    dictating = false
    current = next
    return next
  }
}
