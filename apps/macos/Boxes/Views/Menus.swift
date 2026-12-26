import SwiftUI

/// One row of a custom menu.
struct MenuEntry {
  enum Kind {
    case item
    case separator
    case label
  }

  var kind = Kind.item
  var title = ""
  /// A second, quieter line under the title.
  var hint: String?
  var icon: String?
  /// A theme's swatch in place of an icon.
  var theme: ThemeID?
  /// The logo of a code host in place of an icon.
  var host: String?
  var shortcut: String?
  /// A tick at the row's end.
  var checked = false
  var destructive = false
  var disabled = false
  /// Rows of a submenu this one opens.
  var children: [MenuEntry]?
  var action: @MainActor () -> Void = {}

  static let separator = MenuEntry(kind: .separator)

  static func label(_ title: String) -> MenuEntry { MenuEntry(kind: .label, title: title) }

  static func item(
    _ title: String, icon: String? = nil, hint: String? = nil, shortcut: String? = nil,
    checked: Bool = false, destructive: Bool = false, disabled: Bool = false,
    action: @escaping @MainActor () -> Void
  ) -> MenuEntry {
    MenuEntry(
      title: title, hint: hint, icon: icon, shortcut: shortcut, checked: checked,
      destructive: destructive, disabled: disabled, action: action)
  }

  static func submenu(_ title: String, icon: String? = nil, _ children: [MenuEntry]) -> MenuEntry {
    MenuEntry(title: title, icon: icon, children: children)
  }

  var selectable: Bool { kind == .item && !disabled }
}

/// An open menu: which row is lit, and which submenu is out.
@MainActor
@Observable
final class MenuModel {
  let entries: [MenuEntry]
  let width: CGFloat?
  /// The lit row at each level: the menu itself, then its open submenu.
  var highlight: [Int?] = [nil, nil]
  /// The row whose submenu is open.
  private(set) var sub: Int?
  /// Where the rows that open submenus are, in the window.
  var frames: [Int: CGRect] = [:]

  init(entries: [MenuEntry], width: CGFloat?) {
    self.entries = entries
    self.width = width
  }

  private var level: Int { sub == nil ? 0 : 1 }

  private func rows(_ level: Int) -> [MenuEntry] {
    level == 0 ? entries : (sub.flatMap { entries[$0].children } ?? [])
  }

  /// The pointer is over a row.
  func hover(_ level: Int, _ index: Int) {
    highlight[level] = index
    guard level == 0 else { return }
    if entries[index].children != nil {
      sub = index
      highlight[1] = nil
    } else {
      sub = nil
    }
  }

  func step(_ offset: Int) {
    let rows = rows(level)
    guard rows.contains(where: \.selectable) else { return }
    var index = highlight[level] ?? (offset > 0 ? -1 : rows.count)
    repeat { index = (index + offset + rows.count) % rows.count } while !rows[index].selectable
    highlight[level] = index
  }

  func openSub() {
    guard sub == nil, let index = highlight[0], entries[index].children != nil else { return }
    sub = index
    highlight[1] = nil
    step(1)
  }

  func closeSub() {
    sub = nil
    highlight[1] = nil
  }

  /// The row whose shortcut is this one letter.
  func entry(for typed: String?) -> MenuEntry? {
    guard let letter = typed?.uppercased(), letter.count == 1 else { return nil }
    return entries.first { $0.selectable && $0.shortcut == letter }
  }

  /// The row Return acts on. Opens a submenu instead where the row has one.
  func activate() -> MenuEntry? {
    guard let index = highlight[level] else { return nil }
    let entry = rows(level)[index]
    guard entry.selectable else { return nil }
    if level == 0, entry.children != nil {
      openSub()
      return nil
    }
    return entry
  }
}

