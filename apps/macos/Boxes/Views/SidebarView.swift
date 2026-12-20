import SwiftUI

enum Layout {
  static let sidebarWidth: CGFloat = 272
  /// The strip across the top of each pane, as tall as the window's title bar.
  static let headerHeight: CGFloat = 52
  static let column: CGFloat = 768
  /// A window at least this wide has room beside a chat for its details or its panel.
  static let sideBySide: CGFloat = 1152
  /// Neither the chat nor its panel is dragged narrower than this.
  static let narrowestPane: CGFloat = 352

  /// How far the logo and the sidebar button reach when the sidebar is closed: the mark, the
  /// name and the button, starting past the window's buttons.
  static func brandWidth(_ titleInset: CGFloat) -> CGFloat {
    titleInset + 16 + 8 + brandName + 4 + 28
  }
  static let brandName: CGFloat = 46
}

/// The logo and the button that shows or hides the sidebar. Drawn once, over the sidebar and
/// the page, so the logo never moves and the button only slides up to it as the sidebar goes.
struct BrandBar: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let collapsed = model.sidebarCollapsed
    HStack(spacing: 0) {
      Group {
        BrandMark(size: 16)
        Text("Boxes")
          .font(.app(15, .semibold))
          .tracking(-0.2)
          .foregroundStyle(palette.foreground.color)
          .fixedSize()
          .frame(width: Layout.brandName, alignment: .leading)
          .padding(.leading, 8)
      }
      .allowsHitTesting(false)
      Spacer(minLength: 4)
      Button {
        withAnimation(.panel) { model.sidebarCollapsed.toggle() }
      } label: {
        Image(systemName: "sidebar.left").font(.system(size: 14))
      }
      .buttonStyle(.icon(size: 28))
      .help(collapsed ? "Show sidebar (⌃⌘S)" : "Hide sidebar (⌃⌘S)")
      .accessibilityLabel(collapsed ? "Show sidebar" : "Hide sidebar")
    }
    .padding(.leading, model.titleInset)
    .padding(.trailing, collapsed ? 0 : 8)
    .frame(
      width: collapsed ? Layout.brandWidth(model.titleInset) : Layout.sidebarWidth,
      height: Layout.headerHeight)
  }
}

struct SidebarView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @Environment(\.openSettings) private var openSettings

  var body: some View {
    VStack(spacing: 0) {
      header
      VStack(spacing: 2) {
        searchButton
        NavRow(
          icon: "square.and.pencil", title: "New chat", shortcut: "⌘N",
          current: model.route == .newChat, badge: model.hasUnread
        ) { model.newChat() }
      }
      .padding(.horizontal, 8)
      .padding(.bottom, 8)

      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          chatList
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 12)
      }
      .scrollIndicators(.never)

      Hairline()
      accountMenu
    }
    .frame(width: Layout.sidebarWidth)
    .background(palette.sidebar.color, ignoresSafeAreaEdges: [])
    .overlay(alignment: .trailing) { Hairline(vertical: true) }
  }

  /// The logo and the sidebar button are drawn over this strip by `BrandBar`.
  private var header: some View {
    Color.clear
      .frame(height: Layout.headerHeight)
      .windowHandle()
  }

  private var searchButton: some View {
    Button {
      model.palette = .commands
    } label: {
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass")
          .font(.system(size: 12, weight: .medium))
          .foregroundStyle(palette.mutedForeground.color)
        Text("Search")
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color)
        Spacer()
        Kbd("⌘K")
      }
      .padding(.horizontal, 8)
      .frame(height: 32)
      .background(palette.card.color, ignoresSafeAreaEdges: [])
      .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .padding(.bottom, 6)
  }

  @ViewBuilder
  private var chatList: some View {
    let chats = model.sidebarChats
    if !model.tasksLoaded {
      Text("Loading chats…")
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(8)
    } else if chats.environments.isEmpty && chats.other.isEmpty {
      Text("No chats yet. Your first one will show up here.")
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(8)
    } else {
      if !chats.environments.isEmpty {
        SectionHeading(title: "By environment", key: "section:environments")
        if !model.folded.contains("section:environments") {
          ForEach(chats.environments) { group in
            EnvironmentFolder(group: group)
          }
        }
      }
      if !chats.other.isEmpty {
        SectionHeading(
          title: chats.environments.isEmpty ? "Chats" : "Other chats", key: "section:other")
        if !model.folded.contains("section:other") {
          ForEach(chats.other) { task in
            ChatRow(task: task)
          }
        }
      }
      if model.nextCursor != nil {
        Button(model.loadingMore ? "Loading…" : "Show older chats") {
          Task { await model.loadMore() }
        }
        .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
        .disabled(model.loadingMore)
        .padding(.top, 4)
      }
    }
  }

  private var accountMenu: some View {
    MenuButton(
      id: "account", placement: .above(.leading), matchWidth: true,
      entries: {
        var entries: [MenuEntry] = []
        if let user = model.user { entries.append(.label(user.email ?? user.displayName)) }
        entries += [
          .item("Settings…", icon: "gearshape", shortcut: "⌘,") { openSettings() },
          .item("Keyboard shortcuts", icon: "keyboard", shortcut: "⌘/") {
            model.shortcutsOpen = true
          },
          .submenu(
            "Theme", icon: "paintpalette",
            ThemeID.allCases.map { theme in
              var entry = MenuEntry.item(theme.label, checked: model.theme == theme) {
                model.theme = theme
              }
              entry.theme = theme
              return entry
            }),
          .separator,
          .item("Change server…", icon: "server.rack") { openSettings() },
        ]
        if model.hasToken {
          entries.append(
            .item("Sign out", icon: "rectangle.portrait.and.arrow.right") {
              Task { await model.signOut() }
            })
        }
        return entries
      }
    ) { open in
      HStack(spacing: 8) {
        Text(Format.initials(model.user?.displayName ?? "?"))
          .font(.app(11, .medium))
          .foregroundStyle(palette.foreground.color)
          .frame(width: 24, height: 24)
          .background(palette.card.color, ignoresSafeAreaEdges: [])
          .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
        Text(model.user?.displayName ?? "Account")
          .font(.app(14, .medium))
          .foregroundStyle(palette.foreground.color)
          .lineLimit(1)
        Spacer()
        Image(systemName: "chevron.up.chevron.down")
          .font(.system(size: 11))
          .foregroundStyle(palette.mutedForeground.color)
      }
      .padding(.horizontal, 8)
      .frame(height: 40)
      .rowHighlight(current: open)
    }
    .buttonStyle(.plain)
    .padding(8)
  }
}

