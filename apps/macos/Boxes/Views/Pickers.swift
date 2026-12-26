import AppKit
import SwiftUI

// The parts of a searchable list, as the web app's `components/ui/command.tsx` has them.

/// The search field across the top of a picker.
struct PickerSearch: View {
  let prompt: String
  @Binding var text: String
  var onSubmit: (() -> Void)?
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: 12))
        .foregroundStyle(palette.mutedForeground.color)
      // Takes the keyboard from the message box as soon as the popover is up.
      FocusField(text: $text, placeholder: prompt, palette: palette, onSubmit: onSubmit)
    }
    .padding(.horizontal, 12)
    .frame(height: 40)
  }
}

/// A search field in a box of its own, on a page. It does not take the keyboard by itself.
struct SearchBox: View {
  let placeholder: String
  @Binding var text: String
  @Environment(\.palette) private var palette
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: 13))
        .foregroundStyle(palette.mutedForeground.color)
      TextField(
        "", text: $text,
        prompt: Text(placeholder).foregroundStyle(palette.mutedForeground.color)
      )
      .textFieldStyle(.plain)
      .labelsHidden()
      .font(.app(14))
      .foregroundStyle(palette.foreground.color)
      .focused($focused)
      .onExitCommand { text = "" }
    }
    .padding(.horizontal, 10)
    .frame(height: 32)
    .background(
      palette.isDark ? palette.input.color.opacity(0.3) : .clear, ignoresSafeAreaEdges: []
    )
    .overlay {
      Rectangle().strokeBorder((focused ? palette.ring : palette.input).color, lineWidth: 1)
    }
    .contentShape(Rectangle())
    .onTapGesture { focused = true }
  }
}

struct PickerHeading: View {
  let title: String
  @Environment(\.palette) private var palette

  var body: some View {
    Text(title)
      .font(.app(12, .medium))
      .foregroundStyle(palette.mutedForeground.color)
      .padding(.horizontal, 12)
      .padding(.top, 8)
      .padding(.bottom, 4)
      .accessibilityAddTraits(.isHeader)
  }
}

struct PickerRow: View {
  let icon: String?
  let title: String
  var detail: String?
  /// `nil` draws no tick box: the row is a plain choice.
  var checked: Bool?
  var selected = false
  /// The keyboard is on this row.
  var lit = false
  /// Called as the pointer moves on the row, where the keyboard and the pointer share a mark.
  var onEnter: (() -> Void)?
  let action: () -> Void
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled
  @State private var hovering = false

  var body: some View {
    let marked = lit || (onEnter == nil && hovering)
    Button(action: action) {
      HStack(spacing: 8) {
        if let checked { CheckBox(checked: checked) }
        if let icon {
          Image(systemName: icon)
            .font(.system(size: 12))
            .frame(width: 16)
            .foregroundStyle(palette.mutedForeground.color)
        }
        VStack(alignment: .leading, spacing: 1) {
          Text(title)
            .font(.app(14))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.middle)
          if let detail {
            Text(detail)
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color)
              .lineLimit(1)
              .truncationMode(.tail)
          }
        }
        Spacer(minLength: 8)
        if selected {
          Image(systemName: "checkmark")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(palette.foreground.color)
        }
      }
      .padding(.horizontal, 12)
      .frame(minHeight: detail == nil ? 32 : 44)
      .background(marked && isEnabled ? palette.accent.color : .clear, ignoresSafeAreaEdges: [])
      .opacity(isEnabled ? 1 : 0.5)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .onContinuousHover { phase in
      if case .active = phase, isEnabled { onEnter?() }
    }
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

/// Which row of a list the keyboard is on. Nothing is until the arrow keys or the pointer move,
/// or a search finds something, which marks the top match so that Return picks it.
struct PickerMark: Equatable {
  private(set) var id: String?
  /// It got there by keyboard, so it has to be scrolled to.
  private(set) var byKeyboard = false
  /// Where the pointer was at the last key. Rows that move under a resting pointer are not
  /// pointed at, so they never take the mark from what the keyboard chose.
  private var resting = NSEvent.mouseLocation

  init() {}

  func isOn(_ id: String) -> Bool { self.id == id }

  mutating func point(at id: String) {
    guard NSEvent.mouseLocation != resting else { return }
    resting = NSPoint(x: CGFloat.infinity, y: 0)
    self.id = id
    byKeyboard = false
  }

  mutating func clear() { key(on: nil) }

  private mutating func key(on id: String?) {
    self.id = id
    byKeyboard = true
    resting = NSEvent.mouseLocation
  }

  /// Moves over the rows, round from one end to the other.
  mutating func step(_ offset: Int, over ids: [String]) {
    guard !ids.isEmpty else { return clear() }
    let at = id.flatMap { ids.firstIndex(of: $0) } ?? (offset > 0 ? -1 : ids.count)
    key(on: ids[(at + offset + ids.count) % ids.count])
  }

  /// What was typed changed what is listed.
  mutating func searched(_ search: String, _ results: [String]) {
    let blank = search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    key(on: blank ? nil : results.first)
  }
}

/// The plain keys that work a list, while the text field above it keeps the keyboard.
enum PickerKey: Equatable {
  case up, down, left, `return`, space, escape
  /// Return with Command held.
  case confirm

  init?(_ event: NSEvent) {
    let held = event.modifierFlags.intersection([.command, .control, .option, .shift])
    if held == .command, event.keyCode == 36 || event.keyCode == 76 {
      self = .confirm
      return
    }
    guard held.isEmpty else { return nil }
    switch event.keyCode {
    case 125: self = .down
    case 126: self = .up
    case 123: self = .left
    case 36, 76: self = .return
    case 49: self = .space
    case 53: self = .escape
    default: return nil
    }
  }
}

extension View {
  /// Offers the keys that work a list or a dialog to `take` before anything in the window gets
  /// them, for as long as this view is there. `take` says whether the key was for it.
  func onPickerKey(_ take: @escaping (PickerKey) -> Bool) -> some View {
    modifier(PickerKeys(take: take))
  }
}

private struct PickerKeys: ViewModifier {
  let take: (PickerKey) -> Bool
  @State private var catcher = Catcher()

  @MainActor
  final class Catcher {
    var take: (PickerKey) -> Bool = { _ in false }
    private var monitor: Any?

    func install() {
      guard monitor == nil else { return }
      monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
        let taken = MainActor.assumeIsolated {
          guard let self, let key = PickerKey(event) else { return false }
          // A key that is still composing a character belongs to the text field.
          if (event.window?.firstResponder as? NSTextView)?.hasMarkedText() == true {
            return false
          }
          return self.take(key)
        }
        return taken ? nil : event
      }
    }

    func remove() {
      if let monitor { NSEvent.removeMonitor(monitor) }
      monitor = nil
    }
  }

  func body(content: Content) -> some View {
    // The newest closure, since what it reads of its view would otherwise go stale.
    catcher.take = take
    return content
      .onAppear { catcher.install() }
      .onDisappear { catcher.remove() }
  }
}
