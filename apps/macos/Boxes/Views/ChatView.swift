import SwiftUI

/// One chat: its header, the conversation, and the message box docked at the bottom.
struct ChatView: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var position = ScrollPosition(edge: .bottom)
  @State private var pinned = true
  /// How wide the conversation is, and what of that its scroll bar leaves now.
  @State private var width: CGFloat = 0
  @State private var room: CGFloat = 0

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
    let detailed = ChatFacts.has(chat, model)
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
    .task(id: chat.task?.reviewOnly) { await model.openReview(of: chat) }
    .onChange(of: waiting, initial: true) { model.showWaitingPlan(in: chat) }
    .onChange(of: wide) {
      // The popover is only for where the details do not fit beside the chat.
      if wide { model.detailsPopoverOpen = false }
    }
  }

  /// The plan that waits for a decision, once the history is there to say so.
  private struct Waiting: Equatable {
    var chat: String
    var plan: Int?
  }

  private var waiting: Waiting {
    Waiting(chat: chat.id, plan: chat.loaded ? chat.waitingPlan?.seq : nil)
  }

  /// Room for a scroll bar that does not lie over the conversation. It is kept on both sides,
  /// so the column stays centred over the message box whether or not the bar is there.
  private var gutter: CGFloat {
    NSScroller.preferredScrollerStyle == .legacy
      ? NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy) : 0
  }

  private var conversation: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if chat.isSetup { SetupIntro() }
        if let task = chat.task {
          PromptBubble(task: task, files: chat.openingFiles).padding(.bottom, 8)
        }
        ChatThreadView(chat: chat)
        if !chat.isLive { ChatOutcome(chat: chat).padding(.top, 8) }
      }
      .frame(maxWidth: Layout.column, alignment: .leading)
      .padding(.horizontal, 24)
      .padding(.leading, gutter)
      .padding(.trailing, max(0, gutter - (width - room)))
      .padding(.top, 16)
      .padding(.bottom, 24)
      .frame(maxWidth: .infinity)
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { room = $0 }
      .environment(chat)
    }
    .scrollPosition($position)
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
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
    .fileDrop(chat.files)
  }
}

/// What a chat that sets up a project is for, before it says anything.
private struct SetupIntro: View {
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(spacing: 12) {
      BrandMark(size: 48)
      Text("Project setup")
        .font(.app(16, .medium))
        .foregroundStyle(palette.foreground.color)
      Text(
        "Boxes inspects your repositories and suggests tools and checks. Review the settings before saving them to your project."
      )
      .font(.app(14))
      .multilineTextAlignment(.center)
      .foregroundStyle(palette.mutedForeground.color)
    }
    .frame(maxWidth: 448)
    .padding(.vertical, 20)
    .frame(maxWidth: .infinity)
  }
}

/// The rows of the conversation. Its own view, so typing in the message box redraws nothing here.
private struct ChatThreadView: View {
  let chat: ChatModel
  @Environment(\.palette) private var palette

  var body: some View {
    let thread = chat.thread
    let entries = thread.entries
    let stopping = chat.cancelling
    // Nothing moves while it sums up the conversation so far.
    let compacting = chat.activity.context?.compacting == true
    let live = chat.isLive && !stopping && chat.loadError == nil && !compacting
    let edited = chat.changes.edited
    let files = edited.isEmpty ? nil : thread.filesIndex(seq: chat.lastEdited, live: live)
    // A push within a turn is told once the turn is over.
    let turn = live ? (entries.lastIndex { $0.end != nil } ?? -1) + 1 : entries.count
    VStack(alignment: .leading, spacing: 0) {
      if let error = chat.loadError {
        problem(error, retry: chat.missing ? nil : { chat.start() })
      } else if chat.loaded, entries.isEmpty, edited.isEmpty, !chat.isLive, chat.echo == nil {
        Text("No activity yet.")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .padding(.vertical, 8)
      }

      ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
        if index == files { EditedList(edited: edited) }
        if !(entry.isPublication && index >= turn) {
          ThreadEntryView(
            entry: entry,
            live: live && (entry.runsTogether ? index >= thread.liveFrom : index == entries.count - 1),
            afterWork: index > 0 && entries[index - 1].isWork,
            ended: index < turn,
            unfinished: index + 1 < entries.count && entries[index + 1].isPublishing
          )
          .equatable()
        }
      }
      if files == entries.count { EditedList(edited: edited) }

      if let error = chat.task?.error, !chat.isLive,
        !chat.items.contains(where: { $0.kind.says(error) })
      {
        problem(error)
      }

      if let list = thread.checklist, chat.isLive {
        ChecklistView(checklist: list.checklist, progress: live ? .working : .paused)
          .padding(.vertical, 6)
      }
      if live, thread.thinking || thread.checklist != nil || thread.current != nil
        || entries.isEmpty
      {
        Working(
          run: thread.current, since: thread.checklist?.since,
          label: chat.task?.status == "queued" && entries.isEmpty ? "Starting" : nil
        )
        .padding(.vertical, 6)
      }

      if let echo = chat.echo {
        MessageBubble(
          name: echo.queued ? "Queued" : nil, at: echo.at, pending: true, blank: echo.text.isEmpty
        ) {
          SentText(text: echo.text)
        } files: {
          if !echo.files.isEmpty { EchoFiles(files: echo.files) }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func problem(_ error: String, retry: (() -> Void)? = nil) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: "xmark.circle").font(.system(size: 13))
      Text(error).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      if let retry {
        Spacer(minLength: 0)
        Button("Try again", action: retry)
          .buttonStyle(.app(.outline, height: 28, padding: 10, fontSize: 13))
      }
    }
    .font(.app(14))
    .foregroundStyle(palette.negative.color)
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay { Rectangle().strokeBorder(palette.negative.color.opacity(0.4), lineWidth: 1) }
    .padding(.vertical, 8)
  }
}

