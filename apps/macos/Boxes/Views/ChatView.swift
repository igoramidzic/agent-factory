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
    let panelOpen = chat.panel != .closed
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
    // The files are read for the details once a finished task leaves it unknown what changed.
    .task(id: chat.task?.status) {
      if let task = chat.task, !task.isConversation, !task.isLive, chat.changes == nil,
        chat.activity.changes == nil
      {
        await chat.loadChanges()
      }
    }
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
          live: live && (entry.isTools ? index >= thread.liveFrom : index == entries.count - 1),
          afterWork: index > 0 && isWork(entries[index - 1]),
          requester: chat.requester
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
    let open = chat.panel != .closed
    let full = chat.panel == .full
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
      Button {
        model.togglePanel()
      } label: {
        Image(systemName: "sidebar.right").font(.system(size: 14))
      }
      .buttonStyle(.icon(size: 28))
      .background(open ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
      .help(open ? "Hide panel (⌥⌘B)" : "Show panel (⌥⌘B)")
      .accessibilityLabel(open ? "Hide panel" : "Show panel")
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
        if let target = task.target {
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
        var entries: [MenuEntry] = []
        if task.isMine {
          entries += [
            .item("Archive", icon: "archivebox", shortcut: "⇧⌘A", disabled: task.isActive) {
              Task { await model.archive(task) }
            },
            .separator,
          ]
        }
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
        Text(Steps.nowDoing(task, step: chat.activity.step))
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
        if let context = chat.activity.context { ContextMeter(context: context) }
      }
      .fixedSize()
    } else if task.displayStatus == "awaiting_input" {
      Label("Needs input", systemImage: "questionmark.circle")
        .font(.app(13))
        .foregroundStyle(palette.primary.color)
        .fixedSize()
    } else if task.status == "failed" {
      Label("Failed", systemImage: "xmark.octagon")
        .font(.app(13))
        .foregroundStyle(palette.negative.color)
        .fixedSize()
    }
  }
}

/// A small ring showing how full the agent's context is.
private struct ContextMeter: View {
  let context: AgentContext
  @Environment(\.palette) private var palette

  var body: some View {
    let fraction = min(1, Double(context.used) / Double(max(context.limit, 1)))
    let percent = Int((fraction * 100).rounded())
    ZStack {
      Circle().stroke(palette.border.color, lineWidth: 2)
      Circle()
        .trim(from: 0, to: fraction)
        .stroke(
          (fraction >= 0.9 ? palette.warning : palette.mutedForeground).color,
          style: StrokeStyle(lineWidth: 2, lineCap: .butt)
        )
        .rotationEffect(.degrees(-90))
    }
    .frame(width: 14, height: 14)
    .help(
      "\(percent)% used (\(100 - percent)% left)\n≈ \(Format.tokens(context.used)) / \(Format.tokens(context.limit)) tokens"
    )
  }
}

// MARK: - Dock

