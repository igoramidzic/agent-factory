import AppKit
import SwiftUI

// Small parts the Reviews and Jira pages share.

/// Lays its children in a row that goes on in the next line where they do not fit.
struct ReviewFlow: SwiftUI.Layout {
  var spacing: CGFloat = 8
  var lineSpacing: CGFloat = 8

  private struct Line {
    var items: [(index: Int, size: CGSize)] = []
    var width: CGFloat = 0
    var height: CGFloat = 0
  }

  private func lines(_ subviews: Subviews, width: CGFloat) -> [Line] {
    var lines = [Line()]
    for (index, subview) in subviews.enumerated() {
      var size = subview.sizeThatFits(.unspecified)
      if size.width > width {
        size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
      }
      let gap = lines[lines.count - 1].items.isEmpty ? 0 : spacing
      if gap > 0, lines[lines.count - 1].width + gap + size.width > width { lines.append(Line()) }
      let last = lines.count - 1
      lines[last].width += (lines[last].items.isEmpty ? 0 : spacing) + size.width
      lines[last].height = max(lines[last].height, size.height)
      lines[last].items.append((index, size))
    }
    return lines
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let lines = lines(subviews, width: proposal.width ?? .infinity)
    return CGSize(
      width: lines.map(\.width).max() ?? 0,
      height: lines.reduce(0) { $0 + $1.height } + lineSpacing * CGFloat(lines.count - 1))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var y = bounds.minY
    for line in lines(subviews, width: bounds.width) {
      var x = bounds.minX
      for item in line.items {
        subviews[item.index].place(
          at: CGPoint(x: x, y: y + (line.height - item.size.height) / 2),
          proposal: ProposedViewSize(item.size))
        x += item.size.width + spacing
      }
      y += line.height + lineSpacing
    }
  }
}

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
  /// Also while a popover is open, for the popover's own keys.
  var inFloating = false
  @Environment(AppModel.self) private var model
  @State private var watcher = Watcher()

  @MainActor
  final class Watcher {
    var action: (NSEvent) -> Bool = { _ in false }
    private var monitor: Any?

    func start() {
      guard monitor == nil else { return }
      monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
        MainActor.assumeIsolated { self?.action(event) == true } ? nil : event
      }
    }

    func stop() {
      if let monitor { NSEvent.removeMonitor(monitor) }
      monitor = nil
    }
  }

  func body(content: Content) -> some View {
    watcher.action = { event in
      if model.palette != nil || model.shortcutsOpen { return false }
      if !inFloating && model.floating.isOpen { return false }
      if (event.window?.firstResponder as? NSTextView)?.hasMarkedText() == true { return false }
      return action(event)
    }
    return content.onAppear { watcher.start() }.onDisappear { watcher.stop() }
  }
}

extension View {
  func watchKeys(inFloating: Bool = false, _ action: @escaping (NSEvent) -> Bool) -> some View {
    modifier(KeyWatch(action: action, inFloating: inFloating))
  }
}
