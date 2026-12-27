import SwiftUI

/// The snow that is falling, kept while other pages are open so that it carries on from there.
@MainActor
final class Snowfall {
  static let shared = Snowfall()

  fileprivate var snow = Snow()
  /// Where the pointer is, and how far of its way has been stirred and scraped.
  var pointer: CGPoint? {
    didSet { reached = pointer == nil ? nil : reached ?? pointer }
  }
  private var reached: CGPoint?
  private var last: Date?

  /// Turned off, it is cleared away.
  func clear() {
    snow = Snow()
    last = nil
  }

  fileprivate func move(to now: Date, size: CGSize, box: CGRect?) {
    snow.resize(to: size)
    let seconds = min(max(0, now.timeIntervalSince(last ?? now)), 0.1)
    last = now
    guard seconds > 0 else { return }
    // Only while it moves, so snow can settle around a pointer left resting there.
    if let pointer, let from = reached, pointer != from {
      snow.stir(from: from, to: pointer, in: seconds)
      if let box { snow.scrape(from: from, to: pointer, on: box, in: seconds) }
      reached = pointer
    }
    snow.step(on: box, by: seconds)
  }
}

/// Snow behind the new chat page. Follows the web app's `components/snow.tsx`.
struct SnowView: View {
  /// The message box, where it lands.
  let box: CGRect?
  @Environment(\.palette) private var palette

  var body: some View {
    // About 30 frames a second: plenty for something this slow, at half the work.
    TimelineView(.animation(minimumInterval: 1 / 30)) { timeline in
      Canvas { context, size in
        let fall = Snowfall.shared
        fall.move(to: timeline.date, size: size, box: box)
        let color = palette.foreground.color.opacity(palette.isDark ? 0.6 : 0.2)
        var pieces = Path()
        for (at, radius) in fall.snow.flakes.map({ ($0.at, $0.radius) })
          + fall.snow.grains.map({ ($0.at, $0.radius) })
        {
          pieces.addEllipse(
            in: CGRect(x: at.x - radius, y: at.y - radius, width: radius * 2, height: radius * 2))
        }
        context.fill(pieces, with: .color(color))
        guard let box, !fall.snow.drift.isEmpty else { return }
        var pile = Path()
        pile.move(to: CGPoint(x: box.minX, y: box.minY))
        for (index, depth) in fall.snow.drift.enumerated() {
          pile.addLine(
            to: CGPoint(
              x: min(box.maxX, box.minX + (Double(index) + 0.5) * Snow.step), y: box.minY - depth))
        }
        pile.addLine(to: CGPoint(x: box.maxX, y: box.minY))
        context.fill(pile, with: .color(color))
      }
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/// Where snow lands: the message box of the page.
struct SnowLedge: PreferenceKey {
  static let defaultValue: Anchor<CGRect>? = nil
  static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
    value = value ?? nextValue()
  }
}

extension View {
  /// Snow behind the page, which its message box catches and the pointer blows about.
  func snow(_ falls: Bool) -> some View {
    backgroundPreferenceValue(SnowLedge.self) { ledge in
      if falls {
        GeometryReader { page in SnowView(box: ledge.map { page[$0] }) }
      }
    }
    .onContinuousHover { phase in
      if case .active(let point) = phase {
        Snowfall.shared.pointer = point
      } else {
        Snowfall.shared.pointer = nil
      }
    }
  }
}

/// Turns the snow on and off.
struct SnowButton: View {
  @Binding var snowing: Bool
  @Environment(\.palette) private var palette

  var body: some View {
    Button {
      Snowfall.shared.clear()
      snowing.toggle()
    } label: {
      Image(systemName: "snowflake").font(.system(size: 13))
    }
    .buttonStyle(.icon(size: 28))
    .foregroundStyle((snowing ? palette.foreground : palette.mutedForeground).color)
    .help(snowing ? "Turn snow off" : "Turn snow on")
    .accessibilityLabel("Snow")
    .accessibilityAddTraits(snowing ? .isSelected : [])
  }
}