/// Everything pinned under the conversation: the jump button, a pending question, queued
/// messages and the message box.
private struct ChatDock: View {
  let chat: ChatModel
  let pinned: Bool
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    @Bindable var chat = chat
    @Bindable var model = model
    VStack(alignment: .leading, spacing: 8) {
      if !pinned {
        Button {
          model.jumpToLatest += 1
        } label: {
          Label("Jump to latest", systemImage: "arrow.down")
        }
        .buttonStyle(.app(.outline, height: 28, fontSize: 13))
        .frame(maxWidth: .infinity)
        .transition(.opacity.combined(with: .offset(y: 6)))
      }

      if let task = chat.task {
        if task.status == "awaiting_input", task.isMine {
          if let questions = task.clarificationQuestions, questions.count > 1 {
            QuestionForm(chat: chat, questions: questions, inputId: task.pendingInput?.id)
          } else if let input = task.pendingInput {
            PendingInputCard(chat: chat, input: input)
          }
        }
        if !chat.activity.queuedMessages.isEmpty {
          MessageQueueView(chat: chat)
        }
        if chat.modelChoice?.unavailable == true {
          Label(
            "This model is unavailable. Choose another model to continue.",
            systemImage: "exclamationmark.circle"
          )
          .font(.app(13))
          .foregroundStyle(palette.negative.color)
        }
        if let error = chat.sendError {
          Label(error, systemImage: "exclamationmark.circle")
            .font(.app(13))
            .foregroundStyle(palette.negative.color)
            .fixedSize(horizontal: false, vertical: true)
        }
        if task.isMine {
          composer(task, chat: chat, model: model)
        }
      }
    }
    .frame(maxWidth: Layout.column)
    .padding(.horizontal, 24)
    .padding(.bottom, 16)
    .frame(maxWidth: .infinity)
    .background(alignment: .top) {
      // The conversation fades out behind the box instead of being cut off by it.
      VStack(spacing: 0) {
        LinearGradient(
          colors: [palette.background.color.opacity(0), palette.background.color],
          startPoint: .top, endPoint: .bottom
        )
        .frame(height: 24)
        .offset(y: -24)
        palette.background.color.padding(.top, -24)
      }
      .allowsHitTesting(false)
    }
    .animation(.quick, value: pinned)
  }

  @ViewBuilder
  private func composer(_ task: TaskDto, chat: ChatModel, model: AppModel) -> some View {
    @Bindable var chat = chat
    @Bindable var model = model
    let empty = chat.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let live = task.isLive
    ComposerBox(
      text: $chat.draft,
      placeholder: chat.editingQueued != nil ? "Edit the queued message…" : chat.placeholder,
      focusToken: model.focusComposer,
      isEnabled: task.cancelling != true,
      onSubmit: { Task { await chat.send() } },
      onQueue: live ? { Task { await chat.send(queue: true) } } : nil,
      onEscape: {
        guard chat.editingQueued != nil else { return false }
        chat.cancelEdit()
        return true
      }
    ) {
      if chat.editingQueued != nil {
        Text("Editing a queued message")
          .font(.app(12))
          .foregroundStyle(palette.mutedForeground.color)
        Kbd("Esc")
      }
      Spacer()
      if task.chat?.models != nil, chat.editingQueued == nil {
        ModelPicker(
          read: { chat.modelValue }, inChat: true, disabled: chat.sending,
          onChange: { chat.selection = ModelSelection($0) },
          isOpen: $model.modelPickerOpen
        )
      }
      if live && !empty && chat.editingQueued == nil && task.isConversation {
        Button {
          Task { await chat.send(queue: true) }
        } label: {
          HStack(spacing: 6) {
            Text("Queue")
            Text("⌘↵").foregroundStyle(palette.mutedForeground.color)
          }
        }
        .buttonStyle(.app(.ghost, height: 28, padding: 8, fontSize: 13))
        .help("Send after the current turn")
      }
      if live && empty {
        SendButton(busy: task.cancelling == true, stop: true, label: "Stop (⌘.)") {
          Task { await chat.cancel() }
        }
      } else {
        SendButton(
          busy: chat.sending,
          label: task.status == "cancelled" ? (empty ? "Resume task" : "Send and resume") : "Send message"
        ) {
          Task { await chat.send() }
        }
        .disabled(!chat.canSend)
      }
    }
  }
}

/// A question the chat is waiting on, with its choices as buttons.
private struct PendingInputCard: View {
  let chat: ChatModel
  let input: InputRequest
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Label {
        Text("Needs your answer").font(.app(13, .medium))
      } icon: {
        Image(systemName: "questionmark.circle").font(.system(size: 13))
      }
      .foregroundStyle(palette.primary.color)
      ScrollView {
        MarkdownView(text: input.question, size: 14).equatable()
      }
      .frame(maxHeight: 180)
      .fixedSize(horizontal: false, vertical: true)
      if !input.options.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(input.options) { option in
            Button {
              Task { await chat.reply(inputId: input.id, choice: option.id, text: chat.draft) }
            } label: {
              VStack(alignment: .leading, spacing: 2) {
                Text(option.label).font(.app(14, .medium))
                if let description = option.description {
                  Text(description)
                    .font(.app(13))
                    .foregroundStyle(palette.mutedForeground.color)
                    .multilineTextAlignment(.leading)
                }
              }
              .foregroundStyle(palette.foreground.color)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 10)
              .padding(.vertical, 7)
              .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
              .rowHighlight()
            }
            .buttonStyle(.plain)
            .disabled(chat.sending)
          }
        }
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.primary.color.opacity(0.4), lineWidth: 1) }
  }
}

