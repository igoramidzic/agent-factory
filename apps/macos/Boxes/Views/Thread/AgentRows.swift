import SwiftUI

// What the conversation and the details say of a chat's sub-agents. Follows the web app's
// `components/agents.tsx`.

/// A sub-agent as it is now: its row in the list first, then what the chat's details said.
struct AgentNow: Identifiable {
  var ref: AgentRef
  var chatId: String
  var title: String
  var status: String?
  var archived: Bool

  var id: String { ref.taskId }
  var stage: AgentStage { AgentStage(status: status) }

  @MainActor
  init(_ known: KnownAgent, in chat: ChatModel, _ model: AppModel) {
    self.init(
      AgentRef(
        taskId: known.taskId, name: known.name, ordinal: known.ordinal, model: known.model,
        effort: known.effort), in: chat, model)
  }

  @MainActor
  init(_ ref: AgentRef, in chat: ChatModel, _ model: AppModel) {
    let row = model.list[ref.taskId]
    let last = chat.agents.first { $0.taskId == ref.taskId }
    self.ref = ref
    chatId = row?.agent?.parentId ?? chat.id
    title = row?.title ?? last?.title ?? ref.name
    status = row?.status ?? last?.status
    // Put away, so there is no chat left to open.
    archived = row == nil && last == nil
  }
}

/// The marks of several sub-agents side by side, in the order they were started.
struct AgentMarks: View {
  let agents: [AgentNow]
  var most = 8

  var body: some View {
    HStack(spacing: 4) {
      ForEach(agents.prefix(most)) { agent in
        // A mark fades only while its sub-agent is at work.
        AgentShape(agent.ref, in: agent.chatId, working: agent.status == "running")
      }
      if agents.count > most { Text("+\(agents.count - most)") }
    }
    .fixedSize()
  }
}

/// A quiet line about sub-agents. It opens them beside the chat where there is a way to.
private struct AgentsLine<Content: View>: View {
  let open: (() -> Void)?
  @ViewBuilder let content: () -> Content
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button {
      open?()
    } label: {
      HStack(spacing: 8) { content() }
        .font(.app(14))
        .foregroundStyle(
          (hovering && open != nil ? palette.foreground : palette.mutedForeground).color)
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .allowsHitTesting(open != nil)
    .onHover { hovering = $0 }
  }
}

/// Where a chat started sub-agents: their marks and one line that says who is through and who
/// is still at it. It stays at that point of the conversation, is brought up to date as they
/// finish, and opens them beside the chat.
struct StartedAgents: View {
  let agents: [SpawnedAgent]
  let live: Bool
  @Environment(AppModel.self) private var model
  @Environment(ChatModel.self) private var chat: ChatModel?
  @Environment(\.palette) private var palette

  var body: some View {
    // One still on its way when the turn ended never started.
    let failed = agents.filter { $0.failed || ($0.agent == nil && !live) }
    let started = agents.filter { spawned in !failed.contains { $0.seq == spawned.seq } }
    let now = chat.map { chat in started.compactMap(\.agent).map { AgentNow($0, in: chat, model) } }
      ?? []
    let parts = Agents.sentence(
      started.map { spawned in
        now.first { $0.id == spawned.agent?.taskId }.map { ($0.title, $0.stage) }
          ?? (spawned.name, .starting)
      })
    let openable = now.filter { !$0.archived }
    VStack(alignment: .leading, spacing: 0) {
      if !started.isEmpty {
        AgentsLine(
          open: openable.isEmpty
            ? nil : { model.openAgents(openable.count == 1 ? openable[0].id : nil) }
        ) {
          AgentMarks(agents: now)
          sentence(parts)
            .lineLimit(1)
            .truncationMode(.tail)
            .shimmer(parts.contains { $0.stage == .starting })
            .help(parts.map(\.text).joined(separator: ", "))
        }
      }
      ForEach(failed) { spawned in
        (Text("Couldn’t start \(spawned.name).").foregroundStyle(palette.negative.color)
          + Text(Self.firstSentence(spawned.error).map { " " + $0 } ?? ""))
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.vertical, 4)
      }
    }
  }

  private func sentence(_ parts: [(stage: AgentStage, text: String)]) -> Text {
    parts.enumerated().reduce(Text(verbatim: "")) { line, part in
      var words = AttributedString((part.offset > 0 ? ", " : "") + part.element.text)
      if part.element.stage == .failed { words.foregroundColor = palette.negative.color }
      return line + Text(words)
    }
  }

  /// The rest is advice for the agent that asked.
  private static func firstSentence(_ text: String?) -> String? {
    guard let text,
      let range = text.range(of: #"^[\s\S]*?[.!?](?=\s|$)"#, options: .regularExpression)
    else { return nil }
    return String(text[range])
  }
}

/// That a sub-agent wrote to the chat that started it. What it wrote is for that chat's agent,
/// so it is not repeated here: the line opens the sub-agent.
struct AgentNotice: View {
  let word: AgentWord
  @Environment(AppModel.self) private var model
  @Environment(ChatModel.self) private var chat: ChatModel?
  @Environment(\.palette) private var palette

  var body: some View {
    if let chat {
      let agent = AgentNow(word.from, in: chat, model)
      let sent =
        switch word.report?.outcome {
        case "completed": "finished"
        case "failed": "failed"
        case "cancelled": "stopped"
        default: word.note ? "sent a message" : "asked a question"
        }
      AgentsLine(open: agent.archived ? nil : { model.openAgents(agent.id) }) {
        AgentShape(word.from, in: agent.chatId)
        Text(agent.title + " " + sent).lineLimit(1).truncationMode(.tail)
      }
    }
  }
}
