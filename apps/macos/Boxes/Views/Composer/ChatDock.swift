import SwiftUI

/// Everything pinned under the conversation: the jump button, and the message box or why there is
/// none. Follows the web app's `chat-box.tsx`.
struct ChatDock: View {
  let chat: ChatModel
  let pinned: Bool
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  /// A queued message is being steered, edited or removed.
  @State private var acting = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !pinned {
        Button {
          model.jumpToLatest += 1
        } label: {
          Label("Jump to latest", systemImage: "arrow.down")
        }
        .buttonStyle(.app(.outline, height: 28, fontSize: 13))
        .frame(maxWidth: .infinity)
        .padding(.bottom, 8)
        .transition(.opacity.combined(with: .offset(y: 6)))
      }
      if let task = chat.task {
        content(task)
      } else if !chat.missing {
        arriving
      }
    }
    .frame(maxWidth: Layout.column)
    .padding(.horizontal, 24)
    .padding(.bottom, 12)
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
    .onAppear(perform: serveFiles)
    .task(id: moment) {
      if moment.free { await chat.feedback.considerAsking(quiet: model.checkInQuiet) }
    }
    // The next chat is no place for what was attached here.
    .onDisappear { if chat.sending == nil { chat.files.leave() } }
  }

  private func serveFiles() {
    let chat = chat
    chat.files.serve(.init(model.client)) { [weak chat] in
      guard let chat, let task = chat.task else { return .init(accepts: false) }
      return .init(
        accepts: task.isConversation && !chat.isSetup && task.chat != nil && task.agent == nil
          && task.reviewOnly == nil && task.historyOnly != true && chat.editingQueued == nil
          && !chat.cancelling && !chat.changes.locked && chat.sending == nil,
        images: chat.takesImages,
        restriction: chat.isLive
          ? "Wait for the current reply to finish before sending files." : nil)
    }
  }

  // MARK: Asking how it goes

  /// Shown on top of the box while no messages wait in line.
  private var checkIn: AnyView? {
    chat.feedback.asking ? AnyView(SessionCheckIn(chat: chat)) : nil
  }

  /// What asking about the chat waits for: an answer that is there, and somebody who is not in
  /// the middle of something, such as writing a message.
  private struct Moment: Equatable {
    var free: Bool
    var status: String?
    var turns: Int?
  }

  private var moment: Moment {
    Moment(
      free: chat.loaded && chat.activity.queuedMessages.isEmpty && chat.sending == nil
        && chat.draft.isEmpty && chat.files.isEmpty && chat.decision == nil,
      status: chat.task?.status, turns: chat.task?.turns)
  }

  /// Under the box at the left, in one row with the model.
  private var place: AnyView { AnyView(ChatPlace(chat: chat)) }

  // MARK: The box, or why there is none

  /// The box stays on screen while a chat arrives. It takes no message yet.
  private var arriving: some View {
    @Bindable var chat = chat
    return ComposerBox(
      text: $chat.draft,
      placeholder: "Send a message…",
      focusToken: model.focusComposer,
      onSubmit: {},
      slim: true,
      isReadOnly: true,
      label: "Message the agents",
      action: ComposerAction(text: trimmed(chat.draft)),
      place: place
    ) {
      EmptyView()
    }
  }

  @ViewBuilder
  private func content(_ task: TaskDto) -> some View {
    if let agent = task.agent {
      // It takes word only from the chat that started it.
      notice("Sub-agents take messages only from the chat that started them.") {
        link("Open the main chat") { model.open(agent.parentId) }
        if task.isLive {
          Spacer(minLength: 0)
          Button {
            Task { await chat.cancel() }
          } label: {
            Label("Stop sub-agent", systemImage: "square")
          }
          .buttonStyle(.app(.outline, height: 28, fontSize: 13))
          .disabled(chat.cancelling)
        }
      }
    } else if let review = task.reviewOnly {
      notice("Ask about this merge request in Reviews.") {
        link("Open the review") { model.route = .reviews(review) }
      }
    } else if task.historyOnly == true {
      notice("This task is read-only.") { link("Start a new chat") { model.newChat() } }
    } else {
      if chat.editingQueued == nil { warnings(task) }
      if chat.editingQueued != nil {
        editor(task)
      } else if let plan = chat.decision {
        decision(plan, task)
      } else {
        composer(task)
      }
      if let error = chat.sendError {
        Text(error)
          .font(.app(13))
          .foregroundStyle(palette.negative.color)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, 6)
      }
    }
  }

  private func notice<Content: View>(
    _ text: String, @ViewBuilder content: () -> Content
  ) -> some View {
    HStack(spacing: 8) {
      Text(text).fixedSize(horizontal: false, vertical: true)
      content()
    }
    .font(.app(14))
    .foregroundStyle(palette.mutedForeground.color)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.bottom, 8)
  }

  private func link(_ title: String, action: @escaping () -> Void) -> some View {
    Button(action: action) { Text(title).underline().contentShape(Rectangle()) }
      .buttonStyle(.plain)
      .pointerStyle(.link)
  }

  /// What the next message comes with, over the box.
  @ViewBuilder
  private func warnings(_ task: TaskDto) -> some View {
    if chat.modelChoice?.unavailable == true {
      Text("This model is unavailable. Choose another model to continue.")
        .font(.app(13))
        .foregroundStyle(palette.negative.color)
        .padding(.bottom, 8)
    } else if let from = task.model, let to = chat.modelChoice?.choice.model, from != to {
      PendingModelChange(from: from, to: to)
    }
    if task.chat?.unisolatedCommands == true {
      ServiceCommandWarning().padding(.bottom, 8)
    }
    if chat.isSetup { ProjectSetupActions(chat: chat).padding(.bottom, 8) }
  }

  // MARK: Writing to the chat

  private func trimmed(_ text: String) -> String {
    text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Plugins and skills can be named.
  private var names: Bool { chat.task?.isConversation == true && !chat.isSetup }

  private func scope(_ task: TaskDto) -> FileScope {
    var repositories = (task.chat?.repositories ?? []).map(\.ref)
    if task.chat?.repositories == nil, let tla = task.tla, let repo = task.repo {
      repositories = [RepoRef(tla: tla, repo: repo)]
    }
    return FileScope(
      repositories: repositories,
      chat: .init(
        id: task.id, version: task.chat?.scopeVersion ?? 0,
        revision: chat.savedSeq ?? task.turns ?? 0))
  }

  private func placeholder(_ task: TaskDto) -> String {
    if chat.isSetup { return "Describe what your setup needs…" }
    if chat.cancelling { return "Cancelling task…" }
    if task.status == "cancelled" { return "Add instructions before resuming (optional)" }
    if chat.planMode?.planning == true && !task.isLive { return "Describe what to plan…" }
    return chat.canQueue ? "⌘↵ to queue" : "Send a message…"
  }

  /// How the chat works: the model, and plan mode while it is on.
  private func settings(_ task: TaskDto) -> AnyView {
    @Bindable var model = model
    let sending = chat.sending != nil
    return AnyView(
      HStack(spacing: 4) {
        if task.chat?.models != nil {
          ModelPicker(
            read: { chat.modelValue }, inChat: true, disabled: sending,
            onChange: {
              chat.selection = ModelSelection($0)
              chat.sendError = nil
            },
            isOpen: $model.modelPickerOpen)
        }
        if chat.planMode?.on == true {
          PlanModeButton { chat.leavePlanning() }.disabled(sending)
        }
      })
  }

  /// In place of the box while a plan waits.
  private func decision(_ plan: ProposedPlan, _ task: TaskDto) -> some View {
    @Bindable var chat = chat
    let send = { () -> Void in Task { await chat.send() } }
    return VStack(alignment: .leading, spacing: 0) {
      PlanApproval(
        chat: chat, plan: plan, busy: chat.busy || chat.cancelling || chat.changes.locked,
        send: send
      ) { back, waits in
        ComposerBox(
          text: $chat.draft,
          placeholder: "What should change?",
          focusToken: model.focusComposer,
          onSubmit: send,
          onEscape: {
            back()
            return true
          },
          isReadOnly: waits,
          label: "Plan feedback",
          scope: scope(task),
          plugins: names,
          files: chat.files,
          dictates: true
        ) {
          EmptyView()
        }
      }
      // Another plan starts over, and so does another chat.
      .id("\(chat.id):\(plan.seq)")
      ComposerFooter(settings: settings(task), contextMeter: chat.activity.context) { place }
    }
  }

  private func composer(_ task: TaskDto) -> some View {
    @Bindable var chat = chat
    let publishing = chat.changes.publishing
    let locked = chat.changes.locked
    let sending = chat.sending != nil
    let queued = chat.activity.queuedMessages
    let text = trimmed(chat.draft)
    let offers = chat.offers
    let answer = offers.answer.map(String.init)
    var suggestion: ComposerBox<EmptyView>.Suggestion?
    if let prompt = offers.prompt, !chat.dismissed(.message, answer),
      chat.modelChoice?.unavailable != true
    {
      suggestion = .init(text: prompt) { chat.dismiss(.message, answer) }
    }
    let stops = task.isLive || publishing || sending
    let action = ComposerAction(
      text: publishing ? "" : text,
      busy: sending,
      disabled: chat.cancelling || (locked && !publishing),
      resume: task.status == "cancelled" && !publishing,
      canSend: chat.canSend,
      onStop: stops ? { Task { await chat.cancel() } } : nil,
      stopping: chat.stopAsked || chat.cancelling)
    let waiting = AnyView(
      MessageQueueView(
        messages: queued,
        planning: task.chat?.planning == true,
        busy: acting || chat.cancelling || locked || sending,
        steer: { seq in act { await chat.steerQueued(seq) } },
        remove: { seq in act { await chat.removeQueued(seq) } },
        edit: { chat.beginEdit($0) }))
    return ComposerBox(
      text: $chat.draft,
      placeholder: placeholder(task),
      focusToken: model.focusComposer,
      isEnabled: !chat.cancelling && !locked && !chat.setup.saving,
      onSubmit: { Task { await chat.send() } },
      onQueue: chat.canQueue ? { Task { await chat.send(queue: true) } } : nil,
      slim: true,
      isReadOnly: sending,
      // The suggestion comes with the history, a moment after the chat.
      settling: !chat.loaded,
      label: "Message the agents",
      suggestion: suggestion,
      commands: commands(task),
      scope: scope(task),
      plugins: names,
      files: names && task.chat != nil ? chat.files : nil,
      action: action,
      card: queued.isEmpty ? checkIn : waiting,
      place: place,
      settings: settings(task),
      contextMeter: chat.activity.context
    ) {
      EmptyView()
    }
  }

  /// One thing at a time with the messages in line.
  private func act(_ work: @escaping () async -> Void) {
    guard !acting else { return }
    acting = true
    Task {
      await work()
      acting = false
    }
  }

  /// A queued message is edited in the same box. What was being typed stays as it is.
  private func editor(_ task: TaskDto) -> some View {
    @Bindable var chat = chat
    let queued = chat.activity.queuedMessages
    let available = queued.contains { $0.seq == chat.editingQueued }
    let others = queued.filter { $0.seq != chat.editingQueued }
    let ready = available && !acting && !trimmed(chat.queuedText).isEmpty
    let save = { if ready { act { await chat.saveQueued() } } }
    return ComposerBox(
      text: $chat.queuedText,
      placeholder: "Edit queued message…",
      focusToken: model.focusComposer,
      onSubmit: save,
      onQueue: save,
      onEscape: {
        chat.cancelEdit()
        return true
      },
      slim: true,
      isReadOnly: acting,
      label: "Message the agents",
      scope: scope(task),
      plugins: names,
      card: others.isEmpty
        ? nil
        : AnyView(MessageQueueView(messages: others, busy: true, steer: { _ in }, remove: { _ in })),
      place: AnyView(
        Text(
          available
            ? "Editing queued message"
            : "This message has left the queue. You can still copy your edits."
        )
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.leading, 4))
    ) {
      Button("Cancel") { chat.cancelEdit() }
        .buttonStyle(.app(.ghost, height: 28, padding: 10, fontSize: 13))
        .disabled(acting)
      Button("Save", action: save)
        .buttonStyle(.app(.primary, height: 28, padding: 10, fontSize: 13))
        .disabled(!ready)
    }
  }

  /// What a slash offers, in the order of the web app's `chat-actions.tsx`.
  private func commands(_ task: TaskDto) -> [SlashCommand] {
    let live = task.isLive
    var commands = [
      SlashCommand(
        name: "/changes", label: "View changes", keywords: ["diff", "files", "edits"],
        icon: "plus.forwardslash.minus"
      ) { model.openChanges() },
      SlashCommand(
        name: "/archive", label: live ? "Archive it once it has stopped" : "Archive this chat",
        keywords: ["hide", "done"], icon: "archivebox", disabled: live
      ) { Task { await model.archive(task) } },
      SlashCommand(
        name: "/copy-link", label: "Copy private link", keywords: ["link", "url"], icon: "link"
      ) { model.copyLink(to: task.id) },
    ]
    if chat.offers(.sideChat) {
      commands.append(
        SlashCommand(
          name: "/side-chat", label: "Start side chat",
          keywords: ["btw", "sidechat", "side chat", "aside", "by the way"], icon: "bubble.left"
        ) { model.openPanel(.sideChat) })
    }
    if chat.modelChoice != nil { commands.append(.model(model)) }
    if let mode = chat.planMode { commands.append(.plan(on: mode.on) { chat.setPlanning($0) }) }
    if live {
      commands.append(
        SlashCommand(
          name: "/stop", label: "Stop task", keywords: ["cancel", "interrupt"], icon: "square"
        ) { Task { await chat.cancel() } })
    }
    if names {
      commands.append(
        SlashCommand(
          name: "/share", label: "Share chat", keywords: ["link", "read-only", "colleague"],
          icon: "square.and.arrow.up"
        ) { model.sharing = task.id })
    }
    commands.append(
      SlashCommand(
        name: "/new", label: "New chat",
        keywords: ["go to tasks", "go to your tasks", "start a task", "home", "compose"],
        icon: "square.and.pencil"
      ) { model.newChat() })
    return commands
  }
}

