import AppKit
import SwiftUI

/// Search for a chat or run a command, from anywhere, with ⌘K.
struct CommandPalette: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var selected = 0
  @State private var monitor: Any?
  /// Chats the list has not loaded, found by the server, and what was searched for.
  @State private var older: [TaskDto] = []
  @State private var searched = ""
  @State private var failed = false

  private var query: String { model.paletteQuery }

  private struct Item: Identifiable {
    var id: String
    var group: String
    var icon: String
    var title: String
    var detail: String?
    var shortcut: String?
    var keywords: String = ""
    var state: ChatState = .none
    /// A sub-agent's shape in place of the icon.
    var agent: TaskDto.Agent?
    /// A theme's swatch in place of the icon.
    var theme: ThemeID?
    var checked = false
    var action: @MainActor () -> Void
  }

  var body: some View {
    let items = self.items
    @Bindable var model = model
    ZStack(alignment: .top) {
      Color.black.opacity(palette.isDark ? 0.45 : 0.2)
        .ignoresSafeArea()
        .onTapGesture { close() }

      VStack(spacing: 0) {
        HStack(spacing: 10) {
          Image(systemName: model.palette == .themes ? "paintpalette" : "magnifyingglass")
            .font(.system(size: 14))
            .foregroundStyle(palette.mutedForeground.color)
          // An AppKit field, so it takes the keyboard from the message box every time.
          FocusField(
            text: $model.paletteQuery,
            placeholder: model.palette == .themes ? "Change theme…" : "Search chats or commands…",
            fontSize: 16, palette: palette)
        }
        .padding(.horizontal, 16)
        .frame(height: 52)
        Hairline()

        ScrollViewReader { proxy in
          ScrollView {
            VStack(alignment: .leading, spacing: 0) {
              if items.isEmpty {
                Text(emptyText)
                  .font(.app(14))
                  .foregroundStyle(palette.mutedForeground.color)
                  .frame(maxWidth: .infinity)
                  .padding(.vertical, 28)
              }
              ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                if index == 0 || items[index - 1].group != item.group {
                  Text(item.group)
                    .font(.app(12, .medium))
                    .foregroundStyle(palette.mutedForeground.color)
                    .padding(.horizontal, 12)
                    .padding(.top, 10)
                    .padding(.bottom, 4)
                }
                row(item, active: index == selected)
                  .id(item.id)
                  .onHover { if $0 { selected = index } }
                  .onTapGesture { run(item) }
              }
            }
            .padding(.horizontal, 4)
            .padding(.bottom, 6)
          }
          .frame(maxHeight: 400)
          .onChange(of: selected) {
            if items.indices.contains(selected) { proxy.scrollTo(items[selected].id) }
          }
        }

        Hairline()
        HStack(spacing: 14) {
          hint("↑ ↓", "Navigate")
          hint("↵", "Select")
          hint("Esc", model.palette == .themes ? "Back" : "Close")
          Spacer()
        }
        .padding(.horizontal, 12)
        .frame(height: 36)
      }
      .frame(width: 600)
      .floatingPanel(lifted: true)
      .padding(.top, 96)
    }
    .onAppear {
      install()
    }
    .onDisappear {
      if let monitor { NSEvent.removeMonitor(monitor) }
      monitor = nil
      model.previewTheme = nil
    }
    .onChange(of: query) { selected = 0 }
    .task(id: needle) { await search() }
    .onChange(of: model.palette) {
      selected = model.palette == .themes
        ? (ThemeID.allCases.firstIndex(of: model.theme) ?? 0) : 0
    }
    .onChange(of: selected) { preview() }
  }

  private func hint(_ key: String, _ label: String) -> some View {
    HStack(spacing: 6) {
      Kbd(key)
      Text(label).font(.app(12)).foregroundStyle(palette.mutedForeground.color)
    }
  }

  private func row(_ item: Item, active: Bool) -> some View {
    HStack(spacing: 10) {
      if let theme = item.theme {
        ThemeSwatch(theme: theme)
      } else if let agent = item.agent {
        AgentShape(chat: agent.parentId, ordinal: agent.ordinal).frame(width: 18)
      } else {
        Image(symbol: item.icon)
          .font(.system(size: 13))
          .frame(width: 18)
          .foregroundStyle(palette.mutedForeground.color)
      }
      Text(item.title)
        .font(.app(14))
        .foregroundStyle(palette.foreground.color)
        .lineLimit(1)
      if let detail = item.detail {
        Text(detail)
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .lineLimit(1)
          .truncationMode(.middle)
      }
      Spacer(minLength: 8)
      if item.state != .none { ChatStateGlyph(state: item.state) }
      if let shortcut = item.shortcut { Kbd(shortcut) }
      if item.checked {
        Image(systemName: "checkmark")
          .font(.system(size: 11, weight: .medium))
          .foregroundStyle(palette.foreground.color)
      }
    }
    .padding(.horizontal, 10)
    .frame(height: 34)
    .background(active ? palette.accent.color : .clear, ignoresSafeAreaEdges: [])
    .contentShape(Rectangle())
  }

  // MARK: Items

  private var needle: String { query.trimmingCharacters(in: .whitespaces).lowercased() }

  private var emptyText: String {
    if model.palette == .themes { return "No matching themes" }
    if failed { return "Older chats could not be searched" }
    return searched == needle ? "No matches" : "Searching…"
  }

  /// Asks the server for chats the list does not hold, once typing pauses.
  private func search() async {
    let text = needle
    guard !text.isEmpty, model.palette == .commands else {
      older = []
      searched = text
      failed = false
      return
    }
    do {
      try await Task.sleep(nanoseconds: 200_000_000)
      older = try await model.client.tasks(search: text, limit: 20).tasks
      failed = false
    } catch {
      if isCancellation(error) { return }
      failed = true
    }
    searched = text
  }

  private func page(
    _ id: String, _ icon: String, _ title: String, keywords: String,
    open: @escaping @MainActor () -> Void
  ) -> Item {
    Item(id: id, group: "Actions", icon: icon, title: title, keywords: keywords) {
      model.palette = nil
      open()
    }
  }

  private var items: [Item] {
    if model.palette == .themes {
      return ThemeID.allCases
        .filter { needle.isEmpty || $0.label.lowercased().contains(needle) }
        .map { theme in
          Item(
            id: "theme:" + theme.rawValue, group: "Theme", icon: "paintpalette",
            title: theme.label, theme: theme, checked: model.theme == theme
          ) {
            model.theme = theme
            model.previewTheme = nil
            model.palette = nil
          }
        }
    }

    var actions: [Item] = [
      Item(id: "new", group: "Actions", icon: "square.and.pencil", title: "New chat",
        shortcut: "⌘N", keywords: "start create ask") { model.newChat() },
      Item(id: "theme", group: "Actions", icon: "paintpalette", title: "Change theme…",
        shortcut: "⇧⌘T", keywords: "appearance dark light colour color") { model.palette = .themes },
      Item(id: "sidebar", group: "Actions", icon: "sidebar.left",
        title: model.sidebarCollapsed ? "Show sidebar" : "Hide sidebar", shortcut: "⌃⌘S",
        keywords: "toggle panel") {
          model.palette = nil
          withAnimation(.panel) { model.sidebarCollapsed.toggle() }
        },
      Item(id: "settings", group: "Actions", icon: "gearshape", title: "Settings…",
        shortcut: "⌘,", keywords: "preferences server token account notifications") {
          model.palette = nil
          model.openSettings()
        },
      page(
        "memory", "brain", "Manage memory",
        keywords: "settings memories remember forget personalization"
      ) { model.openSettings(.memory) },
      page(
        "skills", "scroll", "Manage skills",
        keywords: "settings instructions slash commands prompts workflows"
      ) { model.openSettings(.skills) },
      page(
        "plugins", "puzzlepiece.extension", "Manage plugins",
        keywords: "settings jira apps integrations"
      ) { model.openSettings(.plugins) },
      page(
        "changelog", "shippingbox", "What’s new",
        keywords: "what's new changelog changes updates release notes features"
      ) { model.showChangelog() },
      Item(id: "shortcuts", group: "Actions", icon: "keyboard", title: "Keyboard shortcuts",
        shortcut: "⌘/", keywords: "keys help") {
          model.palette = nil
          model.shortcutsOpen = true
        },
      Item(id: "refresh", group: "Actions", icon: "arrow.clockwise", title: "Refresh",
        shortcut: "⌘R", keywords: "reload sync") {
          model.palette = nil
          Task { await model.refresh() }
        },
    ]
    var pages: [Item] = []
    if model.catalog?.projectsAvailable != false {
      pages.append(
        page(
          "projects", "square.stack.3d.up", "Go to projects",
          keywords: "manage repositories instructions toolchains environments"
        ) { model.route = .projects })
    }
    if model.me?.reviewsAvailable == true {
      pages.append(
        page("reviews", "git.pull.request", "Go to reviews", keywords: "merge requests gitlab") {
          model.route = .reviews(nil)
        })
    }
    if model.me?.jiraDemo == true {
      pages.append(
        page("jira", "rectangle.split.3x1", "Go to Jira", keywords: "issues board tickets") {
          model.route = .jira
        })
    }
    actions.insert(contentsOf: pages, at: 1)
    if let chat = model.currentChat, let task = chat.task {
      actions.insert(
        Item(id: "copy", group: "Actions", icon: "doc.on.doc", title: "Copy chat as Markdown",
          shortcut: "⇧⌘C", keywords: "export") {
            model.palette = nil
            model.copy(chat.markdown(), message: "Chat copied as Markdown")
          }, at: 1)
      if task.isLive {
        actions.insert(
          Item(id: "stop", group: "Actions", icon: "stop.fill", title: "Stop this chat",
            shortcut: "⌘.", keywords: "cancel") {
              model.palette = nil
              Task { await chat.cancel() }
            }, at: 1)
      } else {
        actions.insert(
          Item(id: "archive", group: "Actions", icon: "archivebox", title: "Archive this chat",
            shortcut: "⇧⌘A", keywords: "remove hide") {
              model.palette = nil
              Task { await model.archive(task) }
            }, at: 2)
      }
    }
    if model.hasToken {
      actions.append(
        Item(id: "signout", group: "Actions", icon: "rectangle.portrait.and.arrow.right",
          title: "Sign out", keywords: "log out") {
            model.palette = nil
            Task { await model.signOut() }
          })
    }
    let matchedActions = needle.isEmpty
      ? actions
      : actions.filter { ($0.title + " " + $0.keywords).lowercased().contains(needle) }

    // The server searches whole conversations, so what it found stays although nothing here
    // shows why.
    let known = model.orderedChats + (needle.isEmpty ? [] : model.list.all.filter { $0.agent != nil })
    var found = known.filter { task in
      needle.isEmpty
        || [task.title, task.prompt, task.target ?? "", task.id]
          .contains { $0.lowercased().contains(needle) }
    }
    if !needle.isEmpty {
      let ids = Set(found.map(\.id))
      found += older.filter { !ids.contains($0.id) }
    }
    let chats = found.prefix(needle.isEmpty ? 6 : 30).map { task in
      Item(
        id: "chat:" + task.id, group: needle.isEmpty ? "Recent chats" : "Chats",
        icon: "bubble.left", title: task.title,
        detail: task.target, state: model.state(of: task), agent: task.agent
      ) { model.open(task.id) }
    }
    // While searching, chats come first: that is what a query is usually for.
    return needle.isEmpty ? matchedActions + chats : chats + matchedActions
  }

  private func run(_ item: Item) {
    item.action()
  }

  private func preview() {
    guard model.palette == .themes else { return }
    let items = self.items
    guard items.indices.contains(selected) else { return }
    model.previewTheme = ThemeID(rawValue: String(items[selected].id.dropFirst("theme:".count)))
  }

  private func close() {
    if model.palette == .themes {
      model.previewTheme = nil
      model.palette = .commands
    } else {
      model.palette = nil
    }
  }

  /// The text field keeps the keyboard, so the keys that move through the list are caught here.
  private func install() {
    guard monitor == nil else { return }
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      guard model.palette != nil else { return event }
      let count = items.count
      switch event.keyCode {
      case 125:  // down
        if count > 0 { selected = (selected + 1) % count }
        return nil
      case 126:  // up
        if count > 0 { selected = (selected - 1 + count) % count }
        return nil
      case 36, 76:  // return, enter
        let items = self.items
        if items.indices.contains(selected) { run(items[selected]) }
        return nil
      case 53:  // escape
        close()
        return nil
      case 51 where query.isEmpty && model.palette == .themes:  // delete
        close()
        return nil
      default:
        return event
      }
    }
  }
}

