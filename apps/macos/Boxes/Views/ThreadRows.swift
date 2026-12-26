import SwiftUI

/// One row of the conversation. Equatable, so a streaming answer redraws only its own row.
struct ThreadEntryView: View, Equatable {
  let entry: ThreadEntry
  var live = false
  /// A completed outcome right after a folded stretch of work reads as the answer itself.
  var afterWork = false

  @Environment(\.palette) private var palette

  static func == (lhs: ThreadEntryView, rhs: ThreadEntryView) -> Bool {
    lhs.entry == rhs.entry && lhs.live == rhs.live && lhs.afterWork == rhs.afterWork
  }

  var body: some View {
    switch entry.kind {
    case .agent:
      EmptyView()

    case .work(let items, let duration):
      if !items.allSatisfy({ $0.kind == .agent }) {
        WorkGroup(items: items, durationMs: duration)
          .padding(.vertical, 4)
      }

    case .setup(let items, let step):
      let warning = items.contains { item in
        if case .log(let text, _) = item.kind { setupIssue(text) != nil } else { false }
      }
      ActivityLine(
        icon: "shippingbox",
        label: live ? (Steps.labels[step] ?? "Preparing workspace") : "Workspace setup",
        live: live,
        warning: warning ? "Setup issue" : nil
      ) {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(items) { item in
            ThreadEntryView(
              entry: ThreadEntry(seq: item.seq, at: item.at, kind: .item(item.kind)))
          }
        }
      }
      .padding(.vertical, 4)

    case .tools(let tools):
      ActivityLine(
        icon: "wrench.and.screwdriver", label: ToolLabel.label(tools, active: live), live: live
      ) {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(tools) { tool in ToolLine(tool: tool) }
        }
      }
      .padding(.vertical, 4)

    case .verification(let checks):
      let failed = checks.filter { !$0.passed }.count
      ActivityLine(
        icon: "checklist",
        label: checks.isEmpty
          ? (live ? "Running checks" : "Checks")
          : Format.count(checks.count, "check") + (failed > 0 ? "" : " passed"),
        live: live && checks.isEmpty,
        warning: failed > 0 ? "\(failed) failed" : nil,
        expandable: !checks.isEmpty
      ) {
        ChecksList(checks: checks)
      }
      .padding(.vertical, 4)

