import SwiftUI

/// Rows that only the history of a task from before chats has. Follows the web app's
/// `components/older-rows.tsx`.
struct OlderRow: View {
  let kind: TimelineItem.Kind
  let at: String
  @Environment(\.palette) private var palette

  var body: some View {
    switch kind {
    case .step(let step, let detail):
      let setup = Steps.setup.contains(step)
      VStack(alignment: .leading, spacing: 10) {
        if !setup { Hairline() }
        HStack(spacing: 8) {
          Text(Steps.labels[step] ?? step)
            .font(.app(14, setup ? .regular : .semibold))
            .foregroundStyle((setup ? palette.mutedForeground : palette.foreground).color)
          if let detail {
            Text(detail).font(.app(14)).foregroundStyle(palette.mutedForeground.color)
          }
        }
      }
      .padding(.vertical, setup ? 4 : 8)

    case .checks(let checks):
      ChecksList(checks: checks).padding(.vertical, 6)

    case .review(let review):
      ReviewCard(review: review).padding(.vertical, 6)

    case .question(let question):
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Image(systemName: "questionmark.circle")
            .font(.system(size: 13))
            .foregroundStyle(palette.primary.color)
          Text("Asked you").font(.app(14, .medium)).foregroundStyle(palette.foreground.color)
        }
        MarkdownView(text: question, size: 14, muted: true, lineLimit: 2).equatable()
      }
      .padding(.vertical, 6)

    case .answer(_, let text, let responses):
      AnswerRow(at: at, text: text, responses: responses)

    case .pullRequest(let updated, let url, let number):
      let gitlab = HostLogo.provider(of: url) == "gitlab"
      HStack(spacing: 6) {
        Image(systemName: "arrow.triangle.pull")
          .font(.system(size: 12))
          .foregroundStyle(palette.positive.color)
        Text("Merge request \(updated ? "updated" : "opened")")
          .font(.app(14, .medium))
          .foregroundStyle(palette.foreground.color)
        link(url, number.map { (gitlab ? "!" : "#") + String($0) } ?? "link")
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
        link(url, "open a merge request")
      }
      .padding(.vertical, 6)

    default:
      EmptyView()
    }
  }

  @ViewBuilder
  private func link(_ url: String?, _ title: String) -> some View {
    if let url = url.flatMap(URL.init(string:)) {
      Link(title, destination: url)
        .font(.app(14))
        .underline()
        .tint(palette.foreground.color)
    }
  }
}

/// What the requester answered, each choice under the question it settles.
private struct AnswerRow: View {
  let at: String
  let text: String?
  let responses: [AnsweredQuestion]
  @Environment(\.palette) private var palette

  private var copied: String? {
    let all =
      responses.map { response in
        [response.question, "**\(response.answer)**", response.note].compactMap { $0 }
          .joined(separator: "\n\n")
      } + [text].compactMap { $0 }
    return all.isEmpty ? nil : all.joined(separator: "\n\n")
  }

  var body: some View {
    MessageBubble(name: "You answered", at: at, copy: copied) {
      VStack(alignment: .leading, spacing: 10) {
        ForEach(Array(responses.enumerated()), id: \.offset) { index, response in
          if index > 0 { Hairline() }
          VStack(alignment: .leading, spacing: 6) {
            MarkdownView(text: response.question, size: 13, muted: true, hugging: true).equatable()
            Text(response.answer).font(.app(15, .medium))
            if let note = response.note { Text(note).font(.app(15)) }
          }
        }
        if let text { Text(text).font(.app(15)) }
        if responses.isEmpty && text == nil { Text("Answer submitted").font(.app(15)) }
      }
      .foregroundStyle(palette.foreground.color)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
    }
  }
}

struct VerificationRow: View {
  let checks: [CheckResult]

  var body: some View {
    let failed = checks.filter { !$0.passed }.count
    ActivityLine(
      icon: "checklist",
      label: checks.isEmpty
        ? "Checks" : Format.count(checks.count, "check") + (failed > 0 ? "" : " passed"),
      warning: failed > 0 ? "\(failed) failed" : nil, expandable: !checks.isEmpty
    ) {
      ChecksList(checks: checks)
    }
  }
}

