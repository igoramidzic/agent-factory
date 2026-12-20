import SwiftUI

extension Palette {
  /// The foreground at a low opacity: hover and selected fills, like `foreground/6%` on the web.
  func tint(_ opacity: Double) -> Color { foreground.color.opacity(opacity) }
}

enum ButtonKind {
  case primary
  case outline
  case secondary
  case ghost
  case destructive
}

/// The web app's square buttons. `square` makes an icon button as wide as it is tall.
struct AppButtonStyle: ButtonStyle {
  var kind: ButtonKind = .ghost
  var height: CGFloat = 32
  var padding: CGFloat = 10
  var square = false
  var fontSize: CGFloat = 14

  func makeBody(configuration: Configuration) -> some View {
    AppButtonBody(configuration: configuration, style: self)
  }
}

private struct AppButtonBody: View {
  let configuration: ButtonStyleConfiguration
  let style: AppButtonStyle
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled
  @State private var hovering = false

  private var foreground: Color {
    switch style.kind {
    case .primary: palette.primaryForeground.color
    case .destructive: palette.negative.color
    case .ghost: hovering ? palette.foreground.color : palette.foreground.color.opacity(0.85)
    default: palette.foreground.color
    }
  }

  private var background: Color {
    switch style.kind {
    case .primary: palette.primary.color.opacity(hovering ? 0.8 : 1)
    case .outline:
      if palette.isDark { palette.input.color.opacity(hovering ? 0.6 : 0.3) } else {
        hovering ? palette.muted.color : palette.background.color
      }
    case .secondary: palette.muted.mix(palette.foreground, hovering ? 0.05 : 0).color
    case .ghost: hovering ? palette.muted.color.opacity(palette.isDark ? 0.5 : 1) : .clear
    case .destructive: palette.negative.color.opacity(hovering ? 0.2 : 0.1)
    }
  }

  var body: some View {
    configuration.label
      .font(.app(style.fontSize, .medium))
      .lineLimit(1)
      .foregroundStyle(foreground)
      .padding(.horizontal, style.square ? 0 : style.padding)
      .frame(width: style.square ? style.height : nil, height: style.height)
      .background(background, ignoresSafeAreaEdges: [])
      .overlay {
        if style.kind == .outline {
          Rectangle().strokeBorder(
            (palette.isDark ? palette.input : palette.border).color, lineWidth: 1)
        }
      }
      .opacity(isEnabled ? 1 : 0.5)
      .contentShape(Rectangle())
      .offset(y: configuration.isPressed ? 1 : 0)
      .onHover { hovering = $0 }
  }
}

extension ButtonStyle where Self == AppButtonStyle {
  static func app(
    _ kind: ButtonKind = .ghost, height: CGFloat = 32, padding: CGFloat = 10, fontSize: CGFloat = 14
  ) -> AppButtonStyle {
    AppButtonStyle(kind: kind, height: height, padding: padding, fontSize: fontSize)
  }

  static func icon(_ kind: ButtonKind = .ghost, size: CGFloat = 28) -> AppButtonStyle {
    AppButtonStyle(kind: kind, height: size, square: true)
  }
}

/// A row that tints on hover and when it is the current one.
struct RowHighlight: ViewModifier {
  var current = false
  @Environment(\.palette) private var palette
  @State private var hovering = false

  func body(content: Content) -> some View {
    content
      .background(palette.tint(current ? 0.08 : hovering ? 0.06 : 0), ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
      .onHover { hovering = $0 }
  }
}

extension View {
  func rowHighlight(current: Bool = false) -> some View {
    modifier(RowHighlight(current: current))
  }

  /// The slow sweep the web app puts on whatever is in progress.
  func shimmer(_ active: Bool = true) -> some View {
    modifier(Shimmer(active: active))
  }
}

struct Kbd: View {
  let text: String
  @Environment(\.palette) private var palette

  init(_ text: String) { self.text = text }

  var body: some View {
    Text(text)
      .font(.app(12, .medium))
      .foregroundStyle(palette.mutedForeground.color)
      .padding(.horizontal, 4)
      .frame(minWidth: 20, minHeight: 20)
      .background(palette.muted.color, ignoresSafeAreaEdges: [])
  }
}

struct Hairline: View {
  var vertical = false
  @Environment(\.palette) private var palette

  var body: some View {
    Rectangle()
      .fill(palette.border.color)
      .frame(width: vertical ? 1 : nil, height: vertical ? nil : 1)
  }
}

struct Spinner: View {
  var size: CGFloat = 14
  var lineWidth: CGFloat = 1.5
  @State private var turning = false

  var body: some View {
    Circle()
      .trim(from: 0.12, to: 0.88)
      .stroke(style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
      .frame(width: size, height: size)
      .rotationEffect(.degrees(turning ? 360 : 0))
      .animation(.linear(duration: 0.9).repeatForever(autoreverses: false), value: turning)
      .onAppear { turning = true }
  }
}

private struct Shimmer: ViewModifier {
  let active: Bool
  @State private var phase: CGFloat = 0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func body(content: Content) -> some View {
    if active && !reduceMotion {
      content
        .mask {
          GeometryReader { geometry in
            let width = max(geometry.size.width, 1)
            LinearGradient(
              stops: [
                .init(color: .black.opacity(0.4), location: 0),
                .init(color: .black, location: 0.25),
                .init(color: .black.opacity(0.4), location: 0.5),
                .init(color: .black, location: 0.75),
                .init(color: .black.opacity(0.4), location: 1),
              ],
              startPoint: .leading,
              endPoint: .trailing
            )
            .frame(width: width * 2)
            .offset(x: -width + phase * width)
          }
        }
        .onAppear {
          withAnimation(.linear(duration: 1.8).repeatForever(autoreverses: false)) { phase = 1 }
        }
    } else {
      content
    }
  }
}

/// The square mark from the web app's favicon.
struct BrandMark: View {
  var size: CGFloat = 16
  @Environment(\.palette) private var palette