private struct NavRow: View {
  let icon: String
  let title: String
  var shortcut: String?
  var current = false
  var badge = false
  let action: () -> Void
  @Environment(\.palette) private var palette

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        Image(systemName: icon)
          .font(.system(size: 13))
          .frame(width: 16)
          .foregroundStyle(palette.foreground.color.opacity(current ? 1 : 0.7))
        Text(title)
          .font(.app(14, current ? .medium : .regular))
          .foregroundStyle(palette.foreground.color)
        Spacer()
        if badge {
          Circle().fill(palette.positive.color).frame(width: 6, height: 6)
        } else if let shortcut {
          Text(shortcut)
            .font(.app(12))
            .foregroundStyle(palette.mutedForeground.color.opacity(0.8))
        }
      }
      .padding(.horizontal, 8)
      .frame(height: 32)
      .overlay(alignment: .leading) {
        if current { Rectangle().fill(palette.foreground.color).frame(width: 2) }
      }
      .rowHighlight(current: current)
    }
    .buttonStyle(.plain)
  }
}

private struct SectionHeading: View {
  let title: String
  let key: String
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let folded = model.folded.contains(key)
    HStack(spacing: 4) {
      Button {
        withAnimation(.quick) {
          if folded { model.folded.remove(key) } else { model.folded.insert(key) }
        }
      } label: {
        HStack(spacing: 4) {
          Text(title).font(.app(12, .medium))
          Image(systemName: "chevron.right")
            .font(.system(size: 8, weight: .semibold))
            .rotationEffect(.degrees(folded ? 0 : 90))
            .opacity(hovering || folded ? 1 : 0.6)
        }
        .foregroundStyle(palette.mutedForeground.color)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      Spacer()
      if hovering || model.floating.isShowing("sort:" + key) {
        MenuButton(
          id: "sort:" + key, placement: .below(.trailing), width: 176,
          entries: {
            [
              .label("Sort chats by"),
              .item("Last updated", checked: model.sort == "updated") { model.sort = "updated" },
              .item("Created", checked: model.sort == "created") { model.sort = "created" },
            ]
          }
        ) { _ in
          Image(systemName: "line.3.horizontal.decrease")
            .font(.system(size: 11))
            .foregroundStyle(palette.mutedForeground.color)
            .frame(width: 20, height: 20)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("Sort chats")
      }
    }
    .padding(.horizontal, 8)
    .frame(height: 28)
    .padding(.top, 8)
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
  }
}

private struct EnvironmentFolder: View {
  let group: SidebarGroup
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var showAll = false

  private static let limit = 5

