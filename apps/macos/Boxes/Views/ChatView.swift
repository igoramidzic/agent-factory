import SwiftUI

/// One chat: its header, the conversation, and the message box docked at the bottom.
struct ChatView: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var position = ScrollPosition(edge: .bottom)
  @State private var pinned = true

  private struct Extent: Equatable {
    var offset: CGFloat
    var content: CGFloat
    var container: CGFloat

    /// Within a few lines of the end counts as following along.
    var atEnd: Bool { offset >= content - container - 48 }
  }

  var body: some View {
    let wide = model.wideWindow
    let panelOpen = chat.panel.state != .closed
    // With nothing to list, the details stay out of the way and nothing offers to show them.
    let detailed = ChatFacts.has(chat)
    // The details stay where they are under an open panel, which covers them.
    let listed = wide && model.detailsOpen && detailed
    let railOpen = listed && !panelOpen
    ChatSplit(chat: chat) { width in
      VStack(spacing: 0) {
        // Room for the toggles, which are held to the corner. An open panel takes it over.
        ChatHeader(chat: chat, reserve: panelOpen ? 0 : (detailed ? 60 : 28))
        // The conversation makes room for the details only where its centred column would
        // run under them: then just enough to clear them.
        conversation
          .padding(
            .trailing,
            railOpen
              ? min(max(0, Layout.column + Layout.sidebarWidth * 2 - width), Layout.sidebarWidth)
              : 0)
          .settled(width: width)
      }
    } under: { size in
      ZStack(alignment: .topTrailing) {
        // Only while shown. Kept out of sight instead, its text would be drawn again on every
        // frame of a slide: see `Reachable`.
        if wide && listed {
          DetailsColumn(chat: chat)
            .frame(maxHeight: max(0, size.height - Layout.headerHeight - 56), alignment: .top)
            .padding(.top, Layout.headerHeight)
            .transition(.opacity)
            .allowsHitTesting(railOpen)
            .accessibilityHidden(!railOpen)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
    } over: {
      // Solid, so the panel's tabs go out of sight behind the buttons as it slides past.
      HeaderToggles(chat: chat, detailed: detailed, railOpen: railOpen)
        .padding(.leading, 4)
        .padding(.trailing, 8)
        .frame(height: Layout.headerHeight - 1)
        .background(palette.background.color, ignoresSafeAreaEdges: [])
        .frame(height: Layout.headerHeight, alignment: .top)
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    .task(id: chat.id) { chat.start() }
    .onChange(of: wide) {
      // The popover is only for where the details do not fit beside the chat.
      if wide { model.detailsPopoverOpen = false }
    }
  }

  private var conversation: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if let task = chat.task {
          PromptBubble(task: task).padding(.bottom, 8)
        }
        ChatThreadView(chat: chat)
      }
      .frame(maxWidth: Layout.column, alignment: .leading)
      .padding(.horizontal, 24)
      .padding(.top, 16)
      .padding(.bottom, 24)
      .frame(maxWidth: .infinity)
    }
    .scrollPosition($position)
    .defaultScrollAnchor(.bottom, for: .initialOffset)
    .onScrollGeometryChange(for: Extent.self) { geometry in
      Extent(
        offset: geometry.contentOffset.y,
        // The container's height already leaves out the dock below, so nothing is added here.
        content: geometry.contentSize.height,
        container: geometry.containerSize.height
      )
    } action: { old, new in
      // Only the reader's own scrolling changes whether the view follows the latest.
      if abs(old.content - new.content) < 0.5 && abs(old.container - new.container) < 0.5 {
        if pinned != new.atEnd { pinned = new.atEnd }
      } else if pinned {
        position.scrollTo(edge: .bottom)
      }
    }
    .onChange(of: chat.revision) {
      if pinned { position.scrollTo(edge: .bottom) }
    }
    .onChange(of: model.jumpToLatest) {
      pinned = true
      withAnimation(.panel) { position.scrollTo(edge: .bottom) }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      ChatDock(chat: chat, pinned: pinned)
    }
  }
}