  var body: some View {
    Canvas { context, canvas in
      let scale = canvas.width / 16
      context.fill(
        Path(CGRect(origin: .zero, size: canvas)), with: .color(palette.primary.color))
      var path = Path()
      path.move(to: CGPoint(x: 3, y: 13))
      path.addLine(to: CGPoint(x: 3, y: 7))
      path.addLine(to: CGPoint(x: 6, y: 9))
      path.addLine(to: CGPoint(x: 6, y: 7))
      path.addLine(to: CGPoint(x: 9, y: 9))
      path.addLine(to: CGPoint(x: 9, y: 3))
      path.addLine(to: CGPoint(x: 13, y: 3))
      path.addLine(to: CGPoint(x: 13, y: 13))
      path.closeSubpath()
      context.fill(
        path.applying(CGAffineTransform(scaleX: scale, y: scale)),
        with: .color(palette.primaryForeground.color))
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// The panel easing the web app uses for anything that slides.
extension Animation {
  static let panel = Animation.timingCurve(0.22, 1, 0.36, 1, duration: 0.3)
  static let quick = Animation.easeOut(duration: 0.15)
}

/// Keeps what is inside from being laid out again on every frame while the room it is in
/// changes width, as it does when the sidebar or the side panel slides. Text drawn at a new
/// width each frame is what makes such a slide stutter. So the content takes the width it is
/// heading for at once, and then only glides: it stays centred in the room that is left, and
/// whatever does not fit yet is cut off at the edges. The width comes from what is being shown
/// and hidden, not from measuring the room, which is part-way there while it slides.
private struct Settled: ViewModifier {
  /// The width the room will have once it has stopped moving.
  let width: CGFloat

  func body(content: Content) -> some View {
    GeometryReader { geometry in
      Color.clear
        .overlay(alignment: .topLeading) {
          content
            .frame(width: width)
            .frame(maxHeight: .infinity)
            .transaction(value: width) { $0.animation = nil }
            // By whole points: at a fraction, text is fitted to the pixels and drawn again.
            .offset(x: ((geometry.size.width - width) / 2).rounded())
        }
        .clipped()
    }
  }
}

/// A width that changes by whole points. What sits beside it then moves by whole points too,
/// and text that only moves is not drawn again.
private struct WholeWidth: ViewModifier, Animatable {
  var width: CGFloat

  var animatableData: CGFloat {
    get { width }
    set { width = newValue }
  }

  func body(content: Content) -> some View {
    content.frame(width: width.rounded())
  }
}

/// A sideways shift that changes by whole points, for the same reason.
private struct WholeOffset: ViewModifier, Animatable {
  var x: CGFloat

  var animatableData: CGFloat {
    get { x }
    set { x = newValue }
  }

  func body(content: Content) -> some View {
    content.offset(x: x.rounded())
  }
}

/// Lets clicks through to a view that slides away only until it has gone. Text inside a view
/// that takes no clicks is drawn again on every frame it moves, which makes the slide stutter,
/// so the switch waits for the slide to end.
private struct Reachable: ViewModifier {
  let on: Bool
  @State private var late = true

  func body(content: Content) -> some View {
    content
      .allowsHitTesting(on || late)
      .task(id: on) {
        if on {
          late = true
        } else {
          try? await Task.sleep(nanoseconds: 340_000_000)
          if !Task.isCancelled { late = false }
        }
      }
  }
}

extension View {
  /// Takes clicks while `on`, and for the length of a slide after. See `Reachable`.
  func reachable(_ on: Bool) -> some View { modifier(Reachable(on: on)) }

  /// A sideways shift that animates in whole points. See `WholeOffset`.
  func wholeOffset(x: CGFloat) -> some View { modifier(WholeOffset(x: x)) }

  /// A fixed width that animates in whole points. See `WholeWidth`.
  func wholeWidth(_ width: CGFloat) -> some View { modifier(WholeWidth(width: width)) }

  /// Takes `width` at once and glides to where the room for it ends up. See `Settled`.
  func settled(width: CGFloat) -> some View { modifier(Settled(width: width)) }

  /// Makes this strip behave like the title bar it stands in for: drag it to move the window,
  /// double-click it to zoom or minimise, as System Settings says. Controls inside still work.
  func windowHandle() -> some View {
    contentShape(Rectangle())
      .gesture(WindowDragGesture())
      .simultaneousGesture(
        TapGesture(count: 2).onEnded {
          guard let window = NSApp.keyWindow ?? NSApp.mainWindow else { return }
          switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
          case "Minimize": window.performMiniaturize(nil)
          case "None": break
          default: window.performZoom(nil)
          }
        }
      )
      .allowsWindowActivationEvents(true)
  }
}