/// The files the chat changed, by repository, under the answer that last changed any.
private struct EditedList: View {
  let edited: [ChatChanges.Edited]

  var body: some View {
    VStack(spacing: 12) {
      ForEach(edited) { EditedFiles(edited: $0) }
    }
    .padding(.vertical, 8)
  }
}

extension ThreadEntry {
  /// Rows that several of can still be moving at once.
  fileprivate var runsTogether: Bool {
    switch kind {
    case .tools, .documents, .item(.agents): true
    default: false
    }
  }

  fileprivate var isPublishing: Bool {
    if case .item(.publication(let item)) = kind { item.receipt.isWorking } else { false }
  }
}

extension TimelineItem.Kind {
  /// The conversation already tells of this problem.
  fileprivate func says(_ error: String) -> Bool {
    if case .outcome(_, let text) = self { text == error } else { false }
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
  @State private var renaming = false

  var body: some View {
    PaneHeader(divider: true) {
      if let task = chat.task {
        if let agent = task.agent {
          // A sub-agent's chat says which chat started it, and leads back there.
          let parent = task.parent?.title ?? model.list[agent.parentId]?.title ?? "Main chat"
          Button(parent) { model.open(agent.parentId) }
            .buttonStyle(.plain)
            .font(.app(14))
            .lineLimit(1)
            .foregroundStyle(palette.mutedForeground.color)
            .layoutPriority(-1)
          Image(systemName: "chevron.right")
            .font(.system(size: 10, weight: .medium))
            .foregroundStyle(palette.mutedForeground.color)
          AgentShape(chat: agent.parentId, ordinal: agent.ordinal)
        }
        if renaming {
          RenameField(title: task.title) { next in
            renaming = false
            if let next { Task { await model.rename(task, to: next) } }
          }
        } else {
          Text(task.title)
            .font(.app(15, .medium))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.tail)
            .help(task.title)
            .onTapGesture(count: 2) { if task.agent == nil { renaming = true } }
        }
        optionsMenu(task)
        origin(task)
        Spacer(minLength: 12)
        status(task)
        if task.isConversation, task.agent == nil, !chat.isSetup {
          Button {
            model.sharing = task.id
          } label: {
            Image(systemName: "square.and.arrow.up")
              .font(.system(size: 13))
              .foregroundStyle(palette.mutedForeground.color)
          }
          .buttonStyle(.icon(size: 28))
          .help("Share chat")
          .accessibilityLabel("Share chat")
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
        var entries: [MenuEntry] = []
        if task.agent == nil {
          entries.append(.item("Rename", icon: "pencil") { renaming = true })
        }
        if chat.offers(.sideChat) {
          entries.append(
            .item("Start side chat", icon: "bubble.left") {
              model.openPanel(.sideChat, newID())
            })
        }
        entries += [
          .item(
            "Archive", icon: "archivebox", shortcut: "⇧⌘A",
            disabled: task.isLive || chat.changes.publishing
          ) {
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
          .item("Copy private link", icon: "link") { model.copyLink(to: task.id) },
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

  /// Says so where a chat was not started by hand.
  @ViewBuilder
  private func origin(_ task: TaskDto) -> some View {
    if task.startSource == "mcp" || task.startSource == "automatic" {
      let mcp = task.startSource == "mcp"
      HStack(spacing: 4) {
        Image(systemName: mcp ? "powerplug" : "bolt").font(.system(size: 10))
        Text(mcp ? "MCP" : "Automatic").font(.app(12, .medium))
      }
      .foregroundStyle(palette.primary.color)
      .padding(.horizontal, 6)
      .frame(height: 20)
      .background(palette.primary.color.opacity(0.1), ignoresSafeAreaEdges: [])
      .fixedSize()
      .help(mcp ? "Started by an agent via MCP" : "Merge request automation")
    }
  }

  /// Only what holds it up. What it is doing and how it ended are in the conversation.
  @ViewBuilder
  private func status(_ task: TaskDto) -> some View {
    if chat.cancelling {
      HStack(spacing: 6) {
        Image(systemName: "square").font(.system(size: 10))
        Text("Cancelling…")
      }
      .font(.app(13, .medium))
      .foregroundStyle(palette.mutedForeground.color)
      .padding(.horizontal, 8)
      .frame(height: 24)
      .background(palette.muted.color, ignoresSafeAreaEdges: [])
      .fixedSize()
    } else if task.status == "running", chat.activity.context?.compacting == true {
      (Text("Automatically compacting.").font(.app(13, .medium))
        .foregroundStyle(palette.foreground.color)
        + Text(" This may take a couple of minutes."))
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .lineLimit(1)
        .layoutPriority(-2)
    }
  }
}
