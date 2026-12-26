import AppKit
import SwiftUI

/// A diagram the agent wrote: parts, the links between them, and requests that play through them
/// step by step. One that cannot be read says why and shows its text. Follows the web app's
/// `components/diagram.tsx`.
struct DiagramView<Fallback: View>: View {
  let title: String
  let content: String
  /// What the files it names open. The others are only named.
  var sources: [String: SourcePlace] = [:]
  @ViewBuilder var fallback: () -> Fallback
  @Environment(\.palette) private var palette

  var body: some View {
    switch Diagram.read(content) {
    case .success(let diagram):
      // Another version starts over.
      DiagramPlayer(title: title, diagram: diagram, sources: sources).id(content)
    case .failure(let problem):
      VStack(spacing: 0) {
        Text("This diagram cannot be drawn. \(problem.text).")
          .font(.app(13))
          .foregroundStyle(palette.foreground.color)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(12)
          .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
          .padding(12)
        fallback().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
  }
}

extension Diagram.Kind {
  var icon: String {
    switch self {
    case .person: "person"
    case .client: "macwindow"
    case .service: "server.rack"
    case .module: "cube"
    case .database: "cylinder"
    case .storage: "archivebox"
    case .cache: "bolt"
    case .queue: "square.3.layers.3d"
    case .job: "gearshape"
    case .external: "globe"
    }
  }

  var label: String {
    switch self {
    case .person: "Person"
    case .client: "Client"
    case .service: "Service"
    case .module: "Module"
    case .database: "Database"
    case .storage: "Storage"
    case .cache: "Cache"
    case .queue: "Queue"
    case .job: "Job"
    case .external: "External system"
    }
  }
}

// MARK: - Player

private struct DiagramPlayer: View {
  let title: String
  let diagram: Diagram
  let sources: [String: SourcePlace]
  @Environment(\.palette) private var palette
  /// The groups drawn as one box.
  @State private var folded: Set<String>
  /// The group unfolded last, to look at while nothing is in focus.
  @State private var opened: String?
  @State private var flow = 0
  /// Without a step, the whole diagram is shown.
  @State private var at: Int?
  @State private var playing = false
  @State private var selected: String?
  @State private var detailsHeight: CGFloat = 0
  @FocusState private var focused: Bool

  /// With more parts than this, a diagram starts with its groups folded, to be opened one by one.
  private static let many = 20

  init(title: String, diagram: Diagram, sources: [String: SourcePlace]) {
    self.title = title
    self.diagram = diagram
    self.sources = sources
    let groups = diagram.foldable
    let folds = diagram.parts.count > Self.many && groups.count > 1
    _folded = State(initialValue: folds ? groups : [])
  }

  private var steps: [Diagram.Step] {
    diagram.flows.indices.contains(flow) ? diagram.flows[flow].steps : []
  }
  private func focus(in drawn: DrawnDiagram) -> Diagram.Focus? {
    if let selected { return drawn.diagram.focus(on: selected) }
    return at.map { drawn.diagram.focus(on: drawn.step(steps[$0]), of: steps.map(drawn.step)) }
  }

  private struct Turn: Hashable {
    let flow: Int
    let at: Int?
    let playing: Bool
  }

  var body: some View {
    GeometryReader { geometry in
      let beside = geometry.size.width >= 896
      let layout =
        beside
        ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
      layout {
        let drawn = DrawnDiagram(diagram, folded: folded)
        DiagramCanvas(
          diagram: drawn.diagram, focus: focus(in: drawn), opened: opened, onSelect: select,
          onFold: fold, all: groups.isEmpty ? nil : (folded == groups, foldAll)
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        if selected != nil || !steps.isEmpty {
          if beside {
            Rectangle().fill(palette.input.color).frame(width: 1)
          } else {
            Rectangle().fill(palette.input.color).frame(height: 1)
          }
          details
            .frame(
              width: beside ? 319 : nil,
              height: beside ? nil : min(detailsHeight + 41, geometry.size.height * 0.45))
        }
      }
    }
    // Takes the arrow keys after a click anywhere in it.
    .contentShape(Rectangle())
    .focusable()
    .focusEffectDisabled()
    .focused($focused)
    .simultaneousGesture(TapGesture().onEnded { focused = true })
    .onKeyPress(keys: [.escape, .leftArrow, .rightArrow, .upArrow, .downArrow], action: press)
    .task(id: Turn(flow: flow, at: at, playing: playing)) {
      guard playing, let at else { return }
      try? await Task.sleep(for: steps[at].readingTime)
      guard !Task.isCancelled else { return }
      if at < steps.count - 1 { show(at + 1) } else { playing = false }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(title)
  }

  // MARK: Moving through it

  private func show(_ next: Int?) {
    selected = nil
    opened = nil
    at = next
  }

  private func go(_ next: Int?) {
    playing = false
    show(next)
    // Said once a person moves to it. Playing would talk without a pause.
    if let next {
      AccessibilityNotification.Announcement(
        "Step \(next + 1) of \(steps.count): \(steps[next].say)"
      ).post()
    }
  }

  private func forward() { go(min((at ?? -1) + 1, steps.count - 1)) }
  private func back() { go(at.flatMap { $0 > 0 ? $0 - 1 : nil }) }

  private func play() {
    if playing {
      playing = false
      return
    }
    playing = true
    show(at == nil || at == steps.count - 1 ? 0 : at)
  }

  private func select(_ id: String?) {
    playing = false
    opened = nil
    selected = selected == id ? nil : id
    // The details of a part also lead to those in folded groups.
    if let group = group(of: id) { folded.remove(group) }
  }

  // MARK: Folding

  private var groups: Set<String> { diagram.foldable }

  private func group(of part: String?) -> String? {
    part.flatMap { id in diagram.parts.first { $0.id == id }?.group }
  }

  private func fold(_ group: String) {
    if folded.remove(group) != nil {
      opened = group
      return
    }
    folded.insert(group)
    opened = nil
    // A part that is no longer to be seen has no details to show either.
    if self.group(of: selected) == group { selected = nil }
  }

  private func foldAll() {
    let unfolds = folded == groups
    folded = unfolds ? [] : groups
    opened = nil
    if !unfolds, group(of: selected) != nil { selected = nil }
  }

  private func press(_ press: KeyPress) -> KeyPress.Result {
    guard press.modifiers.isDisjoint(with: [.command, .control, .option]) else { return .ignored }
    switch press.key {
    case .escape:
      guard selected != nil else { return .ignored }
      selected = nil
    case _ where steps.isEmpty: return .ignored
    case .rightArrow, .downArrow: forward()
    default: back()
    }
    return .handled
  }

  // MARK: Beside the drawing

  @ViewBuilder
  private var details: some View {
    if let selected, let part = diagram.parts.first(where: { $0.id == selected }) {
      PartDetails(
        diagram: diagram, part: part, sources: sources, height: $detailsHeight, onSelect: select
      )
      .id(selected)
    } else {
      VStack(spacing: 0) {
        controls
        Rectangle().fill(palette.input.color).frame(height: 1)
        ScrollViewReader { scroll in
          ScrollView {
            VStack(spacing: 0) {
              ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                StepRow(step: step, number: index + 1, current: index == at) { go(index) }
                  .id(index)
              }
            }
            .padding(.vertical, 4)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { detailsHeight = $0 }
          }
          .onChange(of: at) { if let at { scroll.scrollTo(at) } }
        }
        .accessibilityLabel("Steps")
      }
    }
  }

  private var controls: some View {
    HStack(spacing: 4) {
      if diagram.flows.count == 1 {
        Text(diagram.flows[0].title)
          .font(.app(14, .medium))
          .lineLimit(1)
          .accessibilityAddTraits(.isHeader)
      } else {
        MenuButton(id: "diagram-flow") {
          diagram.flows.enumerated().map { index, each in
            .item(each.title, checked: index == flow) {
              flow = index
              go(nil)
            }
          }
        } label: { _ in
          HStack(spacing: 6) {
            Text(diagram.flows[flow].title).lineLimit(1)
            Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold))
          }
        }
        .buttonStyle(.app(.ghost, height: 28, padding: 8, fontSize: 14))
        .padding(.leading, -8)
        .accessibilityLabel("Flow: " + diagram.flows[flow].title)
      }
      Spacer(minLength: 4)
      Text(
        at.map { "\($0 + 1) of \(steps.count)" }
          ?? "\(steps.count) \(steps.count == 1 ? "step" : "steps")"
      )
      .font(.app(12).monospacedDigit())
      .foregroundStyle(palette.mutedForeground.color)
      .fixedSize()
      .padding(.horizontal, 4)
      control("Back", "backward.end", off: at == nil, action: back)
      control(playing ? "Pause" : "Play", playing ? "pause" : "play", action: play)
      control("Next", "forward.end", off: at == steps.count - 1, action: forward)
    }
    .foregroundStyle(palette.foreground.color)
    .padding(.leading, 12)
    .padding(.trailing, 8)
    .frame(height: 40)
  }

  private func control(
    _ label: String, _ icon: String, off: Bool = false, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) { Image(symbol: icon).font(.system(size: 12)) }
      .buttonStyle(.icon(size: 28))
      .disabled(off)
      .help(label)
      .accessibilityLabel(label)
  }
}