private struct ChecksList: View {
  let checks: [CheckResult]
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ForEach(Array(checks.enumerated()), id: \.offset) { _, check in
        Disclosure(expandable: check.output != nil) {
          Image(systemName: check.passed ? "checkmark.circle" : "xmark.circle")
            .font(.system(size: 12))
            .foregroundStyle((check.passed ? palette.positive : palette.negative).color)
            .accessibilityLabel(check.passed ? "Passed" : "Failed")
          Text(check.command)
            .font(.mono(13))
            .foregroundStyle(palette.foreground.color)
            .multilineTextAlignment(.leading)
          if !check.passed && check.failedOnBase {
            Text("fails on base too")
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color)
              .fixedSize()
          }
          Spacer(minLength: 0)
          if let duration = check.durationMs {
            Text(Format.duration(duration))
              .font(.app(12))
              .monospacedDigit()
              .foregroundStyle(palette.mutedForeground.color.opacity(0.7))
              .fixedSize()
          }
        } content: {
          Terminal(text: check.output ?? "")
        }
      }
    }
  }
}

private struct ReviewCard: View {
  let review: ReviewRound
  @Environment(\.palette) private var palette

  var body: some View {
    let approved = review.verdict == "approve"
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text("Review" + (review.round.map { " round \($0)" } ?? "")).font(.app(14, .medium))
        if let verdict = review.verdict {
          let color = (approved ? palette.positive : palette.warning).color
          Label(
            verdict.replacingOccurrences(of: "_", with: " ").capitalized,
            systemImage: approved ? "checkmark.circle" : "questionmark.circle"
          )
          .font(.app(12, .medium))
          .foregroundStyle(color)
          .padding(.horizontal, 6)
          .frame(height: 20)
          .background(color.opacity(0.1), ignoresSafeAreaEdges: [])
        }
        if review.advisory {
          Text("advisory").font(.app(13)).foregroundStyle(palette.mutedForeground.color)
        }
      }
      .foregroundStyle(palette.foreground.color)
      if let summary = review.summary { AgentUpdate(text: summary, submission: nil, size: 14) }
      ForEach(Array(review.findings.enumerated()), id: \.offset) { _, finding in
        let serious = finding.severity == "blocker" || finding.severity == "major"
        let color = (serious ? palette.negative : palette.mutedForeground).color
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(finding.severity.uppercased())
            .font(.app(11, .medium))
            .foregroundStyle(color)
            .padding(.horizontal, 4)
            .background(
              serious ? color.opacity(0.1) : palette.muted.color, ignoresSafeAreaEdges: [])
          Text(finding.title)
            .font(.app(14))
            .foregroundStyle(palette.foreground.color)
            .fixedSize(horizontal: false, vertical: true)
            .help(finding.location ?? "")
        }
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }
}

/// An agent's report. A long one shows its first lines, with the rest one click away.
struct AgentUpdate: View {
  let text: String
  let submission: String?
  var size: CGFloat = 15
  @Environment(\.palette) private var palette
  @State private var open = false

  var body: some View {
    if let preview = ThreadBuilder.preview(text) {
      VStack(alignment: .leading, spacing: 4) {
        if !open { MarkdownView(text: preview, size: size, lineLimit: 4).equatable() }
        Button {
          withAnimation(.quick) { open.toggle() }
        } label: {
          HStack(spacing: 4) {
            Text(open ? "Hide details" : "Show details")
            Chevron(open: open)
          }
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .padding(.vertical, 4)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        if open {
          MarkdownView(text: text, size: size).equatable()
          if let submission {
            VStack(alignment: .leading, spacing: 4) {
              Text("Submitted summary")
                .font(.app(13, .medium))
                .foregroundStyle(palette.mutedForeground.color)
              MarkdownView(text: submission, size: size).equatable()
            }
            .padding(.leading, 12)
            .overlay(alignment: .leading) {
              Rectangle().fill(palette.input.color).frame(width: 1)
            }
            .padding(.top, 8)
          }
        }
      }
    } else {
      MarkdownView(text: text, size: size).equatable()
    }
  }
}
