import SwiftUI

/// The sub-agents a chat started, beside it: all of them listed, or the chat of the one that is
/// open, which leads back to the list. Follows the web app's `agents-panel.tsx`.
struct AgentsPanel: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model

  var body: some View {
    let agents = chat.agentsNow(model.list.agents[chat.id] ?? [])
    if let open = agents.first(where: { $0.id == chat.panel.agent }) {
      AgentChat(agent: open, chat: model.chat(open.id)) { chat.panel.agent = nil }
        .id(open.id)
    } else {
      AgentList(agents: agents, news: chat.agentNews) { chat.panel.agent = $0 }
    }
  }
}

/// A sub-agent as it is now: the list's row first, then what the chat's details said.
private struct ListedAgent: Identifiable {
  var known: KnownAgent
  var row: TaskDto?
  /// The chat that started it, which its shape is dealt by.
  var chatId: String

  var id: String { known.taskId }
  var title: String { row?.title ?? known.title ?? known.name }
  var status: String? { row?.status ?? known.status }
  var stage: AgentStage { AgentStage(status: status) }
  /// Its mark fades only while it is at work.
  var working: Bool { status == "running" }
}

extension ChatModel {
  /// Those that still have a chat to open, oldest first.
  fileprivate func agentsNow(_ rows: [TaskDto]) -> [ListedAgent] {
    agents.filter { !$0.archived }.map { agent in
      let row = rows.first { $0.id == agent.taskId }
      return ListedAgent(known: agent, row: row, chatId: row?.agent?.parentId ?? id)
    }
  }
}

// MARK: - List

private struct AgentList: View {
  let agents: [ListedAgent]
  let news: [String: AgentNews]
  let open: (String) -> Void
  @Environment(\.palette) private var palette

  /// Those still at it first, then how the rest ended.
  private static let groups: [(label: String, stages: [AgentStage])] = [
    ("Working", [.working, .started, .starting]), ("Done", [.finished]), ("Failed", [.failed]),
    ("Stopped", [.stopped]),
  ]

  var body: some View {
    if agents.isEmpty {
      Text("This chat has started no sub-agents.")
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    } else {
      // Its ages move on by themselves.
      TimelineView(.periodic(from: .now, by: 30)) { time in
        ScrollView {
          VStack(alignment: .leading, spacing: 16) {
            ForEach(Self.groups, id: \.label) { group in
              let those = agents.filter { group.stages.contains($0.stage) }
              if !those.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                  Text("\(group.label) · \(those.count)")
                    .font(.app(12))
                    .foregroundStyle(palette.mutedForeground.color)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 4)
                    .accessibilityAddTraits(.isHeader)
                  ForEach(those) { agent in
                    AgentEntry(agent: agent, news: news[agent.id], now: time.date) {
                      open(agent.id)
                    }
                  }
                }
              }
            }
          }
          .padding(.horizontal, 8)
          .padding(.top, 16)
          .padding(.bottom, 32)
        }
      }
    }
  }
}

/// Its mark and name, when it was last heard of, and what it said.
private struct AgentEntry: View {
  let agent: ListedAgent
  let news: AgentNews?
  let now: Date
  let open: () -> Void
  @Environment(\.palette) private var palette

  var body: some View {
    let row = agent.row
    let done = agent.stage != .working && agent.stage != .started
    let at = done ? row?.finishedAt ?? news?.at : row?.startedAt ?? news?.at
    let said = said(done: done)
    Button(action: open) {
      HStack(spacing: 12) {
        AgentShape(
          chat: agent.chatId, ordinal: agent.known.ordinal, working: agent.working, size: 24)
        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(agent.title)
              .font(.app(14))
              .foregroundStyle(palette.foreground.color)
              .lineLimit(1)
            Spacer(minLength: 0)
            if let at {
              Text(Format.ago(at, now: now))
                .font(.app(12))
                .foregroundStyle(palette.mutedForeground.color)
                .fixedSize()
            }
          }
          Text(said)
            .font(.app(12))
            .foregroundStyle(
              (agent.stage == .failed ? palette.negative : palette.mutedForeground).color
            )
            .lineLimit(1)
            .shimmer(agent.working)
            .help(said)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .rowHighlight()
    }
    .buttonStyle(.plain)
  }

  /// A finished one's answer went to the chat that started it, which is where it is read from.
  private func said(done: Bool) -> String {
    if done, let report = news?.report {
      let line = Agents.plainLine(report)
      if !line.isEmpty { return line }
    }
    return agent.row.map(Agents.line) ?? agent.status.map(Agents.statusLabel) ?? "Started"
  }
}

// MARK: - One agent

/// One sub-agent's chat, to read: the brief it was given, its work and what it answered. It
/// takes messages only from the chat that started it, so there is nothing to write in.
private struct AgentChat: View {
  let agent: ListedAgent
  let chat: ChatModel
  let back: () -> Void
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