private struct StepRow: View {
  let step: Diagram.Step
  let number: Int
  let current: Bool
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(alignment: .firstTextBaseline, spacing: 12) {
        Text(String(number))
          .monospacedDigit()
          .frame(width: 20, alignment: .trailing)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(step.say)
          if let sends = step.sends { Text(sends).font(.mono(12)).opacity(0.8) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .font(.app(14))
      .multilineTextAlignment(.leading)
      .foregroundStyle((current || hovering ? palette.foreground : palette.mutedForeground).color)
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .background(current ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .accessibilityAddTraits(current ? .isSelected : [])
  }
}

/// What there is to know of one part: what it does, where its code is and what it works with.
private struct PartDetails: View {
  let diagram: Diagram
  let part: Diagram.Part
  let sources: [String: SourcePlace]
  @Binding var height: CGFloat
  let onSelect: (String?) -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Image(symbol: part.kind.icon).font(.system(size: 13)).accessibilityHidden(true)
        Text(part.label).font(.app(14, .medium)).lineLimit(1).accessibilityAddTraits(.isHeader)
        Spacer(minLength: 0)
        Button {
          onSelect(nil)
        } label: {
          Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
        }
        .buttonStyle(.icon(size: 28))
        .help("Close details")
        .accessibilityLabel("Close details")
      }
      .padding(.leading, 12)
      .padding(.trailing, 8)
      .frame(height: 40)
      Rectangle().fill(palette.input.color).frame(height: 1)
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          let group = diagram.groups.first { $0.id == part.group }
          heading(part.kind.label + (group.map { " in " + $0.label } ?? ""))
          if let note = part.note {
            Text(note).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
          }
          list("Goes to", diagram.links.filter { $0.from == part.id }.map { ($0.to, $0.label) })
          list("Comes from", diagram.links.filter { $0.to == part.id }.map { ($0.from, $0.label) })
          if let files = part.files, !files.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
              heading("Files")
              ForEach(Array(files.enumerated()), id: \.offset) { _, file in
                if let source = sources[file] {
                  Button {
                    model.openSource(source)
                  } label: {
                    Text(file)
                      .underline(color: palette.mutedForeground.color.opacity(0.6))
                      .multilineTextAlignment(.leading)
                      .contentShape(Rectangle())
                  }
                  .buttonStyle(.plain)
                  .pointerStyle(.link)
                  .help("Open the code")
                } else {
                  Text(file).textSelection(.enabled)
                }
              }
              .font(.mono(12))
            }
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
      }
    }
    .font(.app(14))
    .foregroundStyle(palette.foreground.color)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(part.label)
  }

  private func heading(_ text: String) -> some View {
    Text(text).font(.app(12)).foregroundStyle(palette.mutedForeground.color)
  }

  @ViewBuilder
  private func list(_ title: String, _ others: [(id: String, label: String?)]) -> some View {
    if !others.isEmpty {
      VStack(alignment: .leading, spacing: 4) {
        heading(title)
        ForEach(others, id: \.id) { other in
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Button {
              onSelect(other.id)
            } label: {
              Text(diagram.parts.first { $0.id == other.id }?.label ?? other.id)
                .underline(color: palette.mutedForeground.color.opacity(0.6))
                .lineLimit(1)
            }
            .buttonStyle(.plain)
            if let label = other.label { heading(label).lineLimit(1) }
          }
        }
      }
    }
  }
}

