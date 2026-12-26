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

/// The way around the app, down its left edge: a new chat, search, chats grouped by project and
/// the account. On the settings pages it lists those pages instead.
struct SidebarView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(spacing: 0) {
      header
      if case .settings(let section) = model.route {
        SettingsList(current: section)
        Spacer(minLength: 0)
      } else {
        pages
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) { ChatListView() }
            .padding(.horizontal, 8)
            .padding(.bottom, 12)
        }
        .scrollIndicators(.never)
      }
      Hairline()
      AccountMenu()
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

  private var pages: some View {
    VStack(spacing: 2) {
      searchButton
      NavRow(
        icon: "square.and.pencil", title: "New chat", shortcut: "⌘N",
        current: model.route == .newChat, badge: model.hasUnread
      ) { model.newChat() }
      if model.catalog?.projectsAvailable == true {
        NavRow(
          icon: "folder", title: "Projects", current: model.route == .projects,
          add: ("New project", { model.projectEditor = ProjectEditor(project: nil, chooses: true) })
        ) { model.route = .projects }
      }
      if model.me?.reviewsAvailable == true {
        NavRow(icon: "arrow.triangle.pull", title: "Reviews", current: isReviews) {
          model.route = .reviews(nil)
        }
      }
      if model.me?.jiraDemo == true {
        NavRow(icon: "", title: "Jira", current: model.route == .jira) { model.route = .jira }
      }
    }
    .padding(.horizontal, 8)
    .padding(.bottom, 8)
  }

  private var isReviews: Bool { if case .reviews = model.route { true } else { false } }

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
}

/// In place of the chats while settings are open: the way back, and each settings page.
private struct SettingsList: View {
  let current: AppModel.SettingsSection
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      NavRow(icon: "arrow.left", title: "Back to chats") { model.closeSettings() }
      Text("Settings")
        .font(.app(12, .medium))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.horizontal, 8)
        .frame(height: 32)
        .padding(.top, 6)
      ForEach(AppModel.SettingsSection.allCases, id: \.self) { section in
        NavRow(icon: section.icon, title: section.title, current: section == current) {
          model.route = .settings(section)
        }
      }
    }
    .padding(.horizontal, 8)
  }
}

extension AppModel.SettingsSection {
  var icon: String {
    switch self {
    case .general: "slider.horizontal.3"
    case .memory: "brain"
    case .skills: "scroll"
    case .plugins: "powerplug"
    }
  }
}

private struct ChatListView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let chats = model.sidebarChats
    if !model.tasksLoaded {
      Text("Loading chats…")
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(8)
    } else {
      let keys = chats.projects.map(\.id)
      if !chats.projects.isEmpty {
        SectionHeading(
          title: "By project", key: SidebarChats.projectsSection,
          chats: chats.projects.flatMap(\.chats), projects: keys)
        if !model.folded.contains(SidebarChats.projectsSection) {
          ForEach(chats.projects) { group in ProjectFolder(group: group) }
        }
      }
      SectionHeading(
        title: chats.projects.isEmpty ? "Chats" : "Other chats", key: SidebarChats.otherSection,
        chats: chats.other, sorts: chats.projects.isEmpty,
        add: ("New chat without a project", { model.newChat(in: nil) }))
      if !model.folded.contains(SidebarChats.otherSection) {
        if chats.other.isEmpty {
          Text("No chats")
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            .padding(.horizontal, 8)
            .frame(height: 30)
        }
        ForEach(chats.other) { task in ChatRow(task: task) }
      }
      if model.hasOlder {
        Button(model.loadingMore ? "Loading chats…" : "Load older chats") {
          Task { await model.loadMore() }
        }
        .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
        .disabled(model.loadingMore)
        .frame(maxWidth: .infinity)
        .padding(.top, 4)
      }
    }
  }
}