/// The rows of the conversation. Its own view, so typing in the message box redraws nothing here.
private struct ChatThreadView: View {
  let chat: ChatModel
  @Environment(\.palette) private var palette

  var body: some View {
    let thread = chat.thread
    let live = chat.isLive
    let entries = thread.entries
    VStack(alignment: .leading, spacing: 0) {
      if let error = chat.loadError, entries.isEmpty {
        Label(error, systemImage: "exclamationmark.triangle")
          .font(.app(14))
          .foregroundStyle(palette.negative.color)
          .padding(.vertical, 8)
      } else if !chat.loaded && entries.isEmpty {
        Text("Loading activity…")
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color)
          .padding(.vertical, 8)
      }

      ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
        ThreadEntryView(
          entry: entry,
          live: live && index >= thread.liveFrom,
          afterWork: index > 0 && isWork(entries[index - 1])
        )
        .equatable()
      }

      if let echo = chat.echo {
        MessageBubble(name: echo.queued ? "Queued" : "You", at: echo.at, pending: true) {
          MarkdownView(text: echo.text, hugging: true).equatable()
        }
        .padding(.vertical, 6)
      }

      if let error = chat.task?.error, chat.task?.status == "failed", entries.isEmpty {
        Label(error, systemImage: "xmark.circle")
          .font(.app(14))
          .foregroundStyle(palette.negative.color)
          .padding(.vertical, 8)
      }

      if live && (thread.thinking || entries.isEmpty || chat.echo != nil) {
        Text(chat.task?.status == "queued" && entries.isEmpty ? "Starting" : "Thinking")
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color)
          .shimmer()
          .padding(.vertical, 8)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func isWork(_ entry: ThreadEntry) -> Bool {
    if case .work = entry.kind { true } else { false }
  }
}

// MARK: - Header

/// The details and panel buttons, held to the corner of the room the chat shares with its
/// panel: they stay where they are while the panel opens over them, with its own controls in
/// the same places.
private struct HeaderToggles: View {
  let chat: ChatModel
  let detailed: Bool
  let railOpen: Bool
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    @Bindable var model = model
    let open = chat.panel.state != .closed
    let full = chat.panel.state == .full
    HStack(spacing: 4) {
      if open {
        // The panel covers the details, so their button gives its place to the one that
        // fills the page with the panel.
        if model.wideWindow {
          Button {
            model.setPanel(full ? .open : .full)
          } label: {
            Image(
              systemName: full
                ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"
            )
            .font(.system(size: 11, weight: .medium))
          }
          .buttonStyle(.icon(size: 28))
          .help(full ? "Restore (Esc)" : "Maximize")
          .accessibilityLabel(full ? "Restore panel" : "Maximize panel")
        }
      } else if detailed {
        let pressed = model.wideWindow ? railOpen : model.detailsPopoverOpen
        Button {
          if !model.floating.closedByThisPress("details") { model.toggleDetails() }
        } label: {
          Image(systemName: "list.bullet").font(.system(size: 13))
        }
        .buttonStyle(.icon(size: 28))
        .background(pressed ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
        .help(
          model.wideWindow
            ? (railOpen ? "Hide chat details (⌘I)" : "Show chat details (⌘I)")
            : "Chat details (⌘I)"
        )
        .accessibilityLabel("Chat details")
        .floating(
          isPresented: $model.detailsPopoverOpen, id: "details", placement: .below(.trailing)
        ) {
          DetailsPopover(chat: chat)
        }
      }
      let waiting = open ? ChatState.none : chat.side.leadState(tabs: chat.tabs.map(\.id))
      Button {
        model.togglePanel()
      } label: {
        Image(systemName: "sidebar.right").font(.system(size: 14))
      }
      .buttonStyle(.icon(size: 28))
      .background(open ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
      // What a side chat in the closed panel has to say.
      .overlay(alignment: .topTrailing) {
        if waiting != .none { ChatStateGlyph(state: waiting).scaleEffect(0.8) }
      }
      .help(open ? "Hide panel (⌥⌘B)" : "Show panel (⌥⌘B)")
      .accessibilityLabel(
        open ? "Hide panel" : "Show panel" + (waiting.label.map { ", side chat: " + $0 } ?? ""))
    }
    // The buttons change at once: they do not slide or fade with the panel.
    .transaction { $0.animation = nil }
  }
}

private struct ChatHeader: View {
  let chat: ChatModel
  /// Room kept clear at the end for the toggles drawn over the corner.
  var reserve: CGFloat = 0
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    PaneHeader(divider: true) {
      if let task = chat.task {
        if let target = model.projectName(of: task) ?? task.target {
          HStack(spacing: 6) {
            Image(systemName: "folder").font(.system(size: 12))
            Text(target).font(.app(14)).lineLimit(1).truncationMode(.middle)
            Text("/").font(.app(14))
          }
          .foregroundStyle(palette.mutedForeground.color)
          .layoutPriority(-1)
        }
        Text(task.title)
          .font(.app(15, .medium))
          .foregroundStyle(palette.foreground.color)
          .lineLimit(1)
          .truncationMode(.tail)
        optionsMenu(task)
        Spacer(minLength: 12)
        status(task)
        if let result = task.result, let url = result.url.flatMap(URL.init(string:)) {
          Link(destination: url) {
            Label(
              result.kind == "pull_request" ? "View pull request" : "View branch",
              systemImage: "arrow.up.right")
          }
          .buttonStyle(.app(.outline, height: 28, fontSize: 13))
        }
      } else {
        Spacer()
      }
      Color.clear.frame(width: reserve, height: 1)
    }
  }