// MARK: - Drawing

/// How large the drawing is shown, and where its corner is.
private struct Viewport: Equatable {
  var zoom: CGFloat = 1
  var x: CGFloat = 0
  var y: CGFloat = 0

  static let zooms: ClosedRange<CGFloat> = 0.1...2

  /// Shows a box in the middle, as large as it fits.
  init(around box: CGRect, in space: CGSize) {
    zoom = max(Self.zooms.lowerBound, DiagramLayout.fitting(box.size, in: space))
    x = space.width / 2 - box.midX * zoom
    y = space.height / 2 - box.midY * zoom
  }

  init() {}

  /// Zooms while the drawing stays put under a point.
  mutating func magnify(_ by: CGFloat, at point: CGPoint) {
    let next = min(Self.zooms.upperBound, max(Self.zooms.lowerBound, zoom * by))
    x = point.x - (point.x - x) * next / zoom
    y = point.y - (point.y - y) * next / zoom
    zoom = next
  }
}

/// The drawing itself, which can be moved and zoomed. Follows the web app's
/// `components/diagram-canvas.tsx`.
private struct DiagramCanvas: View {
  let diagram: Diagram
  let focus: Diagram.Focus?
  /// The group unfolded last, to look at while nothing is in focus.
  let opened: String?
  let onSelect: (String?) -> Void
  /// Folds a group, or unfolds it.
  let onFold: (String) -> Void
  /// Folds all groups, or unfolds them. Without it, there are none.
  let all: (folded: Bool, toggle: () -> Void)?
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var enabled
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var scene: Scene?
  /// Counts up to the scene's number while its boxes move to their places.
  @State private var arrived: CGFloat = 0
  @State private var space = CGSize.zero
  @State private var viewport = Viewport()
  @State private var dragged = CGSize.zero

