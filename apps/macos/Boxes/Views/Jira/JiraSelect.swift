import SwiftUI

/// A choice between a few answers, each with its mark. Follows the web app's `jira-select.tsx`.
struct JiraSelect: View {
  enum Look {
    /// A box, as in a form.
    case box
    /// In the row of filters: lit while it filters.
    case filter
    /// In the colour of the status it shows.
    case status
    /// Only its answer, in the list of details.
    case plain
  }

  let id: String
  /// What it is for, read out and never drawn.
  let label: String
  let value: String
  let options: [JiraOption]
  let user: String
  var look = Look.box
  var placeholder = ""
  /// Shows the mark of the answer too.
  var marked = false
  var fontSize: CGFloat = 14
  let onChange: (String) -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled
  @State private var frame = CGRect.zero
  @State private var hovering = false

  var body: some View {
    let current = options.first { $0.value == value && !(look == .filter && value.isEmpty) }
    let open = model.floating.isShowing(id)
    Button {
      if model.floating.closedByThisPress(id) { return }
      if open { model.floating.dismiss() } else { show() }
    } label: {
      HStack(spacing: 6) {
        if marked, let mark = current?.mark { JiraMark(mark: mark, user: user) }
        Text(current?.label ?? placeholder)
          .font(.app(fontSize, look == .status || look == .filter ? .medium : .regular))
          .lineLimit(1)
          .truncationMode(.tail)
        if look != .filter { Spacer(minLength: 0) }
        Image(systemName: "chevron.down").font(.system(size: 9, weight: .medium)).opacity(0.7)
      }
      .foregroundStyle(palette.foreground.color)
      .padding(.horizontal, look == .plain ? 6 : 10)
      .frame(height: look == .filter || look == .plain ? 30 : 32)
      .background(fill(open: open), ignoresSafeAreaEdges: [])
      .overlay { Rectangle().strokeBorder(line(open: open), lineWidth: 1) }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .opacity(isEnabled ? 1 : 0.5)
    .onHover { hovering = $0 }
    .onGeometryChange(for: CGRect.self) {
      $0.frame(in: .named(Floating.space))
    } action: {
      frame = $0
      model.floating.move(id, to: $0)
    }
    .accessibilityLabel(label)
    .accessibilityValue(current?.label ?? placeholder)
  }

  private func fill(open: Bool) -> Color {
    switch look {
    case .status:
      JiraStatusMark.tone(value, palette).color.opacity(hovering || open ? 0.24 : 0.16)
    case .filter:
      palette.tint(!value.isEmpty ? 0.1 : hovering ? 0.04 : 0)
    default: palette.tint(hovering ? 0.04 : 0)
    }
  }

  private func line(open: Bool) -> Color {
    if open { return palette.ring.color }
    switch look {
    case .status, .plain: return .clear
    case .filter: return (value.isEmpty ? palette.input : palette.foreground).color
    case .box: return palette.input.color
    }
  }

  private func show() {
    let entries = options.map { option in
      MenuEntry.item(option.label, checked: option.value == value) { onChange(option.value) }
    }
    let menu = MenuModel(entries: entries, width: nil)
    menu.highlight[0] = options.firstIndex { $0.value == value }
    let options = options
    let user = user
    let width = max(176, frame.width)
    model.floating.show(
      Floating.Surface(
        id: id, anchor: frame, placement: .below(.leading), menu: menu,
        content: { AnyView(JiraOptions(menu: menu, options: options, user: user, width: width)) }))
  }
}

/// The open list of answers. The window's menu keys move through it.
private struct JiraOptions: View {
  let menu: MenuModel
  let options: [JiraOption]
  let user: String
  let width: CGFloat
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    ViewThatFits(in: .vertical) {
      list
      ScrollView { list }
    }
    .frame(minWidth: width, maxWidth: 410, maxHeight: 340)
    .fixedSize()
    .floatingPanel()
  }

  private var list: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(options.enumerated()), id: \.offset) { index, option in
        let entry = menu.entries[index]
        Button {
          model.floating.dismiss()
          entry.action()
        } label: {
          HStack(spacing: 8) {
            if let mark = option.mark { JiraMark(mark: mark, user: user) }
            Text(option.label).foregroundStyle(palette.foreground.color).lineLimit(1)
            Spacer(minLength: 12)
            if entry.checked {
              Image(systemName: "checkmark")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(palette.foreground.color)
            }
          }
          .font(.app(14))
          .padding(.horizontal, 8)
          .frame(height: 34)
          .background(
            menu.highlight[0] == index ? palette.accent.color : .clear, ignoresSafeAreaEdges: []
          )
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { if $0 { menu.hover(0, index) } }
        .accessibilityAddTraits(entry.checked ? .isSelected : [])
      }
    }
    .padding(.vertical, 4)
  }
}
