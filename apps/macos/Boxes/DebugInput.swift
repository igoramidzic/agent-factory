#if DEBUG
  import AppKit

  /// Clicks and key presses sent through the application as real ones would arrive, for the
  /// self-test and for photographing menus.
  @MainActor
  enum DebugInput {
    static var window: NSWindow? {
      NSApp.windows.first { $0.isVisible && $0.canBecomeMain }
    }

    static func pause(_ seconds: Double) async {
      try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    /// `point` is measured from the window's top left corner.
    static func click(_ point: CGPoint, right: Bool = false, settle: Double = 0.5) async {
      guard let window else { return }
      let location = NSPoint(x: point.x, y: window.frame.height - point.y)
      // While another app is in front, a click only wakes the window. Text still gets the keyboard.
      if !right, !window.isKeyWindow,
        let text = window.contentView?.superview?.hitTest(location) as? NSTextView
      {
        window.makeFirstResponder(text)
      }
      let types: [NSEvent.EventType] =
        right ? [.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp]
      for type in types {
        if let event = NSEvent.mouseEvent(
          with: type, location: location, modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, eventNumber: 0, clickCount: 1,
          pressure: type == .leftMouseDown || type == .rightMouseDown ? 1 : 0)
        {
          NSApp.postEvent(event, atStart: false)
        }
        await pause(0.08)
      }
      // While the Mac is locked the app is never the active one, and a text view then takes a
      // click only to come to the front.
      if !NSApp.isActive, !right,
        let text = window.contentView?.superview?.hitTest(location) as? NSTextView
      {
        window.makeFirstResponder(text)
      }
      await pause(settle)
    }

    /// Drags with the left button. `hold` leaves it down.
    static func drag(from start: CGPoint, to end: CGPoint, hold: Bool = false) async {
      guard let window else { return }
      func post(_ type: NSEvent.EventType, _ point: CGPoint) async {
        if let event = NSEvent.mouseEvent(
          with: type, location: NSPoint(x: point.x, y: window.frame.height - point.y),
          modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
          windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
          pressure: type == .leftMouseUp ? 0 : 1)
        {
          NSApp.postEvent(event, atStart: false)
        }
        await pause(0.03)
      }
      await post(.leftMouseDown, start)
      for step in 1...12 {
        let part = Double(step) / 12
        await post(
          .leftMouseDragged,
          CGPoint(x: start.x + (end.x - start.x) * part, y: start.y + (end.y - start.y) * part))
      }
      if !hold { await post(.leftMouseUp, end) }
      await pause(0.5)
    }

    /// Types into whatever has the keyboard.
    static func type(_ text: String) async {
      (window?.firstResponder as? NSTextView)?.insertText(
        text, replacementRange: NSRange(location: NSNotFound, length: 0))
      await pause(0.4)
    }

    static func press(
      _ key: String, _ modifiers: NSEvent.ModifierFlags = [], held repeats: Int = 0,
      settle: Double = 0.35
    ) async {
      guard let window else { return }
      let downs = Array(repeating: NSEvent.EventType.keyDown, count: 1 + repeats)
      for (index, type) in (downs + [.keyUp]).enumerated() {
        if let event = NSEvent.keyEvent(
          with: type, location: .zero, modifierFlags: modifiers,
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, characters: key, charactersIgnoringModifiers: key,
          isARepeat: type == .keyDown && index > 0, keyCode: keyCodes[key] ?? 0)
        {
          NSApp.sendEvent(event)
        }
      }
      await pause(settle)
    }

    static let up = String(UnicodeScalar(NSUpArrowFunctionKey)!)
    static let down = String(UnicodeScalar(NSDownArrowFunctionKey)!)
    static let left = String(UnicodeScalar(NSLeftArrowFunctionKey)!)
    static let right = String(UnicodeScalar(NSRightArrowFunctionKey)!)
    static let escape = "\u{1b}"
    static let backspace = "\u{7f}"
    static let forwardDelete = String(UnicodeScalar(NSDeleteFunctionKey)!)
    static let arrow: NSEvent.ModifierFlags = [.function, .numericPad]

    /// Names for the keys a script can ask for.
    static let named: [String: String] = [
      "up": up, "down": down, "left": left, "right": right, "esc": escape, "return": "\r",
      "tab": "\t",
    ]

    static let keyCodes: [String: UInt16] = [
      "a": 0, "b": 11, "k": 40, "t": 17, "/": 44, "s": 1, "o": 31, "m": 46, "l": 37, "1": 18,
      "2": 19, "i": 34, "j": 38, "c": 8, "n": 45, ",": 43, "\t": 48, "x": 7, "z": 6, "q": 12,
      "\r": 36, escape: 53, up: 126, down: 125, left: 123, right: 124,
      "v": 9, backspace: 51, forwardDelete: 117,
    ]
  }
#endif