    case .item(let kind):
      item(kind)
    }
  }

  @ViewBuilder
  private func item(_ kind: TimelineItem.Kind) -> some View {
    switch kind {
    case .message(let message):
      Group {
        if message.conversation {
          MarkdownView(text: message.text).equatable()
        } else if !message.text.isEmpty {
          AgentUpdate(text: message.text, submission: message.submission)
        }
      }
      .padding(.vertical, 6)

    case .user(let text, _, let automatic, let change, let effort):
      VStack(spacing: 8) {
        if let change { ModelChangeLine(change: change) }
        if let effort { EffortChangeLine(change: effort) }
        MessageBubble(
          name: automatic ? "MR automation" : "You", at: entry.at
        ) {
          MarkdownView(text: text, hugging: true).equatable()
        }
      }
      .padding(.vertical, 6)

    case .answer(_, let text, let responses):
      MessageBubble(name: "You answered", at: entry.at) {
        VStack(alignment: .leading, spacing: 10) {
          ForEach(Array(responses.enumerated()), id: \.offset) { index, response in
            if index > 0 { Hairline() }
            VStack(alignment: .leading, spacing: 5) {
              MarkdownView(text: response.question, size: 13, muted: true).equatable()
              Text(response.answer)
                .font(.app(15, .medium))
                .foregroundStyle(palette.foreground.color)
                .textSelection(.enabled)
              if let note = response.note {
                Text(note).font(.app(15)).foregroundStyle(palette.foreground.color)
              }
            }
          }
          if let text {
            Text(text)
              .font(.app(15))
              .foregroundStyle(palette.foreground.color)
              .textSelection(.enabled)
          }
          if responses.isEmpty && text == nil {
            Text("Answer submitted").font(.app(15)).foregroundStyle(palette.foreground.color)
          }
        }
      }
      .padding(.vertical, 6)

    case .question(let question):
      VStack(alignment: .leading, spacing: 4) {
        Label {
          Text("Asked you").font(.app(14, .medium))
        } icon: {
          Image(systemName: "questionmark.circle")
            .font(.system(size: 13))
            .foregroundStyle(palette.primary.color)
        }
        .foregroundStyle(palette.foreground.color)
        MarkdownView(text: question, size: 14, muted: true, lineLimit: 2).equatable()
      }
      .padding(.vertical, 6)

    case .step(let step, let detail):
      let setup = Steps.setup.contains(step)
      HStack(spacing: 8) {
        Text(Steps.labels[step] ?? step)
          .font(.app(14, setup ? .regular : .semibold))
          .foregroundStyle((setup ? palette.mutedForeground : palette.foreground).color)
        if let detail {
          Text(detail).font(.app(14)).foregroundStyle(palette.mutedForeground.color)
        }
      }
      .padding(.vertical, setup ? 2 : 8)

    case .tool(let tool):
      ToolLine(tool: tool).padding(.vertical, 2)

    case .checks(let checks):
      ChecksList(checks: checks).padding(.vertical, 4)

    case .review(let review):
      ReviewCard(review: review).padding(.vertical, 6)

    case .repo(let target, let reason):
      Label {
        Text(target).font(.app(14, .medium))
      } icon: {
        Image(systemName: "arrow.triangle.branch").font(.system(size: 12))
      }
      .foregroundStyle(palette.mutedForeground.color)
      .help(reason ?? target)
      .padding(.vertical, 2)

    case .pullRequest(let updated, let url, let number):
      HStack(spacing: 6) {
        Image(systemName: "arrow.triangle.pull")
          .font(.system(size: 12))
          .foregroundStyle(palette.positive.color)
        Text("Merge request \(updated ? "updated" : "opened")")
          .font(.app(14, .medium))
          .foregroundStyle(palette.foreground.color)
        if let url, let link = URL(string: url) {
          Link(number.map { "#\($0)" } ?? "link", destination: link)
            .font(.app(14))
            .underline()
            .tint(palette.foreground.color)
        }
      }
      .padding(.vertical, 6)

    case .branch(let updated, let branch, let url):
      HStack(spacing: 6) {
        Image(systemName: "arrow.triangle.branch")
          .font(.system(size: 12))
          .foregroundStyle(palette.positive.color)
        Text("Branch \(updated ? "updated" : "pushed")")
          .font(.app(14, .medium))
          .foregroundStyle(palette.foreground.color)
        Text(branch)
          .font(.mono(13))
          .foregroundStyle(palette.foreground.color)
          .textSelection(.enabled)
        if let url, let link = URL(string: url) {
          Link("open a merge request", destination: link)
            .font(.app(14))
            .underline()
            .tint(palette.foreground.color)
        }
      }
      .padding(.vertical, 6)

    case .publication(let receipt):
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text("Publication · \(receipt.phase)").font(.app(14, .semibold))
          Text("· \(receipt.branch) → \(receipt.target)").font(.app(14))
          if receipt.pushed, let commit = receipt.commit {
            Text("· pushed \(commit.prefix(12))").font(.app(14))
          }
          if let url = receipt.linkURL, let link = URL(string: url) {
            Link("Request #\(receipt.linkNumber.map(String.init) ?? "")", destination: link)
              .font(.app(14))
              .underline()
              .tint(palette.foreground.color)
          }
        }
        .foregroundStyle(palette.foreground.color)
        Text(receipt.repository).font(.app(13)).foregroundStyle(palette.mutedForeground.color)
      }
      .padding(.vertical, 6)

    case .execution(let run):
      CommandRow(run: run, live: live).padding(.vertical, 4)

    case .log(let text, _):
      if let issue = setupIssue(text) {
        Disclosure {
          Text(issue).font(.app(14, .medium)).foregroundStyle(palette.negative.color)
        } content: {
          CodeBlock(text: text, maxHeight: 220)
        }
        .padding(.vertical, 2)
      } else {
        MarkdownView(text: text, size: 14, muted: true, lineLimit: 3).equatable()
          .padding(.vertical, 2)
      }

    case .outcome(let outcome, let text):
      if outcome == "completed", let text, afterWork {
        MarkdownView(text: text).equatable().padding(.vertical, 6)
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
                : outcome == "cancelled" ? palette.mutedForeground.color : palette.negative.color
            )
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
}

/// The line that says setup went wrong, when a log entry is one.
private func setupIssue(_ text: String) -> String? {
  let first = text.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? text
  let lowered = first.lowercased()
  guard lowered.contains("setup") && (lowered.contains("fail") || lowered.contains("error")) else {
    return nil
  }
  return first
}

// MARK: - Pieces

/// "Worked for 12s", with everything the agents did in that time inside.
private struct WorkGroup: View {
  let items: [ThreadEntry]
  let durationMs: Double
  @Environment(\.palette) private var palette
  @State private var open = false
  @State private var hovering = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        withAnimation(.quick) { open.toggle() }
      } label: {
        HStack(spacing: 4) {
          Text("Worked for \(Format.elapsed(durationMs))").font(.app(15))
          Image(systemName: "chevron.right")
            .font(.system(size: 10, weight: .medium))
            .rotationEffect(.degrees(open ? 90 : 0))
        }
        .foregroundStyle((hovering ? palette.foreground : palette.mutedForeground).color)
        .padding(.vertical, 4)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .onHover { hovering = $0 }

      if open {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(items.enumerated()), id: \.element.id) { index, entry in
            ThreadEntryView(
              entry: entry,
              afterWork: index > 0 && isWork(items[index - 1])
            )
          }
        }
        .padding(.top, 6)
        .transition(.opacity)
      }
    }
  }

  private func isWork(_ entry: ThreadEntry) -> Bool {
    if case .work = entry.kind { true } else { false }
  }
}

