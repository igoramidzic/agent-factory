import AppKit
import SwiftUI

/// What chats remember about the person: on or off, told in plain words, or edited by hand.
/// After the web app's `components/memory-settings.tsx`.
struct MemorySettings: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var adding = false

  var body: some View {
    Group {
      if let memories = model.library.memories {
        content(memories)
      } else if let error = model.library.memoriesError {
        LoadFailure(message: error) { Task { await model.library.loadMemories() } }
      } else {
        Text("Loading memories…")
      }
    }
    // A chat may have changed them since they were last shown.
    .task { await model.library.loadMemories() }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification))
    { _ in Task { await model.library.loadMemories() } }
  }

  private func content(_ list: Memories) -> some View {
    VStack(alignment: .leading, spacing: 32) {
      Text(
        "The agent remembers what you tell it about yourself and how you like to work, and uses it in all your chats. Only you can see your memories."
      )
      .lineSpacing(3)
      .foregroundStyle(palette.mutedForeground.color)
      .fixedSize(horizontal: false, vertical: true)
      MemoryEnabled(enabled: list.enabled)
      AskAboutMemory()
      saved(list.memories)
      if !list.memories.isEmpty {
        Button("Delete all memories") {
          model.settingsDialog = SettingsDialog(.clearMemories)
        }
        .buttonStyle(.app(.destructive, height: 28, fontSize: 13))
      }
    }
  }

  private func saved(_ memories: [Memory]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 12) {
        Text("Saved memories").font(.app(14, .medium)).accessibilityAddTraits(.isHeader)
        Text("\(memories.count) of \(MemoryLimits.total)")
          .monospacedDigit()
          .foregroundStyle(palette.mutedForeground.color)
        Spacer(minLength: 0)
        Button {
          adding = true
        } label: {
          Label("Add", systemImage: "plus").labelStyle(.compact)
        }
        .buttonStyle(.app(.outline, height: 28, fontSize: 13))
        .disabled(adding || memories.count >= MemoryLimits.total)
      }
      .padding(.bottom, 12)
      Hairline()
      if adding {
        MemoryForm(memory: nil) { adding = false }.padding(.vertical, 16)
        Hairline()
      }
      if memories.isEmpty {
        if !adding {
          Text("Nothing saved yet. Tell the agent something about yourself above, or in any chat.")
            .foregroundStyle(palette.mutedForeground.color)
            .padding(.vertical, 24)
        }
      } else {
        // Newest first: what was just saved shows up where people are looking.
        ForEach(memories.reversed()) { memory in
          MemoryRow(memory: memory)
          if memory.id != memories.first?.id { Hairline() }
        }
      }
    }
  }
}

private struct MemoryEnabled: View {
  let enabled: Bool
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  /// What it is being changed to.
  @State private var next: Bool?
  @State private var error: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 24) {
        VStack(alignment: .leading, spacing: 2) {
          Text("Use memory in chats").font(.app(14, .medium))
          Text(
            "When this is off, chats don’t read your memories or add new ones. The list below is kept."
          )
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 0)
        SquareSwitch(label: "Use memory in chats", isOn: next ?? enabled) { on in
          next = on
          error = nil
          Task {
            do { try await model.library.setMemory(on) } catch { self.error = errorMessage(error) }
            next = nil
          }
        }
        .disabled(next != nil)
      }
      if let error { FailureText(error) }
    }
  }
}

/// Tells the agent in plain words what to change. The exchange lasts as long as the page is open.
private struct AskAboutMemory: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var message = ""
  @State private var turns: [MemoryTurn] = []
  /// What was just asked, until it is answered.
  @State private var pending: String?
  @State private var error: String?
  @State private var logHeight: CGFloat = 0

  private var text: String { message.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if !turns.isEmpty || pending != nil {
        ScrollView {
          VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(turns.enumerated()), id: \.offset) { _, turn in
              said(turn.message)
              Text(turn.reply)
                .lineSpacing(3)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            }
            if let pending {
              said(pending)
              Thinking()
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { logHeight = $0 }
        }
        .defaultScrollAnchor(.bottom)
        .frame(height: min(logHeight, 320))
        .accessibilityLabel("Conversation about your memories")
      }
      if let error { FailureText(error) }
      box
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Ask the agent")
  }

  private func said(_ message: String) -> some View {
    Text(message)
      .lineSpacing(3)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(palette.card.color, ignoresSafeAreaEdges: [])
      .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
      .padding(.leading, 64)
      .frame(maxWidth: .infinity, alignment: .trailing)
  }

  private var box: some View {
    VStack(spacing: 0) {
      PlainTextBox(
        label: "Tell the agent what to remember",
        placeholder: "Tell the agent what to remember, change or forget…",
        text: pending == nil ? $message : .constant(""), bordered: false,
        limit: MemoryLimits.question, lines: 2...10, readOnly: pending != nil, onReturn: send)
      HStack {
        Spacer()
        SendButton(busy: pending != nil, label: "Send", action: send)
          .disabled(pending != nil || text.isEmpty)
      }
      .padding(.horizontal, 8)
      .padding(.bottom, 8)
    }
    .background(palette.composer.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
  }

  private func send() {
    let text = text
    guard pending == nil, !text.isEmpty else { return }
    pending = text
    error = nil
    Task {
      do {
        let reply = try await model.library.ask(text, turns: turns)
        turns.append(MemoryTurn(message: text, reply: reply))
        message = ""
      } catch {
        // What was asked stays in the box, to be sent again.
        self.error = errorMessage(error)
      }
      pending = nil
    }
  }
}