private struct AccountMenu: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    MenuButton(
      id: "account", placement: .above(.leading), matchWidth: true, entries: { entries }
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

  private var entries: [MenuEntry] {
    var entries: [MenuEntry] = []
    if let user = model.user { entries.append(.label(user.email ?? user.displayName)) }
    let notifies = model.notificationsEnabled
    entries += [
      .item("Notifications", icon: notifies ? "bell" : "bell.slash", checked: notifies) {
        Task { await model.setNotifications(!notifies) }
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
      .item("Settings", icon: "gearshape", shortcut: "⌘,") { model.openSettings() },
      .item("Keyboard shortcuts", icon: "keyboard", shortcut: "⌘/") { model.shortcutsOpen = true },
    ]
    if let analyst = model.me?.analyst {
      entries.append(
        .item(
          analyst.connected ? "Reconnect Codebase Analyst" : "Connect Codebase Analyst",
          icon: "link"
        ) { model.connectAnalyst() })
    }
    entries += [
      .item("What’s new", icon: "sparkles") { model.changelogOpen = true },
      .separator,
    ]
    entries.append(
      .item(
        model.hasToken ? "Sign out" : "Change server…",
        icon: model.hasToken ? "rectangle.portrait.and.arrow.right" : "server.rack"
      ) {
        if model.hasToken { Task { await model.signOut() } } else { model.openSettings() }
      })
    return entries
  }
}

struct NavRow: View {
  /// An SF Symbol. Without one, Jira's own mark.
  let icon: String
  let title: String
  var shortcut: String?
  var current = false
  var badge = false
  /// A plus at its end while the row is pointed at.
  var add: (help: String, action: () -> Void)?
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    HStack(spacing: 0) {
      Button(action: action) {
        HStack(spacing: 8) {
          Group {
            if icon.isEmpty { JiraLogo(size: 14) } else {
              Image(systemName: icon).font(.system(size: 13))
            }
          }
          .frame(width: 16)
          .foregroundStyle(palette.foreground.color.opacity(current ? 1 : 0.7))
          Text(title)
            .font(.app(14, current ? .medium : .regular))
            .foregroundStyle(palette.foreground.color)
          Spacer()
          if badge {
            Circle().fill(palette.info.color).frame(width: 7, height: 7)
          } else if let shortcut {
            Text(shortcut)
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color.opacity(0.8))
          }
        }
        .padding(.leading, 8)
        .padding(.trailing, add != nil && hovering ? 0 : 8)
        .frame(height: 32)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      if let add, hovering {
        Button(action: add.action) { Image(systemName: "plus").font(.system(size: 11)) }
          .buttonStyle(.icon(size: 26))
          .help(add.help)
          .accessibilityLabel(add.help)
          .padding(.trailing, 2)
      }
    }
    .overlay(alignment: .leading) {
      if current { Rectangle().fill(palette.foreground.color).frame(width: 2) }
    }
    .background(palette.tint(current ? 0.08 : hovering ? 0.06 : 0), ignoresSafeAreaEdges: [])
    .onHover { hovering = $0 }
  }
}

private struct SectionHeading: View {
  let title: String
  let key: String
  /// What it lists, which speaks from its heading while folded away.
  let chats: [TaskDto]
  /// The projects it can fold all at once.
  var projects: [String] = []
  var sorts = true
  var add: (help: String, action: () -> Void)?
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let folded = model.folded.contains(key)
    let shown = hovering || model.floating.isShowing("sort:" + key)
    HStack(spacing: 2) {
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
          Spacer(minLength: 0)
          if folded && !shown {
            ChatStateGlyph(state: ChatState.pressing(chats.map(model.state)))
          }
        }
        .foregroundStyle((hovering ? palette.foreground : palette.mutedForeground).color)
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      if shown {
        if let add {
          Button(action: add.action) { Image(systemName: "plus").font(.system(size: 11)) }
            .buttonStyle(.icon(size: 24))
            .help(add.help)
            .accessibilityLabel(add.help)
        }
        if sorts { options }
      }
    }
    .padding(.leading, 8)
    .padding(.trailing, 4)
    .frame(height: 30)
    .background(palette.tint(hovering ? 0.06 : 0), ignoresSafeAreaEdges: [])
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
    .padding(.top, 8)
  }

  private var options: some View {
    MenuButton(
      id: "sort:" + key, placement: .below(.trailing), width: 208,
      entries: {
        var entries: [MenuEntry] = [
          .submenu(
            "Sort chats by", icon: "arrow.up.arrow.down",
            [
              .item("Last updated", checked: model.sort == "updated") { model.sort = "updated" },
              .item("Created", checked: model.sort == "created") { model.sort = "created" },
            ])
        ]
        if !projects.isEmpty {
          let all = projects.allSatisfy(model.folded.contains)
          entries += [
            .separator,
            .item(
              all ? "Expand all projects" : "Collapse all projects",
              icon: all ? "chevron.up.chevron.down" : "arrow.down.and.line.horizontal.and.arrow.up"
            ) {
              withAnimation(.quick) {
                if all { model.folded.subtract(projects) } else { model.folded.formUnion(projects) }
              }
            },
          ]
        }
        return entries
      }
    ) { _ in
      Image(systemName: "line.3.horizontal.decrease")
        .font(.system(size: 11))
        .foregroundStyle(palette.mutedForeground.color)
        .frame(width: 24, height: 24)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .help("Sort and fold chats")
    .accessibilityLabel("Sort and fold chats")
  }
}

private struct ProjectFolder: View {
  let group: ChatGroup
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var showAll = false
  @State private var hovering = false