/// A row that opens to show what is behind it.
struct Disclosure<Label: View, Content: View>: View {
  var expandable = true
  @ViewBuilder var label: () -> Label
  @ViewBuilder var content: () -> Content
  @Environment(\.palette) private var palette
  @State private var open = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        if expandable { withAnimation(.quick) { open.toggle() } }
      } label: {
        HStack(spacing: 6) {
          label()
          if expandable {
            Image(systemName: "chevron.right")
              .font(.system(size: 9, weight: .medium))
              .rotationEffect(.degrees(open ? 90 : 0))
              .foregroundStyle(palette.mutedForeground.color)
          }
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)

      if open {
        content()
          .padding(.leading, 13)
          .overlay(alignment: .leading) {
            Rectangle().fill(palette.border.color).frame(width: 1)
          }
          .padding(.leading, 7)
          .padding(.top, 6)
          .padding(.bottom, 2)
          .transition(.opacity)
      }
    }
  }
}

/// An icon and a muted label for something the agents did, shimmering while they do it.
struct ActivityLine<Content: View>: View {
  let icon: String
  let label: String
  var live = false
  var warning: String?
  var expandable = true
  @ViewBuilder var content: () -> Content
  @Environment(\.palette) private var palette

  var body: some View {
    Disclosure(expandable: expandable) {
      Image(systemName: icon)
        .font(.system(size: 12))
        .frame(width: 16)
        .foregroundStyle(palette.mutedForeground.color)
      Text(label)
        .font(.app(14))
        .foregroundStyle(palette.mutedForeground.color)
        .shimmer(live)
      if let warning {
        Text(warning).font(.app(14, .medium)).foregroundStyle(palette.negative.color)
      }
    } content: {
      content()
    }
  }
}

private struct ToolLine: View {
  let tool: ToolCall
  @Environment(\.palette) private var palette

  var body: some View {
    let failed = tool.result?.failed == true
    Disclosure(expandable: tool.result?.output != nil) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text(tool.name)
          .font(.mono(13, .medium))
          .foregroundStyle((failed ? palette.negative : palette.foreground).color.opacity(0.85))
        Text(tool.summary + (tool.result == nil ? " …" : ""))
          .font(.mono(13))
          .foregroundStyle(palette.mutedForeground.color)
          .lineLimit(1)
          .truncationMode(.middle)
        if let result = tool.result, failed {
          Text(result.status).font(.mono(12)).foregroundStyle(palette.negative.color)
        }
        if let duration = tool.result?.durationMs, duration >= 1000 {
          Text(Format.duration(duration))
            .font(.mono(12))
            .foregroundStyle(palette.mutedForeground.color.opacity(0.8))
        }
      }
    } content: {
      CodeBlock(text: tool.result?.output ?? "", maxHeight: 240)
    }
  }
}

private struct ChecksList: View {
  let checks: [CheckResult]
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      ForEach(Array(checks.enumerated()), id: \.offset) { _, check in
        Disclosure(expandable: check.output != nil) {
          Image(systemName: check.passed ? "checkmark" : "xmark")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle((check.passed ? palette.positive : palette.negative).color)
            .frame(width: 14)
          Text(check.command)
            .font(.mono(13))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.middle)
          if check.failedOnBase {
            Text("also fails on base").font(.app(12)).foregroundStyle(palette.warning.color)
          }
          if let duration = check.durationMs {
            Text(Format.duration(duration))
              .font(.mono(12))
              .foregroundStyle(palette.mutedForeground.color)
          }
        } content: {
          CodeBlock(text: check.output ?? "", maxHeight: 240)
        }
      }
    }
  }
}

private struct ReviewCard: View {
  let review: ReviewRound
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Text(
          "Review"
            + (review.round.map { " round \($0)" } ?? "")
            + (review.maxRounds.map { " of \($0)" } ?? "")
        )
        .font(.app(14, .semibold))
        if let verdict = review.verdict {
          Text(verdict.replacingOccurrences(of: "_", with: " "))
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
        }
        if review.advisory {
          Text("advisory").font(.app(13)).foregroundStyle(palette.mutedForeground.color)
        }
      }
      .foregroundStyle(palette.foreground.color)
      if let summary = review.summary { MarkdownView(text: summary, size: 14).equatable() }
      ForEach(Array(review.findings.enumerated()), id: \.offset) { _, finding in
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(finding.severity)
            .font(.mono(11, .medium))
            .foregroundStyle(palette.warning.color)
          VStack(alignment: .leading, spacing: 2) {
            Text(finding.title).font(.app(14)).foregroundStyle(palette.foreground.color)
            if let location = finding.location {
              Text(location).font(.mono(12)).foregroundStyle(palette.mutedForeground.color)
            }
          }
        }
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }
}

