import AppKit
import SwiftUI

/// The model control of a message box, following the web app's `model-picker.tsx`.
///
/// One model is shown as text. Two are a plain choice. Three or more get a slider through the
/// recommended set, or through the thinking levels of one chosen model. Inside a chat the
/// slider is always offered.
struct ModelPicker: View {
  struct Value {
    var models: TaskModels
    var choice: ModelChoice
  }

  /// Reads the models on offer and the current choice from the app's state. The popover calls
  /// it too, so it follows changes while it is open.
  let read: () -> Value?
  var inChat = false
  var disabled = false
  /// Says that it opens something, where the chat has not started yet.
  var chevron = false
  let onChange: (ModelChoice) -> Void
  @Binding var isOpen: Bool
  /// What its popover goes by. Two pickers on screen at once need one each.
  var popover = "models"
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var frame = CGRect.zero

  var body: some View {
    if let value = read() {
      let names = ModelLadder.names(value.models.available)
      let name = names[value.choice.model] ?? modelName(value.choice.model)
      if !inChat && value.models.available.count < 2 {
        Text(name)
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .lineLimit(1)
          .padding(.horizontal, 6)
          .help(value.choice.model)
      } else if !inChat && value.models.available.count == 2 {
        trigger(name: name, effort: nil, id: value.choice.model)
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Floating.space)) } action: {
            frame = $0
            model.floating.move(popover, to: $0)
          }
          .onChange(of: isOpen, initial: true) { _, open in
            if open { select(value, names: names) } else { model.floating.close(popover) }
          }
      } else {
        trigger(name: name, effort: Effort.label(value.choice.effort), id: value.choice.model)
          .floating(isPresented: $isOpen, id: popover, placement: .below(.trailing)) {
            ModelPanel(read: read, inChat: inChat, onChange: onChange)
          }
      }
    }
  }

  private func trigger(name: String, effort: String?, id: String) -> some View {
    Button {
      if !model.floating.closedByThisPress(popover) { isOpen.toggle() }
    } label: {
      HStack(spacing: 4) {
        Text(name).foregroundStyle(palette.foreground.color).truncationMode(.tail)
        if let effort {
          Text(effort).foregroundStyle(palette.mutedForeground.color).layoutPriority(1)
        }
        if chevron {
          Image(systemName: "chevron.down")
            .font(.system(size: 8, weight: .semibold))
            .foregroundStyle(palette.mutedForeground.color)
            .padding(.leading, 2)
        }
      }
      .font(.app(13))
    }
    .buttonStyle(.app(.ghost, height: 28, padding: 6, fontSize: 13))
    .disabled(disabled)
    .help(id + "  (⇧⌘M)")
    .accessibilityLabel("Task model")
  }

  /// Two models are a plain choice between them.
  private func select(_ value: Value, names: [String: String]) {
    let binding = $isOpen
    let onChange = onChange
    model.floating.menu(
      popover, anchor: frame, placement: .below(.trailing),
      entries: value.models.available.map { id in
        .item(names[id] ?? id, checked: id == value.choice.model) {
          var next = value.choice
          next.model = id
          next.pinned = true
          onChange(next)
        }
      },
      onDismiss: { binding.wrappedValue = false })
  }
}

/// What the model control opens: the slider, or the list to pick a model from.
private struct ModelPanel: View {
  let read: () -> ModelPicker.Value?
  let inChat: Bool
  let onChange: (ModelChoice) -> Void
  @Environment(\.palette) private var palette
  @State private var listing = false
  @State private var keys: Any?

  private struct Shown {
    var models: TaskModels
    var value: ModelChoice
    var single: Bool
    var stops: [ModelStop]
    var fallback: ModelChoice

    var position: Int {
      if value.pinned { return Effort.all.firstIndex(of: value.effort) ?? 0 }
      return stops.firstIndex { $0.model == value.model && $0.effort == value.effort } ?? 0
    }

    var last: Int { (value.pinned ? Effort.all.count : stops.count) - 1 }

    var atDefault: Bool {
      !value.pinned && value.model == fallback.model && value.effort == fallback.effort
    }

