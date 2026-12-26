import SwiftUI

/// A small ring showing how full the agent's context is.
struct ContextMeter: View {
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

/// Everything pinned under the conversation: the jump button, queued messages and the
/// message box.
struct ChatDock: View {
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
        if chat.isSetup { ProjectSetupActions(chat: chat) }
        composer(task, chat: chat, model: model)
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

  private func placeholder(_ task: TaskDto) -> String {
    if chat.isSetup { return "Describe what your setup needs…" }
    if task.cancelling == true { return "Cancelling task…" }
    if task.status == "cancelled" { return "Add instructions before resuming (optional)" }
    return task.isLive ? "⌘↵ to queue" : "Send a message…"
  }

  @ViewBuilder
  private func composer(_ task: TaskDto, chat: ChatModel, model: AppModel) -> some View {
    @Bindable var chat = chat
    @Bindable var model = model
    let editing = chat.editingQueued != nil
    let empty = chat.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let live = task.isLive
    ComposerBox(
      text: editing ? $chat.queuedText : $chat.draft,
      placeholder: chat.editingQueued != nil ? "Edit the queued message…" : placeholder(task),
      focusToken: model.focusComposer,
      isEnabled: task.cancelling != true && !chat.setup.saving,
      onSubmit: { Task { if editing { await chat.saveQueued() } else { await chat.send() } } },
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
          read: { chat.modelValue }, inChat: true, disabled: chat.sending != nil,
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
          busy: chat.sending != nil,
          label: task.status == "cancelled" ? (empty ? "Resume task" : "Send and resume") : "Send message"
        ) {
          Task { if editing { await chat.saveQueued() } else { await chat.send() } }
        }
        .disabled(!editing && !chat.canSend)
      }
    }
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