  private var about: TaskDto? { chat.task ?? agent.row }

  private var live: Bool {
    let status = agent.status ?? about?.status
    return status == "running" || status == "queued"
  }

  var body: some View {
    VStack(spacing: 0) {
      header
      history
    }
    .task { chat.start() }
    .onDisappear {
      // Its own page may have it open by now.
      if model.route != .chat(chat.id) { chat.stop() }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("\(agent.title), read-only")
  }

  private var header: some View {
    HStack(spacing: 8) {
      Button(action: back) {
        Image(systemName: "arrow.left")
          .font(.system(size: 12, weight: .medium))
          .foregroundStyle(palette.mutedForeground.color)
      }
      .buttonStyle(.icon(size: 28))
      .help("All sub-agents")
      .accessibilityLabel("All sub-agents")
      AgentShape(
        chat: agent.chatId, ordinal: agent.known.ordinal, working: agent.working, size: 20)
      Text(agent.title)
        .font(.app(14, .medium))
        .foregroundStyle(palette.foreground.color)
        .lineLimit(1)
        .help(agent.title)
        .accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
      if let name = about?.model ?? agent.known.model {
        let effort = Effort.label(about?.effort ?? agent.known.effort)
        Text(modelName(name) + (effort.isEmpty ? "" : " · " + effort))
          .font(.app(12))
          .foregroundStyle(palette.mutedForeground.color)
          .lineLimit(1)
          .padding(.horizontal, 4)
          .layoutPriority(1)
      }
      if live {
        Button {
          Task { await chat.cancel() }
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "square").font(.system(size: 9, weight: .medium))
            Text("Stop")
          }
        }
        .buttonStyle(.app(.outline, height: 24, padding: 8, fontSize: 12))
        .disabled(!chat.isLive || chat.cancelling)
        .fixedSize()
      }
    }
    .padding(.horizontal, 8)
    .frame(height: 44)
    .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }

  private var history: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if let about, !about.prompt.isEmpty {
          Brief(text: about.prompt, at: about.createdAt).padding(.bottom, 8)
        }
        if let error = chat.loadError {
          PanelProblem(message: error).padding(.vertical, 6)
        }
        let entries = chat.thread.entries
        if chat.loaded {
          if entries.isEmpty, !live, chat.loadError == nil {
            Text("No activity yet.")
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color)
              .padding(.vertical, 6)
          }
          ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
            ThreadEntryView(
              entry: entry, live: live && index >= chat.thread.liveFrom,
              afterWork: index > 0 && isWork(entries[index - 1])
            )
            .equatable()
          }
          if live, chat.thread.thinking || entries.isEmpty {
            Text(chat.task?.status == "queued" && entries.isEmpty ? "Starting" : "Thinking")
              .font(.app(14))
              .foregroundStyle(palette.mutedForeground.color)
              .shimmer()
              .padding(.vertical, 8)
          }
        }
      }
      .frame(maxWidth: 768, alignment: .leading)
      .padding(.horizontal, 20)
      .padding(.top, 16)
      .padding(.bottom, 32)
      .frame(maxWidth: .infinity)
    }
    .scrollPosition($position)
    .defaultScrollAnchor(.bottom, for: .initialOffset)
    .onScrollGeometryChange(for: Extent.self) { geometry in
      Extent(
        offset: geometry.contentOffset.y, content: geometry.contentSize.height,
        container: geometry.containerSize.height)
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
    // Blank until its history is there, then it is shown as one.
    .opacity(chat.loaded || chat.loadError != nil ? 1 : 0)
    .animation(.easeOut(duration: 0.2), value: chat.loaded)
  }

  private func isWork(_ entry: ThreadEntry) -> Bool {
    if case .work = entry.kind { true } else { false }
  }
}

/// What the chat that started it asked for. Long ones are cut until asked for.
private struct Brief: View {
  let text: String
  let at: String
  @Environment(\.palette) private var palette
  @State private var expanded = false

  private var isLong: Bool { text.count > 480 || text.components(separatedBy: "\n").count > 5 }

  var body: some View {
    MessageBubble(name: "From the main chat", at: at) {
      VStack(alignment: .leading, spacing: 8) {
        if isLong && !expanded {
          Text(text)
            .font(.app(15))
            .lineSpacing(4.5)
            .foregroundStyle(palette.foreground.color)
            .lineLimit(5)
            .textSelection(.enabled)
        } else {
          MarkdownView(text: text, hugging: true).equatable()
        }
        if isLong {
          Button(expanded ? "Show less" : "Show more") { expanded.toggle() }
            .buttonStyle(.plain)
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
        }
      }
    }
  }
}