    /// The choice at a step of the slider.
    func choice(at index: Int) -> ModelChoice? {
      if value.pinned {
        guard Effort.all.indices.contains(index) else { return nil }
        var next = value
        next.effort = Effort.all[index]
        return next
      }
      guard stops.indices.contains(index) else { return nil }
      return ModelChoice(model: stops[index].model, effort: stops[index].effort, pinned: false)
    }
  }

  private var shown: Shown? {
    guard let state = read() else { return nil }
    var value = state.choice
    let single =
      inChat && state.models.available.count == 1 && state.models.available[0] == value.model
    if single { value.pinned = true }
    return Shown(
      models: state.models, value: value, single: single, stops: ModelLadder.ladder(state.models),
      fallback: ModelLadder.defaultChoice(state.models))
  }

  var body: some View {
    VStack(spacing: 8) {
      if let shown {
        if listing { list(shown) } else { controls(shown) }
      }
    }
    .padding(10)
    .frame(width: 288)
    .onAppear { install() }
    .onDisappear {
      if let keys { NSEvent.removeMonitor(keys) }
      keys = nil
    }
  }

  // MARK: Slider

  @ViewBuilder
  private func controls(_ shown: Shown) -> some View {
    let names = ModelLadder.names(shown.models.available)
    let name = names[shown.value.model] ?? modelName(shown.value.model)
    let effort = Effort.label(shown.value.effort)
    if shown.single {
      HStack {
        Text("Thinking").foregroundStyle(palette.foreground.color)
        Spacer()
        Text(effort).foregroundStyle(palette.mutedForeground.color)
      }
      .font(.app(14))
      .padding(.horizontal, 8)
    } else {
      ZStack(alignment: .trailing) {
        HoverButton(help: "Choose a model") {
          listing = true
        } label: {
          Group {
            if shown.value.pinned {
              HStack(spacing: 4) {
                Text(name)
                  .font(.app(14, .medium))
                  .foregroundStyle(palette.foreground.color)
                  .lineLimit(1)
                Text(effort).font(.app(14)).foregroundStyle(palette.mutedForeground.color)
                chevron
              }
            } else {
              VStack(spacing: 0) {
                Text(effort).font(.app(16, .semibold)).foregroundStyle(palette.info.color)
                HStack(spacing: 2) {
                  Text(name).font(.app(12)).lineLimit(1)
                  chevron
                }
                .foregroundStyle(palette.mutedForeground.color)
              }
            }
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 4)
          .frame(maxWidth: .infinity, minHeight: 44)
        }
        // Room for the reset button while the text stays centred.
        .padding(.horizontal, shown.value.pinned ? 0 : 32)

        if !shown.value.pinned && !shown.atDefault {
          Button {
            onChange(shown.fallback)
          } label: {
            Image(systemName: "arrow.counterclockwise").font(.system(size: 12, weight: .medium))
          }
          .buttonStyle(.icon(size: 28))
          .foregroundStyle(palette.mutedForeground.color)
          .help("Reset to default")
          .accessibilityLabel("Reset to default")
        }
      }
      .frame(minHeight: 44)
    }
    StepSlider(last: shown.last, value: shown.position) { index in
      if let next = shown.choice(at: index) { onChange(next) }
    }
    .padding(.bottom, 2)
    .accessibilityLabel(shown.value.pinned ? "Thinking" : "Model and thinking")
    .accessibilityValue("\(name), \(effort)")
  }

  private var chevron: some View {
    Image(systemName: "chevron.right")
      .font(.system(size: 9, weight: .semibold))
      .foregroundStyle(palette.mutedForeground.color)
  }

  // MARK: List

  private func list(_ shown: Shown) -> some View {
    let names = ModelLadder.names(shown.models.available)
    let rows = VStack(alignment: .leading, spacing: 0) {
      Text("Select model")
        .font(.app(14))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
      option("Default", hint: "Recommended set of models", selected: !shown.value.pinned) {
        onChange(shown.fallback)
        listing = false
      }
      ForEach(shown.models.available, id: \.self) { id in
        option(
          names[id] ?? id, hint: nil, selected: shown.value.pinned && shown.value.model == id
        ) {
          var next = shown.value
          next.model = id
          next.pinned = true
          onChange(next)
          listing = false
        }
        .help(id)
      }
    }
    return ViewThatFits(in: .vertical) {
      rows
      ScrollView { rows }
    }
    .frame(maxHeight: 224)
  }

