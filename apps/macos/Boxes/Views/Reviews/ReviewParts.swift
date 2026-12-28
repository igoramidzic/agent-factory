import AppKit
import SwiftUI

// Small parts the Reviews and Jira pages share.

/// A link in a line of text. It goes to a place on the page, to a chat or out to the browser.
struct ReviewLink: View {
  let title: String
  /// Opens outside the app, which an arrow says.
  var out = false
  var font = Font.app(13)
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  init(_ title: String, out: Bool = false, font: Font = .app(13), action: @escaping () -> Void) {
    self.title = title
    self.out = out
    self.font = font
    self.action = action
  }

  /// Out to the browser. Only web addresses are followed.
  init(_ title: String, url: String, font: Font = .app(13)) {
    self.init(title, out: true, font: font) { openWeb(url) }
  }

  var body: some View {
    Button(action: action) {
      HStack(alignment: .firstTextBaseline, spacing: 3) {
        Text(title).underline(hovering).multilineTextAlignment(.leading)
        if out { Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .medium)) }
      }
      .font(font)
      .foregroundStyle(palette.info.color)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .pointerStyle(.link)
    .onHover { hovering = $0 }
  }
}

/// Opens an address from the server in the browser, if it is one.
@MainActor
func openWeb(_ address: String) {
  guard let url = URL(string: address), url.scheme == "https" || url.scheme == "http" else {
    return
  }
  NSWorkspace.shared.open(url)
}

/// Watches the keys pressed in the window while a view is up. `action` returns whether the key
/// was for it. An open menu, the search box and an input method that is composing go first.
struct KeyWatch: ViewModifier {
  let action: (NSEvent) -> Bool
  @Environment(AppModel.self) private var model
  @State private var keys = KeyMonitor()

  func body(content: Content) -> some View {
    keys.handle = { [model, action] event in
      if model.palette != nil || model.shortcutsOpen || model.floating.isOpen { return false }
      if (event.window?.firstResponder as? NSTextView)?.hasMarkedText() == true { return false }
      return action(event)
    }
    return content.onAppear { keys.start() }.onDisappear { keys.stop() }
  }
}

extension View {
  func watchKeys(_ action: @escaping (NSEvent) -> Bool) -> some View {
    modifier(KeyWatch(action: action))
  }
}