/// The rows of a menu or of its open submenu.
struct MenuPanel: View {
  let menu: MenuModel
  let level: Int
  var entries: [MenuEntry]?
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let rows = entries ?? menu.entries
    ViewThatFits(in: .vertical) {
      list(rows)
      ScrollView { list(rows) }.scrollIndicators(.never)
    }
    .frame(width: level == 0 ? menu.width : nil)
    .frame(minWidth: 128)
    .fixedSize(horizontal: level != 0 || menu.width == nil, vertical: false)
    .floatingPanel()
  }

  private func list(_ rows: [MenuEntry]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(rows.enumerated()), id: \.offset) { index, entry in
        switch entry.kind {
        case .separator:
          Rectangle().fill(palette.border.color).frame(height: 1)
        case .label:
          Text(entry.title)
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            .lineLimit(1)
            .truncationMode(.middle)
            .padding(.horizontal, 8)
            .frame(height: 32)
        case .item:
          row(entry, index: index)
        }
      }
    }
  }

  private func row(_ entry: MenuEntry, index: Int) -> some View {
    let lit = menu.highlight[level] == index || (level == 0 && menu.sub == index)
    let ink = entry.destructive ? palette.negative.color : palette.foreground.color
    return HStack(spacing: 8) {
      if let theme = entry.theme {
        ThemeSwatch(theme: theme)
      } else if let host = entry.host {
        HostLogo(provider: host).foregroundStyle(palette.foreground.color.opacity(0.8))
      } else if let icon = entry.icon {
        Image(systemName: icon)
          .font(.system(size: 13))
          .frame(width: 16)
          .foregroundStyle(entry.destructive ? ink : palette.foreground.color.opacity(0.8))
      }
      VStack(alignment: .leading, spacing: 1) {
        Text(entry.title).foregroundStyle(ink)
        if let hint = entry.hint {
          Text(hint).foregroundStyle(palette.mutedForeground.color)
        }
      }
      .lineLimit(1)
      Spacer(minLength: 12)
      if let shortcut = entry.shortcut {
        Text(shortcut).tracking(1).foregroundStyle(palette.mutedForeground.color)
      }
      if entry.checked {
        Image(systemName: "checkmark")
          .font(.system(size: 11, weight: .medium))
          .foregroundStyle(palette.foreground.color)
      }
      if entry.children != nil {
        Image(systemName: "chevron.right")
          .font(.system(size: 10, weight: .medium))
          .foregroundStyle(palette.mutedForeground.color)
      }
    }
    .font(.app(13))
    .padding(.horizontal, 8)
    .padding(.vertical, entry.hint == nil ? 0 : 6)
    .frame(minHeight: 32)
    .background(
      lit
        ? (entry.destructive
          ? palette.negative.color.opacity(palette.isDark ? 0.2 : 0.1) : palette.accent.color)
        : .clear,
      ignoresSafeAreaEdges: []
    )
    .opacity(entry.disabled ? 0.5 : 1)
    .contentShape(Rectangle())
    .onHover { inside in
      if inside, entry.selectable { menu.hover(level, index) }
    }
    .onTapGesture {
      guard entry.selectable, entry.children == nil else { return }
      model.floating.dismiss()
      entry.action()
    }
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Floating.space)) } action: {
      if level == 0, entry.children != nil { menu.frames[index] = $0 }
    }
  }
}

/// A button that opens a custom menu against itself. `label` is told whether the menu is open.
struct MenuButton<Label: View>: View {
  let id: String
  var placement = FloatingPlacement.below(.leading)
  var width: CGFloat?
  /// As wide as the button, like a select.
  var matchWidth = false
  let entries: () -> [MenuEntry]
  @ViewBuilder var label: (Bool) -> Label
  @Environment(AppModel.self) private var model
  @State private var frame = CGRect.zero

  var body: some View {
    let open = model.floating.isShowing(id)
    Button {
      if model.floating.closedByThisPress(id) { return }
      if open {
        model.floating.dismiss()
      } else {
        model.floating.menu(
          id, anchor: frame, placement: placement, width: matchWidth ? frame.width : width,
          entries: entries())
      }
    } label: {
      label(open)
    }
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Floating.space)) } action: {
      frame = $0
      model.floating.move(id, to: $0)
    }
  }
}

/// A small picture of a theme, from its own colours: its page, its border and three accents.
struct ThemeSwatch: View {
  let theme: ThemeID
  @Environment(\.palette) private var palette
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    if theme == .system {
      Image(systemName: "display")
        .font(.system(size: 13))
        .foregroundStyle(palette.foreground.color.opacity(0.8))
        .frame(width: 28, height: 20)
    } else {
      let colors = theme.palette(systemDark: scheme == .dark)
      VStack(alignment: .leading, spacing: 2) {
        Rectangle().fill(colors.primary.color).frame(width: 12, height: 2)
        Rectangle().fill(colors.info.color).frame(height: 2).padding(.leading, 4)
        Rectangle().fill(colors.positive.color).frame(width: 8, height: 2).padding(.leading, 4)
      }
      .padding(.horizontal, 4)
      .frame(width: 28, height: 20)
      .background(colors.background.color, ignoresSafeAreaEdges: [])
      .overlay { Rectangle().strokeBorder(colors.input.color, lineWidth: 1) }
      .accessibilityHidden(true)
    }
  }
}