private struct CommandRow: View {
  let run: CommandRun
  let live: Bool
  @Environment(\.palette) private var palette

  private var failed: Bool { run.finished && (run.exitCode ?? 1) != 0 }

  private var status: String {
    if run.finished {
      if let failure = run.failure { return failure }
      return run.exitCode.map { $0 == 0 ? "passed" : "exit \($0)" } ?? run.phase
    }
    return Steps.labels["execution." + run.phase] ?? run.phase
  }

  var body: some View {
    Disclosure(expandable: !run.output.isEmpty) {
      Image(
        systemName: !run.finished ? "terminal" : failed ? "xmark" : "checkmark"
      )
      .font(.system(size: 11, weight: .medium))
      .frame(width: 16)
      .foregroundStyle(
        (!run.finished ? palette.mutedForeground : failed ? palette.negative : palette.positive)
          .color)
      Text((run.baseline ? "Base · " : "") + run.command)
        .font(.mono(13))
        .foregroundStyle(palette.foreground.color)
        .lineLimit(1)
        .truncationMode(.middle)
      Text(status)
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .shimmer(live && !run.finished)
      if let duration = run.durationMs {
        Text(Format.duration(duration))
          .font(.mono(12))
          .foregroundStyle(palette.mutedForeground.color)
      }
    } content: {
      CodeBlock(text: run.output, maxHeight: 256)
    }
  }
}

/// A long progress report, shown as its opening line until asked for the rest.
private struct AgentUpdate: View {
  let text: String
  let submission: String?
  @Environment(\.palette) private var palette
  @State private var open = false

  var body: some View {
    let preview = ThreadBuilder.preview(text)
    VStack(alignment: .leading, spacing: 6) {
      MarkdownView(text: open ? text : (preview ?? text), size: 14).equatable()
      if open, let submission { MarkdownView(text: submission, size: 14).equatable() }
      if preview != nil || submission != nil {
        Button(open ? "Hide details" : "Show details") {
          withAnimation(.quick) { open.toggle() }
        }
        .buttonStyle(.plain)
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
      }
    }
  }
}

struct ModelChangeLine: View {
  let change: ModelChange
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 12) {
      Hairline()
      Text("Model changed from \(modelName(change.from)) to \(modelName(change.to)).")
        .font(.app(12))
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize()
      Hairline()
    }
    .padding(.vertical, 4)
  }
}

/// Only how long the model thinks, so this says less than a new model does.
struct EffortChangeLine: View {
  let change: EffortChange
  @Environment(\.palette) private var palette

  var body: some View {
    Text("Thinking changed from \(Effort.label(change.from)) to \(Effort.label(change.to))")
      .font(.app(11))
      .foregroundStyle(palette.mutedForeground.color)
      .frame(maxWidth: .infinity)
  }
}

/// What the reader said: a bordered card on the right, with who and when above it.
struct MessageBubble<Content: View>: View {
  let name: String
  var at: String?
  var pending = false
  @ViewBuilder var content: () -> Content
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .trailing, spacing: 4) {
      HStack(spacing: 6) {
        Text(name).font(.app(12)).foregroundStyle(palette.mutedForeground.color)
        if let at {
          Text(Format.time(at))
            .font(.mono(11))
            .foregroundStyle(palette.mutedForeground.color.opacity(0.8))
        }
      }
      content()
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(palette.card.color, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
        .frame(maxWidth: 580, alignment: .trailing)
        .opacity(pending ? 0.6 : 1)
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }
}

/// The request that opened the chat. Long ones are cut until asked for.
struct PromptBubble: View {
  let task: TaskDto
  @Environment(\.palette) private var palette
  @State private var expanded = false

  private var isLong: Bool {
    task.prompt.count > 480 || task.prompt.components(separatedBy: "\n").count > 5
  }

  var body: some View {
    MessageBubble(name: "You", at: task.createdAt) {
      VStack(alignment: .leading, spacing: 8) {
        if isLong && !expanded {
          Text(task.prompt)
            .font(.app(15))
            .lineSpacing(4.5)
            .foregroundStyle(palette.foreground.color)
            .lineLimit(5)
            .textSelection(.enabled)
        } else {
          MarkdownView(text: task.prompt, hugging: true).equatable()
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