  var body: some View {
    let folded = model.folded.contains(group.id)
    let needsYou = group.chats.filter { model.state(of: $0) == .needsYou }.count
    VStack(alignment: .leading, spacing: 0) {
    Button {
      withAnimation(.quick) {
        if folded { model.folded.remove(group.id) } else { model.folded.insert(group.id) }
      }
    } label: {
      HStack(spacing: 8) {
        Image(systemName: "shippingbox")
          .font(.system(size: 12))
          .frame(width: 16)
          .foregroundStyle(palette.mutedForeground.color)
        Text(group.name)
          .font(.app(13, .medium))
          .foregroundStyle(palette.foreground.color)
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 4)
        if folded && needsYou > 0 {
          Text("\(needsYou)")
            .font(.app(11, .medium))
            .foregroundStyle(palette.primary.color)
        }
        Image(systemName: "chevron.right")
          .font(.system(size: 8, weight: .semibold))
          .rotationEffect(.degrees(folded ? 0 : 90))
          .foregroundStyle(palette.mutedForeground.color)
      }
      .padding(.horizontal, 8)
      .frame(height: 30)
      .rowHighlight()
    }
    .buttonStyle(.plain)

    if !folded {
      // One over the limit is shown rather than hidden behind a "1 more".
      let visible =
        showAll || group.chats.count <= Self.limit + 1
        ? group.chats : Array(group.chats.prefix(Self.limit))
      ForEach(visible) { task in
        ChatRow(task: task, indent: 24)
      }
      if visible.count < group.chats.count {
        Button("Show \(group.chats.count - visible.count) more") { showAll = true }
          .buttonStyle(.app(.ghost, height: 26, fontSize: 12))
          .padding(.leading, 24)
      }
    }
    }
  }
}

struct ChatRow: View {
  let task: TaskDto
  var indent: CGFloat = 0
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let state = model.state(of: task)
    let current = model.route == .chat(task.id)
    Button {
      model.open(task.id)
    } label: {
      HStack(spacing: 6) {
        Text(task.title)
          .font(.app(13, current || state.isLoud ? .medium : .regular))
          .foregroundStyle(
            palette.foreground.color.opacity(current || state.isLoud ? 1 : 0.8)
          )
          .lineLimit(1)
          .truncationMode(.tail)
        Spacer(minLength: 4)
        if hovering && task.isMine && !task.isActive {
          Button {
            Task { await model.archive(task) }
          } label: {
            Image(systemName: "archivebox").font(.system(size: 11))
          }
          .buttonStyle(.icon(size: 22))
          .help("Archive")
        } else {
          ChatStateGlyph(state: state)
        }
      }
      .padding(.leading, 8 + indent)
      .padding(.trailing, 6)
      .frame(height: 30)
      .overlay(alignment: .leading) {
        if current { Rectangle().fill(palette.foreground.color).frame(width: 2) }
      }
      .background(palette.tint(current ? 0.08 : hovering ? 0.06 : 0), ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .help(task.title)
    .onRightClick { point in
      var entries: [MenuEntry] = [
        .item("Open", icon: "bubble.left") { model.open(task.id) },
        .item("Copy chat ID", icon: "number") { model.copy(task.id, message: "Chat ID copied") },
      ]
      if task.isMine && !task.isActive {
        entries += [
          .separator,
          .item("Archive", icon: "archivebox") {
            Task { await model.archive(task) }
          },
        ]
      }
      model.floating.menu(
        "chat:" + task.id, anchor: CGRect(origin: point, size: .zero), placement: .pointer,
        width: 208, entries: entries)
    }
  }
}

struct ChatStateGlyph: View {
  let state: ChatState
  @Environment(\.palette) private var palette

  var body: some View {
    Group {
      switch state {
      case .none:
        EmptyView()
      case .needsYou:
        Image(systemName: "questionmark.circle").foregroundStyle(palette.primary.color)
      case .waiting:
        Image(systemName: "questionmark.circle").foregroundStyle(palette.mutedForeground.color)
      case .working:
        Spinner(size: 11, lineWidth: 1.5).foregroundStyle(palette.info.color)
      case .queued:
        Image(systemName: "clock").foregroundStyle(palette.mutedForeground.color)
      case .failed:
        Image(systemName: "xmark.octagon").foregroundStyle(palette.negative.color.opacity(0.8))
      case .newResult:
        Circle().fill(palette.positive.color).frame(width: 6, height: 6)
      case .newFailure:
        Circle().fill(palette.negative.color).frame(width: 6, height: 6)
      }
    }
    .font(.system(size: 12))
    .frame(width: 16, height: 16)
  }
}
