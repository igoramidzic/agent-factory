import AppKit
import SwiftUI

/// Questions beside the chat, in a tab of their own. Nothing goes back to the main chat until
/// it was read and agreed to. Follows the web app's `side-chat.tsx`.
struct SideChatPanel: View {
  let chat: ChatModel
  /// The side chat's ID, also before its first question.
  let id: String
  @Environment(\.palette) private var palette

  var body: some View {
    let side = chat.side!
    Group {
      if side.histories[id] != nil {
        SideConversation(chat: chat, side: side, id: id)
      } else if let error = side.errors[id] {
        VStack(alignment: .leading, spacing: 12) {
          Text(error)
            .font(.app(14))
            .foregroundStyle(palette.foreground.color)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
          Button("Retry") { Task { await side.load(id) } }.buttonStyle(.app(.outline))
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      } else {
        Text("Loading side chat…")
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color)
          .padding(16)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
    }
    .task { await side.load(id) }
    .onAppear { side.show(id) }
    .onDisappear { side.show(nil, instead: id) }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification))
    {
      _ in side.look()
    }
  }
}

private struct SideConversation: View {
  let chat: ChatModel
  let side: SideChats
  let id: String
  @Environment(\.palette) private var palette
  @State private var position = ScrollPosition(edge: .bottom)

  private var historyOnly: Bool { chat.task?.historyOnly == true }

  /// Whatever makes the conversation longer brings its end into view.
  private struct End: Equatable {
    var turns: Int
    var pending: String?
    var reviewing: Bool
    var problem: String?
  }

  var body: some View {
    let turns = side.turns(id)
    let pending = side.asking?.chatId == id ? side.asking : nil
    let problem = side.problem(id)
    VStack(alignment: .leading, spacing: 8) {
      if turns.isEmpty && pending == nil {
        empty
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            ForEach(turns) { turn in entry(turn) }
            if let pending, !turns.contains(where: { $0.id == pending.id }) {
              VStack(alignment: .leading, spacing: 12) {
                SideQuestionBubble(text: pending.question)
                Thinking()
              }
              .padding(.vertical, 12)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .onChange(
          of: End(
            turns: turns.count, pending: pending?.id,
            reviewing: turns.last.map { side.reviewing($0, in: id) } ?? false, problem: problem)
        ) {
          // Once the new rows are there to scroll to.
          DispatchQueue.main.async { position.scrollTo(edge: .bottom) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Side conversation")
      }
      if let problem {
        Text(problem)
          .font(.app(14))
          .foregroundStyle(palette.negative.color)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      composer(pending != nil)
    }
    .padding(.horizontal, 16)
    .padding(.top, 12)
    .padding(.bottom, 16)
    .frame(maxWidth: 768)
    .frame(maxWidth: .infinity)
  }

  private var empty: some View {
    VStack(spacing: 8) {
      Image(systemName: "bubble.left")
        .font(.system(size: 18))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.bottom, 4)
        .accessibilityHidden(true)
      Text("Ask a question on the side")
        .font(.app(14, .medium))
        .foregroundStyle(palette.foreground.color)
      Text(
        historyOnly
          ? "Ask about this task without changing its history."
          : "Uses the main chat’s context. Only requests you confirm go back to the main chat."
      )
      .font(.app(14))
      .foregroundStyle(palette.mutedForeground.color)
      .multilineTextAlignment(.center)
      .lineSpacing(3)
      .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: 288)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func entry(_ turn: SideTurn) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      SideQuestionBubble(text: turn.question)
      if turn.kind == "answer" { MarkdownView(text: turn.text, size: 14).equatable() }
      if turn.sent {
        VStack(alignment: .leading, spacing: 4) {
          if turn.kind == "request" { plain(turn.text) }
          HStack(spacing: 6) {
            Image(systemName: "checkmark").font(.system(size: 10, weight: .medium))
            Text("Sent to main chat").font(.app(12))
          }
          .foregroundStyle(palette.mutedForeground.color)
        }
      } else if historyOnly {
        if turn.kind == "request" { plain(turn.text) }
      } else if side.reviewing(turn, in: id) {
        request(turn)
      } else {
        QuietLink(
          title: turn.kind == "request" ? "Review request" : "Share question with main chat…"
        ) { side.review(turn, true) }
        .disabled(side.busy)
      }
    }
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func plain(_ text: String) -> some View {
    Text(text)
      .font(.app(14))
      .lineSpacing(4)
      .foregroundStyle(palette.foreground.color)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
  }

  /// The exact text that would be sent, and the choice to send it.
  private func request(_ turn: SideTurn) -> some View {
    let blocked = chat.busy
    return VStack(alignment: .leading, spacing: 12) {
      MarkdownView(
        text: "I’d ask the main chat:\n\n" + Quoted.text(SideChats.text(turn)), size: 14
      ).equatable()
      if blocked {
        Text("Wait for the main chat to be ready.")
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color)
      }
      SuggestedStep(
        decline: "Keep here", dismissLabel: "Dismiss request", disabled: side.busy,
        onDecline: { side.review(turn, false) }, onDismiss: { side.review(turn, false) }
      ) {
        Button {
          side.forward(turn, in: id)
        } label: {
          HStack(spacing: 6) {
            if side.busy { Spinner(size: 12) }
            Text("Send to main chat")
          }
        }
        .buttonStyle(.app(.primary, height: 28, padding: 10, fontSize: 13))
        .disabled(side.busy || blocked)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Confirm side chat request")
  }

  private func composer(_ pending: Bool) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      SideComposer(
        text: Binding(
          get: { pending ? "" : side.draft(id) },
          // The question that is being answered stays the draft until it was.
          set: { if !side.busy { side.write($0, in: id) } }),
        busy: pending, locked: side.busy
      ) { side.ask(id) }
      HStack {
        Spacer(minLength: 0)
        SideModelPicker(side: side, id: id)
      }
      .frame(minHeight: 32)
    }
  }
}

private struct SideQuestionBubble: View {
  let text: String
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 0) {
      // At most nine tenths of the width.
      Color.clear.frame(minWidth: 40, maxWidth: .infinity, maxHeight: 0)
      Text(text)
        .font(.app(14))
        .lineSpacing(4)
        .foregroundStyle(palette.foreground.color)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(palette.card.color, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
        .layoutPriority(1)
    }
  }
}

/// Small muted text that acts, underlined while it is pointed at.
struct QuietLink: View {
  let title: String
  let action: () -> Void
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      Text(title)
        .font(.app(12))
        .underline(hovering && isEnabled)
        .foregroundStyle(
          (hovering && isEnabled ? palette.foreground : palette.mutedForeground).color
        )
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
  }
}