  private static let limit = 5

  /// The open chat is always listed. One more than the limit is listed too, not hidden behind a
  /// button.
  private var listed: [TaskDto] {
    let chats = group.chats
    let hidden = chats.dropFirst(Self.limit)
    if showAll || hidden.count <= 1 || hidden.contains(where: { model.route == .chat($0.id) }) {
      return chats
    }
    return Array(chats.prefix(Self.limit))
  }

  var body: some View {
    let folded = model.folded.contains(group.id)
    let name = group.name ?? "Project"
    let startable =
      group.project.map { model.choices(of: $0).allSatisfy { !$0.slug.isEmpty } } ?? false
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 0) {
        Button {
          withAnimation(.quick) {
            if folded { model.folded.remove(group.id) } else { model.folded.insert(group.id) }
          }
        } label: {
          HStack(spacing: 8) {
            Image(systemName: "folder")
              .font(.system(size: 12))
              .frame(width: 16)
              .foregroundStyle(palette.mutedForeground.color)
            Text(name)
              .font(.app(13))
              .foregroundStyle(palette.foreground.color.opacity(0.8))
              .lineLimit(1)
              .truncationMode(.tail)
            Spacer(minLength: 4)
            // A folded project still says what is going on in it.
            if folded && !(hovering && startable) {
              ChatStateGlyph(state: ChatState.pressing(group.chats.map(model.state)))
            }
          }
          .padding(.leading, 8)
          .padding(.trailing, 6)
          .frame(height: 30)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(name)
        if hovering, startable, let project = group.project {
          Button {
            model.newChat(in: project)
          } label: {
            Image(systemName: "square.and.pencil").font(.system(size: 11))
          }
          .buttonStyle(.icon(size: 24))
          .help("New chat in \(name)")
          .accessibilityLabel("New chat in \(name)")
          .padding(.trailing, 4)
        }
      }
      .background(palette.tint(hovering ? 0.06 : 0), ignoresSafeAreaEdges: [])
      .onHover { hovering = $0 }
      .onRightClick { point in
        guard let project = group.project else { return }
        model.floating.menu(
          group.id, anchor: CGRect(origin: point, size: .zero), placement: .pointer, width: 208,
          entries: [
            .item("New chat", icon: "square.and.pencil", disabled: !startable) {
              model.newChat(in: project)
            },
            .item("Edit project", icon: "pencil") {
              model.projectEditor = ProjectEditor(project: project)
            },
          ])
      }

      if !folded {
        let listed = listed
        if group.chats.isEmpty {
          Text("No chats")
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            .padding(.leading, 32)
            .frame(height: 30)
        }
        ForEach(listed) { task in ChatRow(task: task, indent: 24) }
        if listed.count < group.chats.count {
          Button {
            showAll = true
          } label: {
            Text("Show \(group.chats.count - listed.count) more")
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.leading, 32)
              .frame(height: 28)
              .rowHighlight()
          }
          .buttonStyle(.plain)
        }
      }
    }
    .padding(.bottom, 4)
  }
}

struct ChatRow: View {
  let task: TaskDto
  var indent: CGFloat = 0
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false
  @State private var card = false
  @State private var cardTask: Task<Void, Never>?

  /// The open chat, or the one that started the sub-agent that is open.
  private var current: Bool {
    guard case .chat(let id) = model.route else { return false }
    return id == task.id || model.list[id]?.agent?.parentId == task.id
  }

  private var menuID: String { "chat:" + task.id }