/// Several questions at once, answered one page at a time.
private struct QuestionForm: View {
  let chat: ChatModel
  let questions: [ClarificationQuestion]
  let inputId: String?
  @Environment(\.palette) private var palette
  @State private var page = 0
  @State private var answers: [Int: String] = [:]
  @State private var custom = ""

  private var complete: Bool { questions.indices.allSatisfy { !(answers[$0] ?? "").isEmpty } }

  var body: some View {
    let question = questions[min(page, questions.count - 1)]
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Label {
          Text("Needs your answer").font(.app(13, .medium))
        } icon: {
          Image(systemName: "questionmark.circle").font(.system(size: 13))
        }
        .foregroundStyle(palette.primary.color)
        Spacer()
        Text("\(page + 1) of \(questions.count)")
          .font(.mono(12))
          .foregroundStyle(palette.mutedForeground.color)
      }
      MarkdownView(text: question.question, size: 14).equatable()
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(question.options.enumerated()), id: \.offset) { _, option in
          let chosen = answers[page] == option
          Button {
            answers[page] = option
            custom = ""
            if page < questions.count - 1 { page += 1 }
          } label: {
            HStack {
              Text(option).font(.app(14)).multilineTextAlignment(.leading)
              Spacer()
              if chosen {
                Image(systemName: "checkmark").font(.system(size: 11, weight: .semibold))
              }
            }
            .foregroundStyle(palette.foreground.color)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .overlay {
              Rectangle().strokeBorder(
                (chosen ? palette.primary : palette.border).color, lineWidth: 1)
            }
            .rowHighlight(current: chosen)
          }
          .buttonStyle(.plain)
        }
        TextField("Something else…", text: $custom)
          .textFieldStyle(.plain)
          .font(.app(14))
          .padding(.horizontal, 10)
          .frame(height: 32)
          .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
          .onChange(of: custom) {
            if !custom.isEmpty { answers[page] = custom }
          }
          .onSubmit { if page < questions.count - 1 { next() } }
      }
      HStack(spacing: 8) {
        Button("Back") { move(to: page - 1) }
          .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
          .disabled(page == 0)
        Spacer()
        if page < questions.count - 1 {
          Button("Next") { next() }
            .buttonStyle(.app(.outline, height: 28, fontSize: 13))
        }
        Button("Send answers") {
          let text = questions.indices
            .map { "\($0 + 1). \(answers[$0] ?? "")" }
            .joined(separator: "\n")
          Task { await chat.reply(inputId: inputId, choice: nil, text: text) }
        }
        .buttonStyle(.app(.primary, height: 28, fontSize: 13))
        .disabled(!complete || chat.sending)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.primary.color.opacity(0.4), lineWidth: 1) }
  }

  private func next() { move(to: page + 1) }

  private func move(to index: Int) {
    page = min(max(index, 0), questions.count - 1)
    let known = answers[page] ?? ""
    custom = questions[page].options.contains(known) ? "" : known
  }
}

/// Messages waiting for the current turn to end.
private struct MessageQueueView: View {
  let chat: ChatModel
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(chat.activity.queuedMessages.enumerated()), id: \.element.id) { index, message in
        if index > 0 { Hairline() }
        HStack(spacing: 8) {
          Image(systemName: "clock")
            .font(.system(size: 11))
            .foregroundStyle(palette.mutedForeground.color)
          Text(message.text)
            .font(.app(13))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.tail)
          Spacer(minLength: 8)
          Button("Steer") { Task { await chat.steerQueued(message.seq) } }
            .buttonStyle(.app(.ghost, height: 24, padding: 6, fontSize: 12))
            .help("Send it now, into the turn in progress")
          Button {
            chat.beginEdit(message)
          } label: {
            Image(systemName: "pencil").font(.system(size: 11))
          }
          .buttonStyle(.icon(size: 24))
          .help("Edit message")
          Button {
            Task { await chat.removeQueued(message.seq) }
          } label: {
            Image(systemName: "xmark").font(.system(size: 10, weight: .medium))
          }
          .buttonStyle(.icon(size: 24))
          .help("Remove")
        }
        .padding(.leading, 10)
        .padding(.trailing, 4)
        .frame(height: 32)
        .opacity(chat.editingQueued == message.seq ? 0.5 : 1)
      }
    }
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }
}