  private func option(
    _ label: String, hint: String?, selected: Bool, action: @escaping () -> Void
  ) -> some View {
    HoverButton(action: action) {
      HStack(spacing: 8) {
        VStack(alignment: .leading, spacing: 0) {
          Text(label).foregroundStyle(palette.foreground.color)
          if let hint { Text(hint).foregroundStyle(palette.mutedForeground.color) }
        }
        Spacer(minLength: 8)
        if selected {
          Image(systemName: "checkmark")
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(palette.foreground.color)
        }
      }
      .font(.app(14))
      .padding(.horizontal, 8)
      .padding(.vertical, 6)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  // MARK: Keys

  /// The arrow keys move the slider a whole step, as they do on the web.
  private func install() {
    guard keys == nil else { return }
    keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      guard !listing, let shown,
        event.modifierFlags.intersection([.command, .control, .option]).isEmpty
      else { return event }
      let target: Int
      switch event.keyCode {
      case 124, 126, 116: target = shown.position + 1  // right, up, page up
      case 123, 125, 121: target = shown.position - 1  // left, down, page down
      case 115: target = 0  // home
      case 119: target = shown.last  // end
      default: return event
      }
      let next = min(shown.last, max(0, target))
      if next != shown.position, let choice = shown.choice(at: next) { onChange(choice) }
      return nil
    }
  }
}

/// A plain button whose only change on hover is its background.
private struct HoverButton<Label: View>: View {
  var help: String?
  let action: () -> Void
  @ViewBuilder var label: () -> Label
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      label()
        .background(hovering ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .help(help ?? "")
    .accessibilityLabel(help ?? "")
  }
}

/// A thick, square-cornered slider over the whole steps 0 to `last`, with a dot at each. The
/// thumb follows the pointer freely while it is dragged and settles on the nearest step when
/// let go. The value changes as soon as the nearest step does.
struct StepSlider: View {
  let last: Int
  let value: Int
  let onChange: (Int) -> Void
  @Environment(\.palette) private var palette
  @State private var drag: Double?

  private static let thumb: CGFloat = 32
  private static let track: CGFloat = 28

  var body: some View {
    GeometryReader { geometry in
      let half = Self.thumb / 2
      let travel = max(1, geometry.size.width - Self.thumb)
      let shown = drag ?? Double(value)
      let fraction = last > 0 ? shown / Double(last) : 0
      let centre = half + fraction * travel
      ZStack(alignment: .leading) {
        Rectangle()
          .fill(palette.muted.color)
          .overlay(alignment: .leading) {
            Rectangle().fill(palette.info.color).frame(width: centre)
          }
          .overlay { Rectangle().strokeBorder(palette.tint(0.1), lineWidth: 1) }
          .frame(height: Self.track)
        if last > 1 {
          ForEach(0...last, id: \.self) { index in
            Rectangle()
              .fill(
                Double(index) <= shown
                  ? Color.white.opacity(0.7) : palette.mutedForeground.color.opacity(0.6)
              )
              .frame(width: 6, height: 6)
              .offset(x: half + CGFloat(index) / CGFloat(last) * travel - 3)
          }
        }
        Rectangle()
          .fill(Color.white)
          .shadow(color: .black.opacity(0.25), radius: 3, y: 1)
          .overlay { Rectangle().strokeBorder(palette.tint(0.25), lineWidth: 1) }
          .frame(width: Self.thumb, height: Self.thumb)
          .offset(x: centre - half)
      }
      .frame(height: Self.thumb)
      .contentShape(Rectangle())
      .gesture(
        DragGesture(minimumDistance: 0)
          .onChanged { gesture in
            guard last > 0 else { return }
            let position =
              min(1, max(0, (gesture.location.x - half) / travel)) * Double(last)
            drag = position
            let nearest = Int(position.rounded())
            if nearest != value { onChange(nearest) }
          }
          .onEnded { _ in drag = nil }
      )
      // Glide into place after letting go or a key press, but follow the pointer exactly.
      .animation(drag == nil ? .easeOut(duration: 0.15) : nil, value: shown)
    }
    .frame(height: Self.thumb)
  }
}
