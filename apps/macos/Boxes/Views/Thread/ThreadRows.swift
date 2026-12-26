import SwiftUI

/// One row of the conversation. Equatable, so a streaming answer redraws only its own row.
/// Follows the web app's `components/timeline.tsx`.
struct ThreadEntryView: View, Equatable {
  let entry: ThreadEntry
  var live = false
  /// Inside finished work rather than directly in the conversation.
  var folded = false
  /// A completed outcome right after a folded stretch of work reads as the answer itself.
  var afterWork = false
  /// Its turn is over, so a reply that was cut short will not grow any more.
  var ended = false
  /// What it changed is still being published, so the answer does not look like the end yet.
  var unfinished = false

  @Environment(\.palette) private var palette

  static func == (lhs: ThreadEntryView, rhs: ThreadEntryView) -> Bool {
    lhs.entry == rhs.entry && lhs.live == rhs.live && lhs.folded == rhs.folded
      && lhs.afterWork == rhs.afterWork && lhs.ended == rhs.ended
      && lhs.unfinished == rhs.unfinished
  }

  var body: some View {
    switch entry.kind {
    case .agent:
      EmptyView()

    case .work(let items, let duration):
      if !items.allSatisfy({ $0.kind == .agent }) {
        FinishedWork(milliseconds: duration, commands: items.flatMap(\.commands)) {
          FoldedRows(items: items)
        }
      }

    case .chatWork(let work):
      FinishedWork(milliseconds: Double(work.seconds) * 1000, commands: work.commands) {
        ChatWorkDetails(work: work, seq: entry.seq)
      }

    case .setup(let items):
      let issue = items.contains { item in
        if case .log(let text, _) = item.kind { SetupIssue(text) != nil } else { false }
      }
      ActivityLine(
        icon: "shippingbox", label: "Workspace setup", warning: issue ? "Setup issue" : nil
      ) {
        FoldedRows(
          items: items.map { ThreadEntry(seq: $0.seq, at: $0.at, kind: .item($0.kind)) })
      }
      .padding(.vertical, 6)

    case .tools(let run):
      WorkRunView(run: run, live: live, folded: folded).padding(.vertical, 6)

    case .documents(let documents):
      DocumentCards(documents: documents, live: live).padding(.vertical, 6)

    case .verification(let checks):
      VerificationRow(checks: checks).padding(.vertical, 6)

    case .item(let kind):
      item(kind)
    }
  }

  @ViewBuilder
  private func item(_ kind: TimelineItem.Kind) -> some View {
    switch kind {
    case .message(let message):
      SaidRow(message: message, at: entry.at, ended: ended, unfinished: unfinished)

    case .user(let sent):
      SentRow(sent: sent, at: entry.at)

    case .checklist(let list):
      ChecklistView(checklist: list.checklist, progress: .over).padding(.vertical, 6)

    case .agents(let started):
      StartedAgents(agents: started.agents, live: live).padding(.vertical, 2)

    case .agentWord(let word):
      // That a sub-agent's turn ended is said by the line where it was started.
      if word.report == nil { AgentNotice(word: word) }

    case .memory(let notice):
      ActivityLine(
        icon: "brain", label: notice.update == nil ? "Updating memory" : "Memory updated",
        live: notice.update == nil, expandable: notice.update != nil
      ) {
        if let update = notice.update { MemoryDetails(update: update) }
      }
      .padding(.vertical, 2)

    case .skill(let notice):
      SkillLine(names: notice.names).padding(.vertical, 2)

    case .publication(let item):
      PublicationStep(receipt: item.receipt).padding(.vertical, 6)

    case .execution(let run):
      CommandStep(run: run, folded: folded).padding(.vertical, 6)

    case .tool(let tool):
      ToolRun(tools: [tool], live: live).padding(.vertical, 6)

    case .repo(let target, let reason):
      HStack(spacing: 6) {
        Image(systemName: "arrow.triangle.branch")
          .font(.system(size: 12))
          .foregroundStyle(palette.mutedForeground.color)
        Text(target).font(.app(14, .medium)).foregroundStyle(palette.foreground.color)
      }
      .help(reason ?? target)
      .padding(.vertical, 6)

    case .log(let text, _):
      LogRow(text: text).padding(.vertical, 4)

    case .outcome(let outcome, let text):
      OutcomeRow(outcome: outcome, text: text, at: entry.at, answer: afterWork)

    case .step, .checks, .review, .question, .answer, .pullRequest, .branch:
      OlderRow(kind: kind, at: entry.at)
    }
  }
}

extension ThreadEntry {
  fileprivate var commands: [CommandRun] {
    switch kind {
    case .item(.execution(let run)): [run]
    case .tools(let run): run.commands
    default: []
    }
  }

  var isWork: Bool { if case .work = kind { true } else { false } }
}