  /// Smaller than this, labels are hard to read, so the view follows what is in focus.
  private static let legible: CGFloat = 0.72
  /// The strip below the drawing for its controls.
  private static let strip: CGFloat = 44

  /// What decides the view.
  private struct Look: Equatable {
    let diagram: Diagram
    let on: Set<String>?
    let opened: String?
  }

  var body: some View {
    Color.clear
      .contentShape(Rectangle())
      .onTapGesture { onSelect(nil) }
      // Over it, so that a drawing wider than the space there is does not make it wider.
      .overlay(alignment: .topLeading) {
        if let scene {
          Drawing(
            scene: scene, focus: focus, arrived: arrived, viewport: viewport, onSelect: onSelect,
            onFold: onFold)
        }
      }
      .clipped()
      .contentShape(Rectangle())
      .gesture(
        DragGesture(minimumDistance: 4)
          .onChanged { drag in
            viewport.x += drag.translation.width - dragged.width
            viewport.y += drag.translation.height - dragged.height
            dragged = drag.translation
          }
          .onEnded { _ in dragged = .zero }
      )
      .background {
        TrackpadCatcher(on: enabled) { event, point in
          if event.type == .magnify {
            viewport.magnify(1 + event.magnification, at: point)
          } else {
            let step: CGFloat = event.hasPreciseScrollingDeltas ? 1 : 10
            viewport.x += event.scrollingDeltaX * step
            viewport.y += event.scrollingDeltaY * step
          }
        }
      }
      .overlay(alignment: .bottomTrailing) { tools }
      .overlay(alignment: .bottomLeading) { legend }
      .onGeometryChange(for: CGSize.self) { $0.size } action: { size in
        space = CGSize(width: size.width, height: max(1, size.height - Self.strip))
        // In another space, everything is simply there.
        let next = Scene(diagram, in: space, after: nil)
        scene = next
        settle(next, animated: false)
      }
      .onChange(of: Look(diagram: diagram, on: focus?.on, opened: opened)) { before, now in
        guard var next = scene else { return }
        // Folding moves the boxes and the view together.
        if before.diagram != now.diagram { next = Scene(diagram, in: space, after: next) }
        scene = next
        settle(next, animated: true)
      }
  }

