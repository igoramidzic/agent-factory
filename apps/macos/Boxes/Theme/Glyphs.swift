import SwiftUI

// Marks drawn from the web app's own SVGs, so both apps show the same ones.

/// The outline of an SVG `path`, read from its `d`.
enum SVGPath {
  nonisolated(unsafe) private static var cache: [String: Path] = [:]

  static func path(_ d: String) -> Path {
    if let known = cache[d] { return known }
    var reader = Reader(d)
    let path = reader.read()
    cache[d] = path
    return path
  }

  private struct Reader {
    let text: [UInt8]
    var at = 0

    init(_ d: String) { text = Array(d.utf8) }

    mutating func skip() {
      while at < text.count, text[at] == 32 || text[at] == 44 || text[at] == 10 { at += 1 }
    }

    /// The next number, or nil at a command or the end. Numbers may touch: "3.4-1.5.2".
    mutating func number() -> Double? {
      skip()
      let start = at
      var dot = false
      while at < text.count {
        let c = text[at]
        if c == 45 || c == 43 {
          if at != start { break }
        } else if c == 46 {
          if dot { break }
          dot = true
        } else if !(48...57).contains(c) {
          break
        }
        at += 1
      }
      guard at > start else { return nil }
      return Double(String(decoding: text[start..<at], as: UTF8.self))
    }

    /// An arc's flags are one digit each and may touch what follows.
    mutating func flag() -> Bool {
      skip()
      guard at < text.count else { return false }
      defer { at += 1 }
      return text[at] == 49
    }

    mutating func read() -> Path {
      var path = Path()
      var here = CGPoint.zero
      var start = CGPoint.zero
      /// The last curve's second control point, which a smooth curve mirrors.
      var control: CGPoint?
      var command: UInt8 = 0
      while true {
        skip()
        guard at < text.count else { break }
        let c = text[at]
        if (65...90).contains(c) || (97...122).contains(c) {
          command = c
          at += 1
        }
        let relative = command >= 97
        func point(_ x: Double, _ y: Double) -> CGPoint {
          relative ? CGPoint(x: here.x + x, y: here.y + y) : CGPoint(x: x, y: y)
        }
        var next: CGPoint?
        switch Character(UnicodeScalar(command)).lowercased() {
        case "m":
          guard let x = number(), let y = number() else { return path }
          here = point(x, y)
          start = here
          path.move(to: here)
          // What follows without a command is a line.
          command = relative ? 108 : 76
        case "l":
          guard let x = number(), let y = number() else { return path }
          here = point(x, y)
          path.addLine(to: here)
        case "h":
          guard let x = number() else { return path }
          here = CGPoint(x: relative ? here.x + x : x, y: here.y)
          path.addLine(to: here)
        case "v":
          guard let y = number() else { return path }
          here = CGPoint(x: here.x, y: relative ? here.y + y : y)
          path.addLine(to: here)
        case "c":
          guard let a = number(), let b = number(), let c = number(), let d = number(),
            let x = number(), let y = number()
          else { return path }
          let second = point(c, d)
          let end = point(x, y)
          path.addCurve(to: end, control1: point(a, b), control2: second)
          next = second
          here = end
        case "s":
          guard let c = number(), let d = number(), let x = number(), let y = number() else {
            return path
          }
          let first =
            control.map { CGPoint(x: 2 * here.x - $0.x, y: 2 * here.y - $0.y) } ?? here
          let second = point(c, d)
          let end = point(x, y)
          path.addCurve(to: end, control1: first, control2: second)
          next = second
          here = end
        case "a":
          guard let rx = number(), let ry = number(), let turn = number() else { return path }
          let large = flag()
          let sweep = flag()
          guard let x = number(), let y = number() else { return path }
          let end = point(x, y)
          Self.arc(&path, from: here, to: end, rx: rx, ry: ry, turn: turn, large, sweep)
          here = end
        case "z":
          path.closeSubpath()
          here = start
        default:
          return path
        }
        control = next
      }
      return path
    }