  var body: some View {
    let state = model.state(of: task)
    let current = current
    let requests = model.chatRequests[task.id] ?? []
    let renaming = model.renaming == task.id
    let lit = hovering || model.floating.isShowing(menuID)
    HStack(spacing: 0) {
      if renaming {
        RenameField(title: task.title) { title in
          model.renaming = nil
          if let title { Task { await model.rename(task, to: title) } }
        }
        .padding(.leading, 8 + indent)
      } else {
        Button {
          if current, state.isLoud { model.markSeen(task.id) }
          model.open(task.id)
        } label: {
          HStack(spacing: 6) {
            Text(task.title)
              .font(.app(13, current || state.isLoud ? .medium : .regular))
              .foregroundStyle(palette.foreground.color.opacity(current || state.isLoud ? 1 : 0.8))
              .lineLimit(1)
              .truncationMode(.tail)
            Spacer(minLength: 4)
          }
          .padding(.leading, 8 + indent)
          .frame(maxHeight: .infinity)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .simultaneousGesture(TapGesture(count: 2).onEnded { model.renaming = task.id })
        .help(requests.isEmpty ? task.title : "")
        if !requests.isEmpty {
          ChatRequestMark(requests: requests)
            .padding(.horizontal, 4)
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .onHover(perform: point)
            .floating(isPresented: $card, id: "requests:" + task.id, placement: .beside) {
              ChatRequestCard(requests: requests)
                .onHover(perform: point)
            }
        }
        if lit {
          MenuButton(id: menuID, width: 192, entries: { entries(state) }) { _ in
            Image(systemName: "ellipsis")
              .font(.system(size: 12, weight: .medium))
              .foregroundStyle(palette.mutedForeground.color)
              .frame(width: 22, height: 24)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .help("Options")
          .accessibilityLabel("Options for \(task.title)")
        } else {
          ChatStateGlyph(state: state).frame(width: 22)
        }
      }
    }
    .padding(.trailing, 4)
    .frame(height: 30)
    .overlay(alignment: .leading) {
      if current { Rectangle().fill(palette.foreground.color).frame(width: 2) }
    }
    .background(
      palette.tint(current ? 0.08 : lit || renaming ? 0.06 : 0), ignoresSafeAreaEdges: []
    )
    .onHover { hovering = $0 }
    .onRightClick { point in
      model.floating.menu(
        menuID, anchor: CGRect(origin: point, size: .zero), placement: .pointer, width: 192,
        entries: entries(state))
    }
  }

  /// The card opens once the pointer rests on the mark, and stays while it is on the card.
  private func point(_ inside: Bool) {
    cardTask?.cancel()
    cardTask = Task {
      try? await Task.sleep(for: .milliseconds(300))
      if !Task.isCancelled { card = inside }
    }
  }

  private func entries(_ state: ChatState) -> [MenuEntry] {
    let unread = state == .newResult || state == .newFailure
    return [
      .item("Rename", icon: "pencil", shortcut: "R") { model.renaming = task.id },
      .separator,
      .item(
        unread ? "Mark as read" : "Mark as unread", icon: "eye", shortcut: "U",
        disabled: !unread && !model.canMarkUnread(task)
      ) { model.setUnread(task, !unread) },
      .item("Copy link", icon: "link") { model.copyLink(to: task.id) },
      .separator,
      .item("Archive", icon: "archivebox", shortcut: "A", disabled: task.isLive) {
        Task { await model.archive(task) }
      },
      .item("Delete…", icon: "trash", destructive: true, disabled: task.isLive) {
        model.deleting = task
      },
    ]
  }
}

/// Edits a title in place. Return and leaving the field keep it, Escape does not.
struct RenameField: View {
  let title: String
  var size: CGFloat = 13
  /// Told the new title, or nil where nothing changed.
  let done: (String?) -> Void
  @Environment(\.palette) private var palette
  @State private var text = ""
  @State private var over = false
  @FocusState private var focused: Bool

  var body: some View {
    TextField("", text: $text)
      .textFieldStyle(.plain)
      .labelsHidden()
      .font(.app(size, .medium))
      .foregroundStyle(palette.foreground.color)
      .focused($focused)
      .onSubmit { finish(text) }
      .onExitCommand { finish(nil) }
      .onChange(of: focused) { if !focused { finish(text) } }
      .onChange(of: text) { if text.count > 200 { text = String(text.prefix(200)) } }
      .onAppear {
        text = title
        DispatchQueue.main.async { focused = true }
      }
      .accessibilityLabel("Chat title")
  }

  private func finish(_ next: String?) {
    guard !over else { return }
    over = true
    let trimmed = next?.trimmingCharacters(in: .whitespacesAndNewlines)
    done(trimmed == title || trimmed?.isEmpty == true ? nil : trimmed)
  }
}

/// A dot for what is worth a glance. A finished chat that has been read shows nothing.
struct ChatStateGlyph: View {
  let state: ChatState
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Group {
      switch state {
      case .none: Color.clear
      case .working, .queued:
        if reduceMotion {
          dot(palette.mutedForeground)
        } else {
          TimelineView(.animation(minimumInterval: 1 / 20)) { context in
            let phase = context.date.timeIntervalSinceReferenceDate / 1.1
            dot(palette.mutedForeground).opacity(0.65 + 0.35 * cos(phase * .pi))
          }
        }
      case .failed, .newFailure: dot(palette.negative)
      case .newResult: dot(palette.isDark ? palette.info : RGB(hex: 0x2b7fff))
      case .needsYou: dot(palette.isDark ? palette.warning : RGB(hex: 0xf0b100))
      }
    }
    .frame(width: 14, height: 14)
    .help(state.label ?? "")
    .accessibilityLabel(state.label ?? "")
    .accessibilityHidden(state == .none)
  }

  private func dot(_ color: RGB) -> some View {
    Circle().fill(color.color).frame(width: 7, height: 7)
  }
}