  /// A diagram too large to read as a whole is shown around what is in focus.
  private func settle(_ scene: Scene, animated: Bool) {
    let layout = scene.layout
    var box = CGRect(origin: .zero, size: layout.size)
    if DiagramLayout.fitting(layout.size, in: space) < Self.legible {
      let near =
        focus.map { $0.on.compactMap { layout.parts[$0] } }
        ?? [opened.flatMap { layout.groups[$0] }].compactMap { $0 }
      if !near.isEmpty {
        box = near.reduce(CGRect.null) { $0.union($1) }.insetBy(dx: -48, dy: -48)
      }
    }
    move(to: Viewport(around: box, in: space), animated: animated)
  }

  private func move(to next: Viewport, animated: Bool = true) {
    withAnimation(animated && !reduceMotion ? .easeInOut(duration: 0.45) : nil) {
      viewport = next
      arrived = CGFloat(scene?.number ?? 0)
    }
  }

  private var tools: some View {
    HStack(spacing: 0) {
      if let all {
        tool(
          all.folded ? "Unfold all groups" : "Fold all groups",
          all.folded
            ? "arrow.up.and.line.horizontal.and.arrow.down"
            : "arrow.down.and.line.horizontal.and.arrow.up", action: all.toggle)
      }
      tool("Zoom in", "plus.magnifyingglass") { zoom(1.2) }
      tool("Zoom out", "minus.magnifyingglass") { zoom(1 / 1.2) }
      tool("Show everything", "arrow.up.left.and.arrow.down.right") {
        guard let scene else { return }
        move(to: Viewport(around: CGRect(origin: .zero, size: scene.layout.size), in: space))
      }
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
    .padding(8)
  }

  private func zoom(_ by: CGFloat) {
    var next = viewport
    next.magnify(by, at: CGPoint(x: space.width / 2, y: space.height / 2))
    move(to: next)
  }

  private func tool(_ label: String, _ icon: String, action: @escaping () -> Void) -> some View {
    Button(action: action) { Image(symbol: icon).font(.system(size: 12)) }
      .buttonStyle(.icon(size: 28))
      .foregroundStyle(palette.foreground.color)
      .help(label)
      .accessibilityLabel(label)
  }

  @ViewBuilder
  private var legend: some View {
    if diagram.links.contains(where: { $0.async == true }) {
      HStack(spacing: 8) {
        Path { path in
          path.move(to: CGPoint(x: 0, y: 0.5))
          path.addLine(to: CGPoint(x: 24, y: 0.5))
        }
        .stroke(
          palette.foreground.color.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [5, 4])
        )
        .frame(width: 24, height: 1)
        .accessibilityHidden(true)
        Text("Does not wait for an answer")
          .font(.app(12))
          .foregroundStyle(palette.mutedForeground.color)
      }
      .padding(.horizontal, 8)
      .frame(height: Self.strip)
      .background(palette.background.color, ignoresSafeAreaEdges: [])
    }
  }
}

/// A diagram laid out, and where its boxes were in the one before, from where they move.
private struct Scene {
  let diagram: Diagram
  let layout: DiagramLayout
  let before: DiagramLayout?
  /// Goes up by one with each that follows another.
  let number: Int

  init(_ diagram: Diagram, in space: CGSize, after last: Scene?) {
    self.diagram = diagram
    layout = DiagramLayout.best(for: diagram, in: space)
    before = last?.layout
    number = last.map { $0.number + 1 } ?? 0
  }
}