    /// An SVG arc by its ends, drawn as cubic curves of at most a quarter turn.
    private static func arc(
      _ path: inout Path, from: CGPoint, to: CGPoint, rx: Double, ry: Double, turn: Double,
      _ large: Bool, _ sweep: Bool
    ) {
      guard from != to, rx > 0, ry > 0 else { return path.addLine(to: to) }
      let phi = turn * .pi / 180
      let dx = (from.x - to.x) / 2
      let dy = (from.y - to.y) / 2
      let x = cos(phi) * dx + sin(phi) * dy
      let y = -sin(phi) * dx + cos(phi) * dy
      let grow = max(1, sqrt(x * x / (rx * rx) + y * y / (ry * ry)))
      let rx = rx * grow
      let ry = ry * grow
      let part = rx * rx * y * y + ry * ry * x * x
      let scale =
        (large == sweep ? -1.0 : 1.0) * sqrt(max(0, (rx * rx * ry * ry - part) / part))
      let cx = scale * rx * y / ry
      let cy = -scale * ry * x / rx
      let center = CGPoint(
        x: cos(phi) * cx - sin(phi) * cy + (from.x + to.x) / 2,
        y: sin(phi) * cx + cos(phi) * cy + (from.y + to.y) / 2)
      let begin = atan2((y - cy) / ry, (x - cx) / rx)
      var sweepAngle = atan2((-y - cy) / ry, (-x - cx) / rx) - begin
      if sweep, sweepAngle < 0 { sweepAngle += 2 * .pi }
      if !sweep, sweepAngle > 0 { sweepAngle -= 2 * .pi }
      let pieces = max(1, Int((abs(sweepAngle) / (.pi / 2)).rounded(.up)))
      let step = sweepAngle / Double(pieces)
      let reach = 4 / 3 * tan(step / 4)
      func at(_ x: Double, _ y: Double) -> CGPoint {
        CGPoint(
          x: center.x + cos(phi) * rx * x - sin(phi) * ry * y,
          y: center.y + sin(phi) * rx * x + cos(phi) * ry * y)
      }
      for piece in 0..<pieces {
        let a = begin + Double(piece) * step
        let b = a + step
        path.addCurve(
          to: piece == pieces - 1 ? to : at(cos(b), sin(b)),
          control1: at(cos(a) - reach * sin(a), sin(a) + reach * cos(a)),
          control2: at(cos(b) + reach * sin(b), sin(b) - reach * cos(b)))
      }
    }
  }
}

extension Image {
  /// An icon by name: one of Apple's symbols, or one of the app's own. Apple has none that reads
  /// as a pull request at the size of text, so those four are lucide's, as in the web app.
  init(symbol name: String) {
    if name.hasPrefix("git.") { self.init(name) } else { self.init(systemName: name) }
  }
}

/// A filled mark in the text's colour.
private struct SVGMark: View {
  let d: String
  let box: CGFloat
  let size: CGFloat