/// Every shortcut on one sheet, opened with ⌘/.
struct ShortcutsView: View {
  @Environment(\.palette) private var palette
  @Environment(AppModel.self) private var model

  static let groups: [(String, [(String, String)])] = [
    (
      "General",
      [
        ("New chat", "⌘N"),
        ("Search chats and commands", "⌘K"),
        ("Settings", "⌘,"),
        ("Change theme", "⇧⌘T"),
        ("Show or hide the sidebar", "⌃⌘S"),
        ("Show or hide the side panel", "⌥⌘B"),
        ("Refresh", "⌘R"),
        ("Keyboard shortcuts", "⌘/"),
      ]
    ),
    (
      "Moving between chats",
      [
        ("Next chat", "⌥⌘↓  or  ⌃⇥"),
        ("Previous chat", "⌥⌘↑  or  ⌃⇧⇥"),
        ("Open the 1st to 9th chat", "⌘1 – ⌘9"),
      ]
    ),
    (
      "In a chat",
      [
        ("Focus the message box", "⌘L"),
        ("Stop the running chat", "⌘."),
        ("Jump to the latest message", "⌘J"),
        ("Choose a model", "⇧⌘M"),
        ("Show or hide details", "⌘I"),
        ("Copy the chat as Markdown", "⇧⌘C"),
        ("Archive the chat", "⇧⌘A"),
      ]
    ),
    (
      "Message box",
      [
        ("Send", "↵"),
        ("New line", "⇧↵"),
        ("Queue for the next turn", "⌘↵"),
        ("Choose a project (new chat)", "⇧⌘O"),
        ("Undo putting something away", "⌘Z"),
        ("Cancel editing a queued message", "Esc"),
      ]
    ),
  ]