private struct MemoryForm: View {
  let memory: Memory?
  let close: () -> Void
  @Environment(AppModel.self) private var model
  @State private var text: String
  @State private var saving = false
  @State private var error: String?

  init(memory: Memory?, close: @escaping () -> Void) {
    self.memory = memory
    self.close = close
    _text = State(initialValue: memory?.text ?? "")
  }

  private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      PlainTextBox(
        label: memory == nil ? "New memory" : "Edit memory", placeholder: "Prefers short answers",
        text: $text, limit: MemoryLimits.characters, lines: 2...8, autofocus: true,
        readOnly: saving, onReturn: save, onEscape: close)
      if let error { FailureText(error) }
      HStack(spacing: 8) {
        Spacer()
        Button("Cancel", action: close).buttonStyle(.app(.outline, height: 28, fontSize: 13))
        Button(action: save) { BusyLabel("Save", busy: saving) }
          .buttonStyle(.app(.primary, height: 28, fontSize: 13))
          .disabled(saving || trimmed.isEmpty)
      }
    }
  }

  private func save() {
    guard !saving, !trimmed.isEmpty else { return }
    if trimmed == memory?.text { return close() }
    saving = true
    error = nil
    Task {
      do {
        try await model.library.remember(text, insteadOf: memory)
        close()
      } catch {
        self.error = errorMessage(error)
      }
      saving = false
    }
  }
}

private struct MemoryRow: View {
  let memory: Memory
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var editing = false
  @State private var deleting = false

  var body: some View {
    if editing {
      MemoryForm(memory: memory) { editing = false }.padding(.vertical, 16)
    } else {
      HStack(alignment: .top, spacing: 16) {
        VStack(alignment: .leading, spacing: 2) {
          Text(memory.text)
            .lineSpacing(3)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
          HStack(spacing: 4) {
            Text(SettingsDates.day(memory.updatedAt))
            if let chat = memory.taskId {
              Text("·")
              QuietLink("From a chat") { model.open(chat) }
            }
          }
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
        }
        Spacer(minLength: 0)
        HStack(spacing: 4) {
          RowButton(icon: "pencil", title: "Edit", label: "Edit memory: " + memory.text) {
            editing = true
          }
          RowButton(icon: "trash", title: "Delete", label: "Delete memory: " + memory.text) {
            forget()
          }
          .disabled(deleting)
        }
      }
      .padding(.vertical, 16)
    }
  }

  private func forget() {
    guard !deleting else { return }
    deleting = true
    let text = memory.text
    Task {
      do {
        try await model.library.forget(memory)
        model.deleted(("memory", "memories")) { [library = model.library] in
          try await library.remember(text)
        }
      } catch {
        model.toast(errorMessage(error), isError: true)
      }
      deleting = false
    }
  }
}

/// What a row's icon does, named by its tooltip and in full to a screen reader.
struct RowButton: View {
  let icon: String
  let title: String
  let label: String
  let action: () -> Void
  @Environment(\.palette) private var palette

  var body: some View {
    Button(action: action) {
      Image(symbol: icon)
        .font(.system(size: 13))
        .foregroundStyle(palette.mutedForeground.color)
    }
    .buttonStyle(.icon(size: 28))
    .help(title)
    .accessibilityLabel(label)
  }
}

/// Words that go somewhere, underlined under the pointer.
struct QuietLink: View {
  let title: String
  let action: () -> Void
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled
  @State private var hovering = false

  init(_ title: String, action: @escaping () -> Void) {
    self.title = title
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      Text(title)
        .underline(hovering && isEnabled)
        .foregroundStyle(
          (hovering && isEnabled ? palette.foreground : palette.mutedForeground).color)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .accessibilityAddTraits(.isLink)
  }
}

/// An icon and a word as close as the web app's buttons set them.
struct CompactLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 5) {
      configuration.icon.font(.system(size: 11, weight: .medium))
      configuration.title
    }
  }
}

extension LabelStyle where Self == CompactLabelStyle {
  static var compact: CompactLabelStyle { CompactLabelStyle() }
}
