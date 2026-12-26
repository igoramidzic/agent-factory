import SwiftUI

/// A small ring showing how full the agent's context is. It turns while earlier messages are
/// being summarised. Follows the web app's `context-meter.tsx`.
struct ContextMeter: View {
  let context: AgentContext
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var turning = false

  /// Never says 0 while something is used, nor 100 while there is room.
  static func percents(_ context: AgentContext) -> (used: String, left: String) {
    let fill = min(100, Double(context.used) / Double(max(context.limit, 1)) * 100)
    if fill > 0 && fill < 1 { return ("<1", ">99") }
    if fill > 99 && fill < 100 { return (">99", "<1") }
    let used = Int(fill.rounded())
    return (String(used), String(100 - used))
  }

  private static func count(_ tokens: Int) -> String {
    tokens.formatted(.number.locale(Locale(identifier: "en_US")))
  }

  var body: some View {
    let fill = min(1, Double(context.used) / Double(max(context.limit, 1)))
    let compacting = context.compacting == true
    let (used, left) = Self.percents(context)
    let label = "\(context.role == "author" ? "Author" : "Reviewer") context window"
    let usage =
      (context.estimated == true ? "≈ " : "") + Self.count(context.used) + " / "
      + Self.count(context.limit) + " tokens"
    HoverTip { palette in
      VStack(spacing: 4) {
        Text(label).opacity(0.75)
        Text("\(used)% used (\(left)% left)").font(.app(14, .medium))
        Text(usage)
      }
      .monospacedDigit()
      .padding(.horizontal, 6)
      .padding(.vertical, 6)
    } label: {
      ZStack {
        Circle().stroke(lineWidth: 2.4).opacity(0.2)
        Circle()
          .trim(from: 0, to: compacting ? 0.3 : fill)
          .stroke(
            fill >= 0.9 ? AnyShapeStyle(palette.warning.color) : AnyShapeStyle(.foreground),
            style: StrokeStyle(lineWidth: 2.4, lineCap: .round)
          )
          .rotationEffect(.degrees(-90))
          .rotationEffect(.degrees(turning ? 360 : 0))
          .animation(
            turning ? .linear(duration: 1).repeatForever(autoreverses: false) : .default,
            value: turning)
      }
      .frame(width: 13, height: 13)
      .animation(.easeOut(duration: 0.3), value: fill)
    }
    .accessibilityLabel("\(label), \(used)% used, \(usage)")
    .onChange(of: compacting, initial: true) { _, compacting in turning = compacting && !still }
  }
}

/// A small button that explains itself in a dark label above it, under the pointer or on a click.
struct HoverTip<Label: View, Tip: View>: View {
  var width: CGFloat?
  @ViewBuilder var tip: (Palette) -> Tip
  @ViewBuilder var label: () -> Label
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var open = false
  @State private var middle: CGFloat = 0
  @State private var size = CGSize.zero

  var body: some View {
    Button {
      open = true
    } label: {
      label()
        .foregroundStyle((open ? palette.foreground : palette.mutedForeground).color)
        .frame(width: 28, height: 28)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { open = $0 }
    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(Floating.space)).midX } action: {
      middle = $0
    }
    .overlay(alignment: .top) {
      if open {
        tip(palette)
          .font(.app(13))
          .multilineTextAlignment(.center)
          .foregroundStyle(palette.background.color)
          .frame(width: width)
          .fixedSize()
          .padding(.horizontal, 10)
          .padding(.vertical, 6)
          .background(palette.foreground.color, ignoresSafeAreaEdges: [])
          .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
          // Kept inside the window.
          .offset(x: min(0, model.windowWidth - 10 - (middle + size.width / 2)), y: -4)
          // Without a height of its own, all of it is above the button.
          .frame(height: 0, alignment: .bottom)
          .allowsHitTesting(false)
          .transition(.opacity)
      }
    }
    .zIndex(open ? 1 : 0)
    .animation(.easeOut(duration: 0.1), value: open)
  }
}