  var body: some View {
    Canvas { context, canvas in
      context.scaleBy(x: canvas.width / box, y: canvas.height / box)
      context.fill(SVGPath.path(d), with: .foreground)
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// The logo of the place a repository or request is on: GitHub's or GitLab's, in one colour.
struct HostLogo: View {
  /// "github" or "gitlab". Anything else gets a folder.
  let provider: String?
  var size: CGFloat = 14

  private static let github =
    "M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57L9 21.07c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.08-.74.09-.73.09-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5 1 .1-.78.42-1.31.76-1.61-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.63-5.48 5.92.42.36.81 1.1.81 2.22l-.01 3.29c0 .31.2.69.82.57A12 12 0 0 0 12 .3"
  private static let gitlab =
    "m23.6 9.6-.03-.09-3.27-8.53a.85.85 0 0 0-1.62.1l-2.2 6.76H7.53L5.32 1.08a.85.85 0 0 0-1.62-.1L.43 9.51l-.03.09a6.07 6.07 0 0 0 2.01 7.01l.01.01.03.02 4.98 3.73 2.46 1.86 1.5 1.13a1.01 1.01 0 0 0 1.22 0l1.5-1.13 2.46-1.86 5.01-3.75.01-.01a6.07 6.07 0 0 0 2.01-7.01Z"

  /// The host an address is on, where it can be told.
  static func provider(of url: String?) -> String? {
    guard let host = url.flatMap(URL.init(string:))?.host()?.lowercased() else { return nil }
    if host.contains("github") { return "github" }
    return host.contains("gitlab") ? "gitlab" : nil
  }

  var body: some View {
    switch provider {
    case "github": SVGMark(d: Self.github, box: 24, size: size)
    case "gitlab": SVGMark(d: Self.gitlab, box: 24, size: size)
    default:
      Image(systemName: "folder").font(.system(size: size * 0.86)).frame(width: size, height: size)
    }
  }
}

/// Jira's mark: three tiles, in its own blues or as outlines in the text's colour.
struct JiraLogo: View {
  var size: CGFloat = 16
  var brand = false

  private static let tiles: [(d: String, color: RGB)] = [
    ("M2 17h11a3 3 0 0 1 3 3v11a7 7 0 0 1-7-7 7 7 0 0 1-7-7Z", RGB(hex: 0x1868db)),
    ("M9 9h12a3 3 0 0 1 3 3v12a7 7 0 0 1-7-7 8 8 0 0 1-8-8Z", RGB(hex: 0x0c66e4)),
    ("M16 1h12a3 3 0 0 1 3 3v12a7 7 0 0 1-7-7 8 8 0 0 1-8-8Z", RGB(hex: 0x388bff)),
  ]

  /// The logo as a picture, for the middle of a line of text.
  static let image = NSImage(size: NSSize(width: 13, height: 13), flipped: true) { bounds in
    guard let context = NSGraphicsContext.current?.cgContext else { return false }
    context.scaleBy(x: bounds.width / 32, y: bounds.height / 32)
    for tile in tiles {
      context.addPath(SVGPath.path(tile.d).cgPath)
      context.setFillColor(NSColor(tile.color.color).cgColor)
      context.fillPath()
    }
    return true
  }

  /// What its name is written in beside it.
  static func color(_ palette: Palette) -> Color {
    RGB(hex: palette.isDark ? 0x85b8ff : 0x0c66e4).color
  }

  /// The three tiles in their colours, for text that AppKit draws. On a grid of 32.
  static let marks = tiles.map { (path: SVGPath.path($0.d), color: $0.color) }

  var body: some View {
    Canvas { context, canvas in
      context.scaleBy(x: canvas.width / 32, y: canvas.height / 32)
      if brand {
        for tile in Self.tiles {
          context.fill(SVGPath.path(tile.d), with: .color(tile.color.color))
        }
      } else {
        let tile = SVGPath.path("M18 3h9a2 2 0 0 1 2 2v9a5.5 5.5 0 0 1-5.5-5.5A5.5 5.5 0 0 1 18 3Z")
        for offset in [0, 7.5, 15] {
          context.stroke(
            tile.applying(CGAffineTransform(translationX: -offset, y: offset)), with: .foreground,
            style: StrokeStyle(lineWidth: 2, lineJoin: .round))
        }
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// A sub-agent's mark: a small two-tone pattern, the same wherever that sub-agent is named. It
/// fades out and back while its sub-agent works, in step with every other mark at work.
struct AgentShape: View {
  /// The chat that started the sub-agent.
  let chat: String
  let ordinal: Int
  var working = false
  var size: CGFloat = 16
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private static let fade = 1.1

  init(chat: String, ordinal: Int, working: Bool = false, size: CGFloat = 16) {
    self.chat = chat
    self.ordinal = ordinal
    self.working = working
    self.size = size
  }

  init(_ agent: AgentRef, in chat: String, working: Bool = false, size: CGFloat = 16) {
    self.init(chat: chat, ordinal: agent.ordinal, working: working, size: size)
  }

  var body: some View {
    let shape = Agents.shape(chat: chat, ordinal: ordinal)
    Group {
      if working && !reduceMotion {
        TimelineView(.animation(minimumInterval: 1 / 30)) { context in
          let turn = context.date.timeIntervalSinceReferenceDate / Self.fade
          mark(shape).opacity(0.65 + 0.35 * cos(turn * .pi))
        }
      } else {
        mark(shape)
      }
    }
    .frame(width: size, height: size)
    .foregroundStyle(palette.agent.color)
    .accessibilityHidden(true)
  }

  private func mark(_ shape: AgentShapeName) -> some View {
    Canvas { context, canvas in
      context.scaleBy(x: canvas.width / 16, y: canvas.height / 16)
      Self.draw(shape, context)
    }
  }

  /// In a 16 by 16 box. The quiet parts are drawn at 40%.
  private static func draw(_ shape: AgentShapeName, _ context: GraphicsContext) {
    func fill(_ path: Path, soft: Bool = false) {
      var context = context
      if soft { context.opacity = 0.4 }
      context.fill(path, with: .foreground)
    }
    func stroke(_ path: Path, _ width: CGFloat, soft: Bool = false, round: Bool = false) {
      var context = context
      if soft { context.opacity = 0.4 }
      context.stroke(
        path, with: .foreground,
        style: StrokeStyle(
          lineWidth: width, lineCap: round ? .round : .butt, lineJoin: round ? .round : .miter))
    }
    func circle(_ x: Double, _ y: Double, _ r: Double) -> Path {
      Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
    }
    func rect(_ x: Double, _ y: Double, _ w: Double, _ h: Double, _ r: Double) -> Path {
      Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r)
    }
    func turned(_ path: Path, _ degrees: Double) -> Path {
      path.applying(
        CGAffineTransform(translationX: 8, y: 8).rotated(by: degrees * .pi / 180)
          .translatedBy(x: -8, y: -8))
    }
    func d(_ text: String) -> Path { SVGPath.path(text) }
    switch shape {
    case .clover:
      for (x, y) in [(5.0, 5.0), (11, 5), (5, 11), (11, 11)] { fill(circle(x, y, 3.4), soft: true) }
      fill(circle(8, 8, 2.3))
    case .lattice:
      let places = [1.0, 6.1, 11.2]
      for (row, y) in places.enumerated() {
        for (column, x) in places.enumerated() {
          fill(rect(x, y, 3.8, 3.8, 1), soft: row != column)
        }
      }
    case .compass:
      for (x, y) in [(8.0, 3.0), (13, 8), (8, 13), (3, 8)] { fill(circle(x, y, 2.5), soft: true) }
      fill(turned(rect(5.6, 5.6, 4.8, 4.8, 1), 45))
    case .rings:
      stroke(circle(8, 8, 5.6), 2.8, soft: true)
      fill(circle(8, 8, 2.3))
    case .tiles:
      fill(rect(8.6, 1.2, 6.2, 6.2, 1.7), soft: true)
      fill(rect(1.2, 8.6, 6.2, 6.2, 1.7), soft: true)
      fill(rect(1.2, 1.2, 6.2, 6.2, 1.7))
      fill(rect(8.6, 8.6, 6.2, 6.2, 1.7))
    case .bars:
      fill(rect(1.2, 4.5, 2.8, 7, 1.4), soft: true)
      fill(rect(8.4, 3.5, 2.8, 9, 1.4), soft: true)
      fill(rect(4.8, 1.5, 2.8, 13, 1.4))
      fill(rect(12, 5.5, 2.8, 5, 1.4))
    case .halves:
      fill(turned(d("M1.6 7.2A6.4 6.4 0 0 1 14.4 7.2Z"), -35), soft: true)
      fill(turned(d("M1.6 8.8A6.4 6.4 0 0 0 14.4 8.8Z"), -35))
    case .burst:
      for index in 0..<6 {
        let angle = Double(index) * .pi / 3
        fill(circle(8 + 5.3 * sin(angle), 8 - 5.3 * cos(angle), 2.1), soft: index % 2 == 1)
      }
      fill(circle(8, 8, 1.5), soft: true)
    case .petals:
      for turn in stride(from: 0.0, to: 360, by: 90) {
        fill(
          turned(d("M7.6 7.6C3.4 7.6 1.2 5.4 1.2 1.2C5.4 1.2 7.6 3.4 7.6 7.6Z"), turn),
          soft: turn == 90 || turn == 270)
      }
    case .hourglass:
      fill(circle(3, 8, 2), soft: true)
      fill(circle(13, 8, 2), soft: true)
      fill(d("M2.4 1.4H13.6L8 8Z"))
      fill(d("M2.4 14.6H13.6L8 8Z"))
    case .crescent:
      fill(d("M8.31 1.41A6.6 6.6 0 1 0 14.59 7.69A4.6 4.6 0 1 1 8.31 1.41Z"))
      fill(circle(11.2, 4.8, 3.3), soft: true)
    case .chevrons:
      stroke(d("M2.6 7.6L8 2.8L13.4 7.6"), 2.8, round: true)
      stroke(d("M2.6 13.2L8 8.4L13.4 13.2"), 2.8, soft: true, round: true)
    case .cross:
      for (x, y) in [(3.0, 3.0), (13, 3), (3, 13), (13, 13)] { fill(circle(x, y, 2), soft: true) }
      fill(d("M6.5 1.2H9.5V6.5H14.8V9.5H9.5V14.8H6.5V9.5H1.2V6.5H6.5Z"))
    case .pyramid:
      fill(d("M8 1.2L11.6 7.4H4.4Z"))
      fill(d("M4.2 8.4L7.8 14.6H0.6Z"), soft: true)
      fill(d("M11.8 8.4L15.4 14.6H8.2Z"), soft: true)
    case .cube:
      fill(d("M8 0.9L13.6 4.1L8 7.3L2.4 4.1Z"))
      fill(d("M1.8 5.3L7.4 8.5V15L1.8 11.8Z"), soft: true)
      fill(d("M14.2 5.3L8.6 8.5V15L14.2 11.8Z"), soft: true)
    case .fan:
      fill(d("M1.6 10.6A3.8 3.8 0 0 1 5.4 14.4H1.6Z"))
      stroke(d("M1.6 7A7.4 7.4 0 0 1 9 14.4"), 2.6, soft: true)
      stroke(d("M1.6 2.9A11.5 11.5 0 0 1 13.1 14.4"), 2.6)
    }
  }
}

/// Six circles in a ring that slowly turns. Every other one is quiet, and the two sets of three
/// trade places: one gathers in the middle as the other opens out.
struct ThinkingMark: View {
  var size: CGFloat = 14
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Group {
      if reduceMotion {
        ring(at: nil)
      } else {
        TimelineView(.animation(minimumInterval: 1 / 30)) { context in
          ring(at: context.date.timeIntervalSinceReferenceDate)
        }
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }

  private func ring(at time: Double?) -> some View {
    Canvas { context, canvas in
      context.scaleBy(x: canvas.width / 16, y: canvas.height / 16)
      context.translateBy(x: 8, y: 8)
      if let time {
        context.rotate(by: .degrees((time / 4.4).truncatingRemainder(dividingBy: 1) * 360))
      }
      for index in 0..<6 {
        // Half a round behind the others.
        let phase = time.map { (1 - cos(($0 / 1.1 + (index % 2 == 0 ? 0 : 1)) * .pi)) / 2 } ?? 0
        var circle = context
        circle.rotate(by: .degrees(Double(index) * 60))
        if index % 2 == 1 { circle.opacity = 0.45 }
        let radius = 1.9 * (1 - 0.2 * phase)
        let y = -6 + 3.6 * phase
        circle.fill(
          Path(ellipseIn: CGRect(x: -radius, y: y - radius, width: radius * 2, height: radius * 2)),
          with: .foreground)
      }
    }
  }
}

/// Says the agent is thinking, or what it is doing, where its next words will come.
struct Thinking: View {
  var label = "Thinking"
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) {
      ThinkingMark()
      Text(label).font(.app(14)).lineLimit(1).truncationMode(.tail).shimmer()
    }
    .foregroundStyle(palette.mutedForeground.color)
  }
}

/// Three dots in a circle that hop one after another: the step being worked on.
struct CurrentStepMark: View {
  var size: CGFloat = 16
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Group {
      if reduceMotion {
        mark(at: nil)
      } else {
        TimelineView(.animation(minimumInterval: 1 / 30)) { context in
          mark(at: context.date.timeIntervalSinceReferenceDate)
        }
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }

  private func mark(at time: Double?) -> some View {
    Canvas { context, canvas in
      context.scaleBy(x: canvas.width / 24, y: canvas.height / 24)
      context.stroke(
        Path(ellipseIn: CGRect(x: 2, y: 2, width: 20, height: 20)), with: .foreground, lineWidth: 2)
      for (index, x) in [7.5, 12, 16.5].enumerated() {
        var y = 12.0
        if let time {
          let phase = ((time - Double(index) * 0.18) / 1.8).truncatingRemainder(dividingBy: 1)
          let at = phase < 0 ? phase + 1 : phase
          if at < 0.4 { y -= 3.5 * sin(at / 0.4 * .pi) }
        }
        context.fill(
          Path(ellipseIn: CGRect(x: x - 1.6, y: y - 1.6, width: 3.2, height: 3.2)),
          with: .foreground)
      }
    }
  }
}