  var body: some View {
    ZStack {
      Color.black.opacity(palette.isDark ? 0.45 : 0.2)
        .ignoresSafeArea()
        .onTapGesture { model.shortcutsOpen = false }
      VStack(alignment: .leading, spacing: 0) {
        HStack {
          Text("Keyboard shortcuts")
            .font(.app(16, .medium))
            .foregroundStyle(palette.foreground.color)
          Spacer()
          Button {
            model.shortcutsOpen = false
          } label: {
            Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
          }
          .buttonStyle(.icon(size: 26))
          .help("Close (Esc)")
        }
        .padding(.horizontal, 16)
        .frame(height: 48)
        Hairline()
        ScrollView {
          ShortcutList().padding(16)
        }
      }
      .frame(width: 460)
      .frame(maxHeight: 560)
      .floatingPanel(lifted: true)
      .padding(40)
    }
  }
}

struct ShortcutList: View {
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      ForEach(ShortcutsView.groups, id: \.0) { group in
        VStack(alignment: .leading, spacing: 6) {
          Text(group.0)
            .font(.app(12, .medium))
            .foregroundStyle(palette.mutedForeground.color)
          ForEach(group.1, id: \.0) { shortcut in
            HStack {
              Text(shortcut.0).font(.app(14)).foregroundStyle(palette.foreground.color)
              Spacer()
              Kbd(shortcut.1)
            }
            .frame(height: 24)
          }
        }
      }
    }
  }
}