private struct SideModelPicker: View {
  let side: SideChats
  let id: String
  @Environment(\.palette) private var palette
  @State private var open = false

  var body: some View {
    if side.choice(id) != nil {
      ModelPicker(
        read: {
          guard let models = side.histories[id]?.models, let choice = side.choice(id)?.choice else {
            return nil
          }
          return ModelPicker.Value(models: models, choice: choice)
        },
        disabled: side.busy, onChange: { side.choose($0, in: id) }, isOpen: $open
      )
      .accessibilityLabel("Side chat model")
    } else {
      Text(side.model(id).map(modelName) ?? "Main chat model")
        .font(.app(12))
        .foregroundStyle(palette.mutedForeground.color)
        .lineLimit(1)
        .padding(.horizontal, 6)
    }
  }
}

/// One row that grows with what is typed, with the button beside it. A field of its own rather
/// than the main message box, which gives the keyboard up while the panel covers the page.
private struct SideComposer: View {
  @Binding var text: String
  /// The question is being answered.
  let busy: Bool
  let locked: Bool
  let ask: () -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @FocusState private var focused: Bool

  private var canAsk: Bool {
    !locked && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    HStack(alignment: .bottom, spacing: 4) {
      TextField(
        "", text: $text,
        prompt: Text("Ask on the side…").foregroundStyle(palette.mutedForeground.color),
        axis: .vertical
      )
      .textFieldStyle(.plain)
      .labelsHidden()
      .accessibilityLabel("Message side chat")
      .font(.app(14))
      .lineSpacing(3)
      .lineLimit(1...12)
      .foregroundStyle(palette.foreground.color)
      .focused($focused)
      // Nothing is typed while a question is being answered.
      .onKeyPress { _ in locked ? .handled : .ignored }
      .onKeyPress(keys: [.return], phases: .down) { press in returned(press) }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)
      SendButton(busy: busy, label: "Ask side chat", action: ask)
        .disabled(!canAsk)
        .padding(.vertical, 2)
    }
    .padding(6)
    .background(palette.composer.color, ignoresSafeAreaEdges: [])
    .overlay {
      Rectangle().strokeBorder(
        focused ? palette.ring.color.opacity(0.6) : palette.input.color, lineWidth: 1)
    }
    .contentShape(Rectangle())
    .onTapGesture { focused = true }
    .onChange(of: focused) { model.panelHasKeyboard = focused }
    .onChange(of: text) { if text.count > 20_000 { text = String(text.prefix(20_000)) } }
    // After the message box has given the keyboard up.
    .onAppear { DispatchQueue.main.async { focused = true } }
    .onDisappear { model.panelHasKeyboard = false }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Side chat")
  }

  /// Return asks. With Shift or Option it breaks the line, as in the message box.
  private func returned(_ press: KeyPress) -> KeyPress.Result {
    let editor = NSApp.keyWindow?.firstResponder as? NSTextView
    // An input method is still composing, and Return is for it.
    if editor?.hasMarkedText() == true { return .ignored }
    if press.modifiers.contains(.shift) || press.modifiers.contains(.option) {
      editor?.insertNewlineIgnoringFieldEditor(nil)
    } else if canAsk {
      ask()
    }
    return .handled
  }
}
