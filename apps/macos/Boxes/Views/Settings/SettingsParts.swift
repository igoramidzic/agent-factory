import SwiftUI

/// Something to know before going on, in a box. The web app's alert.
struct NoteBox<Content: View>: View {
  var destructive = false
  @ViewBuilder var content: () -> Content
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 10) { content() }
      .font(.app(13))
      .lineSpacing(2)
      .foregroundStyle((destructive ? palette.negative : palette.mutedForeground).color)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 10)
      .padding(.vertical, 8)
      .background(palette.card.color, ignoresSafeAreaEdges: [])
      .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }
}

extension NoteBox where Content == Text {
  init(_ message: String, destructive: Bool = false) {
    self.init(destructive: destructive) { Text(message) }
  }
}

/// What went wrong with something just done, in the colour for it.
struct FailureText: View {
  let message: String
  @Environment(\.palette) private var palette

  init(_ message: String) { self.message = message }

  var body: some View {
    Text(message)
      .foregroundStyle(palette.negative.color)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// In place of a list or page that did not load.
struct LoadFailure: View {
  let message: String
  let retry: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      FailureText(message)
      Button("Try again", action: retry).buttonStyle(.app(.outline))
    }
  }
}

/// A button's words after a spinner while what it does is under way.
struct BusyLabel: View {
  let title: String
  let busy: Bool

  init(_ title: String, busy: Bool) {
    self.title = title
    self.busy = busy
  }

  var body: some View {
    HStack(spacing: 6) {
      if busy { Spinner(size: 12) }
      Text(title)
    }
  }
}

/// The dimmed page with a box over it, for dialogs that lay out their own header and footer.
struct DialogFrame<Content: View>: View {
  let label: String
  var width: CGFloat
  /// Something is being saved, so it stays until that is over.
  var locked = false
  /// A click beside it closes it too.
  var dismissable = true
  let close: () -> Void
  /// Told how tall it can be.
  @ViewBuilder var content: (CGFloat) -> Content
  @Environment(\.palette) private var palette

  var body: some View {
    GeometryReader { geometry in
      let top = min(128, max(16, (geometry.size.height - 768) / 3))
      ZStack(alignment: .top) {
        Color.black.opacity(palette.isDark ? 0.45 : 0.2)
          .contentShape(Rectangle())
          .onTapGesture { if dismissable && !locked { close() } }
          .accessibilityHidden(true)
        content(max(120, geometry.size.height - top - 16))
          .frame(width: min(width, geometry.size.width - 32))
          .overlay(alignment: .topTrailing) {
            if !locked {
              Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
              }
              .buttonStyle(.icon(size: 28))
              .padding(8)
              .help("Close")
              .accessibilityLabel("Close")
            }
          }
          .floatingPanel(lifted: true)
          .accessibilityElement(children: .contain)
          .accessibilityLabel(label)
          .accessibilityAddTraits(.isModal)
          .padding(.top, top)
          .frame(maxWidth: .infinity)
      }
    }
    .ignoresSafeArea()
  }
}

/// Dates as the settings pages write them, after the web app's `lib/format.ts`.
enum SettingsDates {
  private static let sameYear = formatter("EEEdMMM")
  private static let otherYear = formatter("EEEdMMMyyyy")

  private static func formatter(_ template: String) -> DateFormatter {
    let formatter = DateFormatter()
    formatter.setLocalizedDateFormatFromTemplate(template)
    return formatter
  }

  /// "Today", "Yesterday", or the date.
  static func day(_ iso: String, now: Date = Date()) -> String {
    guard let day = Format.date(iso) else { return "" }
    let calendar = Calendar.current
    if calendar.isDate(day, inSameDayAs: now) { return "Today" }
    if let before = calendar.date(byAdding: .day, value: -1, to: now),
      calendar.isDate(day, inSameDayAs: before)
    {
      return "Yesterday"
    }
    let thisYear = calendar.isDate(day, equalTo: now, toGranularity: .year)
    return (thisYear ? sameYear : otherYear).string(from: day)
  }

  /// "just now", "5m ago", "3h ago", "4d ago".
  static func age(_ iso: String, now: Date) -> String {
    guard let date = Format.date(iso) else { return "?" }
    let seconds = max(0, Int(now.timeIntervalSince(date).rounded()))
    if seconds < 60 { return "just now" }
    if seconds < 3600 { return "\(seconds / 60)m ago" }
    let hours = seconds / 3600
    return hours < 48 ? "\(hours)h ago" : "\(hours / 24)d ago"
  }
}