/// Rows of the conversation under a line that sums them up.
private struct FoldedRows: View {
  let items: [ThreadEntry]

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element.id) { index, entry in
        ThreadEntryView(entry: entry, folded: true, afterWork: index > 0 && items[index - 1].isWork)
      }
    }
  }
}

/// Work that is over, as one line with everything it did under it.
private struct FinishedWork<Details: View>: View {
  let milliseconds: Double
  let commands: [CommandRun]
  @ViewBuilder let details: () -> Details
  @Environment(\.palette) private var palette
  @State private var open = false
  @State private var hovering = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        withAnimation(.quick) { open.toggle() }
      } label: {
        HStack(spacing: 6) {
          Text("Worked for \(Format.elapsed(milliseconds))").font(.app(15))
          Chevron(open: open, size: 10)
        }
        .foregroundStyle((hovering ? palette.foreground : palette.mutedForeground).color)
        .padding(.vertical, 4)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .onHover { hovering = $0 }
      if open {
        details().padding(.vertical, 6).transition(.opacity)
      }
      // Unsaved edits need attention, so they stay visible when the commands are folded.
      DraftWarning(commands).padding(.top, 4)
    }
    .padding(.vertical, 8)
  }
}

private struct ChatWorkDetails: View {
  let work: ChatWork
  let seq: Int

  private var spoke: Bool {
    work.rows.contains { row in
      if case .item(.message(let message)) = row.kind { message.note != nil } else { false }
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if spoke {
        // It said what it was doing: the work reads in the order it happened.
        FoldedRows(items: work.rows)
      } else {
        if let narration = work.narration { MarkdownView(text: narration).equatable() }
        ToolRun(tools: work.tools)
        if !work.commands.isEmpty { WorkSteps(rows: work.commands.map { .command($0) }) }
      }
      if let list = work.checklist { ChecklistView(checklist: list.checklist, progress: .over) }
      AnswerSources(seq: seq, citations: work.citations)
    }
  }
}

private struct SkillLine: View {
  let names: [String]
  @Environment(\.palette) private var palette

  var body: some View {
    let links = names.map { "[\($0)](\(TextLinks.skillScheme):\($0))" }.joined(separator: ", ")
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: "scroll").font(.system(size: 13)).frame(width: 16)
      MarkdownView(
        text: (names.count == 1 ? "Used skill: " : "Used skills: ") + links, size: 14, muted: true
      )
      .equatable()
    }
    .foregroundStyle(palette.mutedForeground.color)
    .padding(.vertical, 4)
  }
}

/// The line that says setup went wrong, when a log entry is one.
private struct SetupIssue {
  let title: String

  init?(_ text: String) {
    if text.range(of: #"^Environment: .*could not be used"#, options: .regularExpression) != nil {
      title = "Sandbox image unavailable"
    } else if let range = text.range(
      of: #"^Setup command failed(?: \(exit -?\d+\))?"#, options: .regularExpression)
    {
      title = String(text[range])
    } else {
      return nil
    }
  }
}

private struct LogRow: View {
  let text: String
  @Environment(\.palette) private var palette

  var body: some View {
    if let issue = SetupIssue(text) {
      let reason = text.range(of: #"(?m)^Error: .+$"#, options: .regularExpression)
        .map { " · " + text[$0].dropFirst(7) }
      Disclosure {
        Text(issue.title + (reason ?? ""))
          .font(.app(14, .medium))
          .foregroundStyle(palette.negative.color)
          .multilineTextAlignment(.leading)
      } content: {
        CodeBlock(text: text, maxHeight: 220)
      }
    } else {
      MarkdownView(text: text, size: 14, muted: true, lineLimit: 3).equatable()
    }
  }
}

/// How a turn ended, when no answer says so.
private struct OutcomeRow: View {
  let outcome: String
  let text: String?
  let at: String
  /// An older task's outcome is its answer, where work came before it.
  let answer: Bool
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    if outcome == "completed", answer, let text {
      VStack(alignment: .leading, spacing: 6) {
        MarkdownView(text: text).equatable()
        ReplyFooter(at: at, text: text, hovering: hovering)
      }
      .padding(.vertical, 8)
      .contentShape(Rectangle())
      .onHover { hovering = $0 }
    } else {
      VStack(alignment: .leading, spacing: 8) {
        Hairline()
        HStack(spacing: 6) {
          Image(
            systemName: outcome == "completed"
              ? "checkmark.circle" : outcome == "cancelled" ? "nosign" : "xmark.circle"
          )
          .font(.system(size: 14))
          .foregroundStyle(
            outcome == "completed"
              ? palette.positive.color
              : outcome == "cancelled" ? palette.mutedForeground.color : palette.negative.color)
          Text(outcome.capitalized)
            .font(.app(14, .semibold))
            .foregroundStyle(palette.foreground.color)
        }
        if let text { MarkdownView(text: text).equatable() }
      }
      .padding(.top, 8)
      .padding(.bottom, 6)
    }
  }
}