/// Everything in its place, drawn anew at each size so that text stays sharp.
private struct Drawing: View, Animatable {
  let scene: Scene
  let focus: Diagram.Focus?
  var arrived: CGFloat
  var viewport: Viewport
  let onSelect: (String?) -> Void
  let onFold: (String) -> Void
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  nonisolated var animatableData:
    AnimatablePair<AnimatablePair<CGFloat, CGFloat>, AnimatablePair<CGFloat, CGFloat>>
  {
    get {
      AnimatablePair(
        AnimatablePair(viewport.zoom, arrived), AnimatablePair(viewport.x, viewport.y))
    }
    set {
      viewport.zoom = newValue.first.first
      arrived = newValue.first.second
      viewport.x = newValue.second.first
      viewport.y = newValue.second.second
    }
  }

  private var diagram: Diagram { scene.diagram }
  private var layout: DiagramLayout { scene.layout }

  /// How far the boxes are on the way to their places, from 0 to 1.
  private var progress: CGFloat {
    scene.before == nil ? 1 : min(1, max(0, 1 - (CGFloat(scene.number) - arrived)))
  }

  /// Where a box is now. One that was not there before appears in its place.
  private func place(
    _ id: String, _ boxes: KeyPath<DiagramLayout, [String: CGRect]>
  ) -> (box: CGRect, opacity: CGFloat)? {
    guard let to = layout[keyPath: boxes][id] else { return nil }
    let progress = progress
    guard progress < 1 else { return (shown(to), 1) }
    guard let from = scene.before?[keyPath: boxes][id] else { return (shown(to), progress) }
    func between(_ from: CGFloat, _ to: CGFloat) -> CGFloat { from + (to - from) * progress }
    let box = CGRect(
      x: between(from.minX, to.minX), y: between(from.minY, to.minY),
      width: between(from.width, to.width), height: between(from.height, to.height))
    return (shown(box), 1)
  }

  private func shown(_ box: CGRect) -> CGRect {
    CGRect(
      x: box.minX * viewport.zoom + viewport.x, y: box.minY * viewport.zoom + viewport.y,
      width: box.width * viewport.zoom, height: box.height * viewport.zoom)
  }

  private func shown(_ point: CGPoint) -> CGPoint {
    CGPoint(x: point.x * viewport.zoom + viewport.x, y: point.y * viewport.zoom + viewport.y)
  }

  private func path(_ points: [CGPoint]) -> Path {
    Path { path in
      guard let first = points.first else { return }
      path.move(to: shown(first))
      for (from, to) in zip(points, points.dropFirst()) {
        if let (one, two) = layout.bends(from: from, to: to) {
          path.addCurve(to: shown(to), control1: shown(one), control2: shown(two))
        } else {
          path.addLine(to: shown(to))
        }
      }
    }
  }