extension SlashCommand {
  /// Opens the model control of the page.
  @MainActor
  static func model(_ model: AppModel) -> SlashCommand {
    SlashCommand(
      name: "/model", label: "Model settings", keywords: ["thinking", "effort", "settings"],
      icon: "slider.horizontal.3"
    ) { model.modelPickerOpen = true }
  }
}

/// Before a message that goes to another model. Follows the web app's `model-change.tsx`.
private struct PendingModelChange: View {
  let from: String
  let to: String
  @Environment(\.palette) private var palette

  var body: some View {
    let names = ModelLadder.names([from, to])
    let before = names[from] ?? modelName(from)
    let after = names[to] ?? modelName(to)
    let distinct = before != after
    HStack(spacing: 16) {
      Hairline()
      HStack(spacing: 8) {
        Image(systemName: "cube").font(.system(size: 12)).accessibilityHidden(true)
        Text(
          "Switching from \(distinct ? before : from) to \(distinct ? after : to) with your next message."
        )
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        HoverTip(width: 288) { _ in
          Text(
            "Switching models can affect response quality. Earlier messages may be summarized to fit the new model’s context window."
          )
        } label: {
          Image(systemName: "info.circle").font(.system(size: 12))
        }
        .padding(.horizontal, -6)
        .accessibilityLabel("About switching models")
      }
      .layoutPriority(1)
      Hairline()
    }
    .font(.app(14))
    .foregroundStyle(palette.mutedForeground.color)
    .padding(.vertical, 8)
    .zIndex(1)
  }
}

/// Where commands do not run in a box of their own.
struct ServiceCommandWarning: View {
  @Environment(\.palette) private var palette

  var body: some View {
    Text(
      "Commands run inside the service and can access its files, credentials and network. Only use trusted code."
    )
    .font(.app(13))
    .foregroundStyle(palette.warning.color)
    .fixedSize(horizontal: false, vertical: true)
  }
}