  private func optionsMenu(_ task: TaskDto) -> some View {
    MenuButton(
      id: "chat-options", width: 224,
      entries: {
        var entries: [MenuEntry] = [
          .item("Archive", icon: "archivebox", shortcut: "⇧⌘A", disabled: task.isLive) {
            Task { await model.archive(task) }
          },
          .separator,
        ]
        if let branch = task.result?.branch {
          entries.append(
            .item("Copy branch", icon: "arrow.triangle.branch") {
              model.copy(branch, message: "Branch copied")
            })
        }
        entries += [
          .item("Copy chat ID", icon: "number") { model.copy(task.id, message: "Chat ID copied") },
          .item("Copy as Markdown", icon: "doc.text", shortcut: "⇧⌘C") {
            model.copy(chat.markdown(), message: "Chat copied as Markdown")
          },
        ]
        return entries
      }
    ) { open in
      Image(systemName: "ellipsis")
        .font(.system(size: 13, weight: .medium))
        .foregroundStyle(palette.mutedForeground.color)
        .frame(width: 28, height: 28)
        .background(open ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .fixedSize()
    .help("Chat options")
    .accessibilityLabel("Chat options")
  }

  @ViewBuilder
  private func status(_ task: TaskDto) -> some View {
    if task.cancelling == true {
      Text("Cancelling…").font(.app(13)).foregroundStyle(palette.mutedForeground.color)
    } else if task.isLive {
      HStack(spacing: 8) {
        Text(task.status == "queued" ? "Starting" : "Working")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .shimmer()
        if let started = Format.date(chat.turnStartedAt) {
          TimelineView(.periodic(from: started, by: 1)) { context in
            Text(Format.elapsed(context.date.timeIntervalSince(started) * 1000))
              .font(.mono(12))
              .foregroundStyle(palette.mutedForeground.color)
          }
        }
      }
      .fixedSize()
    } else if task.status == "failed" {
      Label("Failed", systemImage: "xmark.octagon")
        .font(.app(13))
        .foregroundStyle(palette.negative.color)
        .fixedSize()
    }
  }
}