  var body: some View {
    let zoom = viewport.zoom
    ZStack(alignment: .topLeading) {
      ForEach(diagram.groups, id: \.id) { group in
        if let (box, opacity) = place(group.id, \.groups) {
          Rectangle()
            .strokeBorder(
              palette.foreground.color.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [3, 3])
            )
            .frame(width: box.width, height: box.height)
            .offset(x: box.minX, y: box.minY)
            .opacity(opacity)
        }
      }
      .allowsHitTesting(false)
      // Its parts move to their new places, and a line is there again once they are.
      ForEach(diagram.links.indices, id: \.self) { index in line(index) }
        .opacity(progress * progress)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
      ForEach(diagram.parts) { part in
        if let (box, opacity) = place(part.id, \.parts) {
          PartBox(
            part: part, zoom: zoom, on: focus?.on.contains(part.id) == true,
            dim: focus.map { !$0.parts.contains(part.id) } ?? false
          ) {
            if let folded = part.folded { onFold(folded.group) } else { onSelect(part.id) }
          }
          .frame(width: box.width, height: box.height)
          .offset(x: box.minX, y: box.minY)
          .opacity(opacity)
        }
      }
      // Above the lines, which would cross them.
      ForEach(diagram.groups, id: \.id) { group in
        if let (box, opacity) = place(group.id, \.groups) {
          GroupLabel(label: group.label, zoom: zoom) { onFold(group.id) }
            .padding(.horizontal, 8 * zoom)
            .frame(width: box.width, height: 28 * zoom, alignment: .leading)
            .offset(x: box.minX, y: box.minY)
            .opacity(opacity)
        }
      }
      if let travel = focus?.travel, !reduceMotion, layout.lines.indices.contains(travel.line) {
        let points = layout.lines[travel.line].points
        Traveller(path: path(travel.back ? points.reversed() : points), size: 12 * zoom)
          // Each step starts its journey anew.
          .id(travel)
          .allowsHitTesting(false)
          .accessibilityHidden(true)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  @ViewBuilder
  private func line(_ index: Int) -> some View {
    let line = layout.lines[index]
    let link = diagram.links[index]
    let zoom = viewport.zoom
    let on = focus?.travel?.line == index
    let dim = focus.map { !$0.lines.contains(index) } ?? false
    ZStack(alignment: .topLeading) {
      path(line.points)
        .stroke(
          palette.foreground.color,
          style: StrokeStyle(
            lineWidth: (on ? 2 : 1) * zoom, dash: link.async == true ? [5 * zoom, 4 * zoom] : []))
      if let tip = line.points.last.map(shown) {
        Path { path in
          path.move(to: CGPoint(x: -8, y: -4.5))
          path.addLine(to: .zero)
          path.addLine(to: CGPoint(x: -8, y: 4.5))
          path.closeSubpath()
        }
        .applying(
          CGAffineTransform(translationX: tip.x, y: tip.y)
            .rotated(by: line.angle * .pi / 180).scaledBy(x: zoom, y: zoom)
        )
        .fill(palette.foreground.color)
      }
    }
    .opacity(dim ? 0.125 : on ? 1 : 0.5)
    .animation(.easeOut(duration: 0.2), value: dim)
    .animation(.easeOut(duration: 0.2), value: on)
    if let label = link.label, let center = line.label.map(shown) {
      Text(label)
        .font(.app(11 * zoom, on ? .medium : .regular))
        .foregroundStyle((on ? palette.foreground : palette.mutedForeground).color)
        .fixedSize()
        .padding(.horizontal, 3 * zoom)
        .background(palette.background.color, ignoresSafeAreaEdges: [])
        .opacity(dim ? 0.25 : 1)
        .position(center)
        .animation(.easeOut(duration: 0.2), value: dim)
    }
  }
}

/// Names an open group, and folds it.
private struct GroupLabel: View {
  let label: String
  let zoom: CGFloat
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 6 * zoom) {
        Image(systemName: "minus.square").font(.system(size: 11 * zoom))
        Text(label).font(.app(12 * zoom)).lineLimit(1)
      }
      .foregroundStyle((hovering ? palette.foreground : palette.mutedForeground).color)
      .padding(.horizontal, 6 * zoom)
      .frame(height: 22 * zoom)
      .background(palette.background.color, ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .help("Fold")
    .accessibilityLabel(label)
    .accessibilityHint("Folds the group into one box")
  }
}

private struct PartBox: View {
  let part: Diagram.Part
  let zoom: CGFloat
  let on: Bool
  let dim: Bool
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8 * zoom) {
        Image(symbol: part.folded == nil ? part.kind.icon : "plus.square")
          .font(.system(size: 13 * zoom))
          .frame(width: 16 * zoom)
        VStack(alignment: .leading, spacing: 0) {
          Text(part.label)
            .font(.app(14 * zoom, .medium))
            .lineLimit(2)
            .multilineTextAlignment(.leading)
          if let count { Text(count).font(.app(11 * zoom)).opacity(0.7) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .foregroundStyle((on ? palette.primaryForeground : palette.foreground).color)
      .padding(.horizontal, 10 * zoom)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(
        (on ? palette.primary : palette.background).color, ignoresSafeAreaEdges: []
      )
      .overlay {
        Rectangle().strokeBorder(
          on ? palette.primary.color : palette.foreground.color.opacity(hovering ? 1 : 0.5),
          lineWidth: 1)
      }
      .background {
        // Another box shows from behind: there is more in it.
        if part.folded != nil {
          Rectangle()
            .fill(palette.background.color)
            .overlay {
              Rectangle().strokeBorder(palette.foreground.color.opacity(0.5), lineWidth: 1)
            }
            .offset(x: 4 * zoom, y: 4 * zoom)
        }
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .opacity(dim && !hovering ? 0.35 : 1)
    .animation(.easeOut(duration: 0.2), value: dim)
    .animation(.easeOut(duration: 0.2), value: on)
    .onHover { hovering = $0 }
    .help(part.folded == nil ? part.note ?? "" : "Unfold")
    .accessibilityLabel(part.label + ", " + (count ?? part.kind.label))
    .accessibilityHint(part.folded == nil ? "" : "Unfolds the group")
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private var count: String? {
    part.folded.map { "\($0.parts) \($0.parts == 1 ? "part" : "parts")" }
  }
}

/// What a step sends moves along its line, then rests before it goes again.
private struct Traveller: View {
  let path: Path
  let size: CGFloat
  @Environment(\.palette) private var palette
  @State private var start = Date.now

  private static let round = 2.2

  var body: some View {
    TimelineView(.animation) { context in
      let now =
        max(0, context.date.timeIntervalSince(start))
        .truncatingRemainder(dividingBy: Self.round) / Self.round
      let along = Self.ease(min(1, now / 0.6))
      let opacity = now < 0.1 ? now / 0.1 : now < 0.62 ? 1 : max(0, 1 - (now - 0.62) / 0.13)
      let place =
        along <= 0
        ? path.trimmedPath(from: 0, to: 0.001).currentPoint
        : path.trimmedPath(from: 0, to: along).currentPoint
      if let place {
        Rectangle()
          .fill(palette.primary.color)
          .overlay {
            Rectangle().strokeBorder(palette.background.color, lineWidth: size / 6)
          }
          .frame(width: size, height: size)
          .position(place)
          .opacity(opacity)
      }
    }
  }

  private static func ease(_ time: Double) -> Double { time * time * (3 - 2 * time) }
}

/// Hears two fingers on the trackpad over the drawing: a scroll moves it and a pinch zooms it.
private struct TrackpadCatcher: NSViewRepresentable {
  let on: Bool
  let heard: (NSEvent, CGPoint) -> Void

  func makeNSView(context: Context) -> Catcher { Catcher(frame: .zero) }
  func updateNSView(_ view: Catcher, context: Context) {
    view.on = on
    view.heard = heard
  }

  final class Catcher: NSView {
    var on = true
    var heard: (NSEvent, CGPoint) -> Void = { _, _ in }
    private var monitor: Any?

    override var isFlipped: Bool { true }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      stop()
      guard window != nil else { return }
      // The drawing lies in the same view as everything else, so events do not come here alone.
      monitor = NSEvent.addLocalMonitorForEvents(matching: [.scrollWheel, .magnify]) {
        [weak self] event in
        guard let self, on, event.window === window else { return event }
        let point = convert(event.locationInWindow, from: nil)
        guard visibleRect.contains(point), !isCovered(at: event.locationInWindow) else {
          return event
        }
        heard(event, point)
        return nil
      }
    }

    /// Whether a list or text that scrolls by itself, such as an open menu, lies over it.
    private func isCovered(at point: NSPoint) -> Bool {
      guard let root = window?.contentView?.superview else { return false }
      return root.hitTest(root.convert(point, from: nil))?.enclosingScrollView != nil
    }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
      super.viewWillMove(toWindow: newWindow)
      if newWindow == nil { stop() }
    }

    private func stop() {
      if let monitor { NSEvent.removeMonitor(monitor) }
      monitor = nil
    }
  }
}
