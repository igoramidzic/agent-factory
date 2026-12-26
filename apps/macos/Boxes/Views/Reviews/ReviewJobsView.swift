import SwiftUI

/// The jobs GitLab ran for this revision, and why one failed. Follows the web app's
/// `review-jobs.tsx`.
struct ReviewJobs: View {
  let review: ReviewModel
  let detail: ReviewDetail
  @Environment(\.palette) private var palette
  @State private var all = false

  /// A job's excerpt belongs to one revision of the merge request and one run of its pipeline.
  private struct Run: Hashable {
    var job: Int
    var pin: ReviewPin
    var pipeline: Int?
    var sha: String?
  }

  var body: some View {
    if let pin = detail.pin, let ci = detail.ci {
      let jobs = ReviewText.sorted(ci.jobs ?? [])
      let selected = review.job
      let visible = ReviewText.visible(jobs, all: all, selected: selected)
      VStack(alignment: .leading, spacing: 8) {
        heading(ci)
        if ci.jobs == nil && ci.status != "unavailable" {
          Text("Jobs unavailable. Check your access in GitLab.")
        }
        if ci.jobs?.isEmpty == true { Text("No jobs reported yet.") }
        if let selected, !jobs.contains(where: { $0.id == selected }) {
          Text("The selected job is no longer current.")
            .foregroundStyle(palette.mutedForeground.color)
        }
        if !jobs.isEmpty {
          VStack(spacing: 0) {
            Hairline()
            ForEach(visible) { job in
              JobRow(
                review: review, detail: detail, pin: pin, job: job,
                ref: job.status == "failed" && !job.erased && ci.traces && pin.state == "opened"
                  ? ci.pipeline.map { ReviewJobRef(pipeline: $0, job: job.id) } : nil
              )
              .id(Run(job: job.id, pin: pin, pipeline: ci.pipeline, sha: ci.sha))
              .id(ReviewSpot.job(job.id))
              Hairline()
            }
          }
        }
        if visible.count < jobs.count {
          Button("Show all \(jobs.count) jobs") { all = true }
            .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
        }
        if ci.partial { Text("Partial job list. See the full pipeline in GitLab.") }
      }
      .font(.app(13))
      .foregroundStyle(palette.foreground.color)
      .accessibilityElement(children: .contain)
      .accessibilityLabel("GitLab CI")
    }
  }

  private func heading(_ ci: ReviewCi) -> some View {
    ReviewFlow(spacing: 12, lineSpacing: 4) {
      Text("GitLab CI").font(.app(14, .semibold)).accessibilityAddTraits(.isHeader)
      Text(ReviewText.pipeline(ci.kind))
      if let url = ci.url { ReviewLink("#" + (ci.pipeline.map { String($0) } ?? ""), url: url) }
      if let sha = ci.sha { Text(sha.prefix(12)).font(.mono(12)).textSelection(.enabled) }
      if ci.status != "unavailable" { Text(ci.status).font(.app(13, .semibold)) }
    }
  }
}

private struct JobRow: View {
  let review: ReviewModel
  let detail: ReviewDetail
  let pin: ReviewPin
  let job: ReviewJob
  /// Set where the log of a failed job can be read.
  let ref: ReviewJobRef?
  @Environment(\.palette) private var palette
  @State private var excerpt: ReviewTrace?
  @State private var busy = false
  @State private var error = ""
  /// Kept until it is answered for, so that asking again after a lost answer asks once.
  @State private var asked: ReviewQuestionInput?

  private var current: Bool { review.job == job.id }
  /// Only one job's log is open at a time.
  private var trace: ReviewTrace? { current ? excerpt : nil }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 12) {
        icon
        Text(job.stage).foregroundStyle(palette.mutedForeground.color)
        ReviewLink(job.name, url: job.url, font: .app(13, .medium))
        Spacer(minLength: 0)
        if let duration = job.duration {
          Text(Format.duration(duration * 1000))
            .monospacedDigit()
            .foregroundStyle(palette.mutedForeground.color)
        }
        Text(job.status + (job.optional ? " · optional" : ""))
        if job.erased {
          Text("Log erased")
        } else if let ref {
          Button(trace != nil ? "Hide excerpt" : busy ? "Loading…" : "View excerpt") {
            if trace != nil { excerpt = nil } else { Task { await load(ref) } }
          }
          .buttonStyle(.app(.outline, height: 26, padding: 8, fontSize: 13))
          .disabled(busy)
          .accessibilityValue(trace != nil ? "Expanded" : "Collapsed")
        }
      }
      .lineLimit(1)
      if let trace, let ref {
        excerptView(trace)
        HStack(alignment: .top, spacing: 8) {
          Button("Explain failure") { Task { await explain(ref) } }
            .buttonStyle(.app(.primary, height: 28, fontSize: 13))
            .disabled(busy || detail.chat?.busy == true)
          ReviewFixButton(review: review, pin: pin, chat: detail.chat, selection: .job(ref)) {
            excerpt = nil
            error = $0
          }
          Text("Includes these lines in chat.")
            .foregroundStyle(palette.mutedForeground.color)
            .frame(minHeight: 28)
          Spacer(minLength: 0)
        }
      }
      if !error.isEmpty {
        Text(error)
          .foregroundStyle(palette.negative.color)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(8)
    .background(current ? palette.muted.color.opacity(0.5) : .clear, ignoresSafeAreaEdges: [])
    .overlay {
      if review.spot == .job(job.id) {
        Rectangle().strokeBorder(palette.ring.color, lineWidth: 1).allowsHitTesting(false)
      }
    }
  }

  private var icon: some View {
    let (name, color): (String, RGB) =
      switch job.status {
      case "failed": ("xmark.circle", palette.negative)
      case "success": ("checkmark.circle", palette.positive)
      default: ("clock", palette.mutedForeground)
      }
    return Image(systemName: name)
      .font(.system(size: 13))
      .foregroundStyle(color.color)
      .frame(width: 16)
      .accessibilityHidden(true)
  }

  private func excerptView(_ trace: ReviewTrace) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("Selected log lines · sensitive or unrelated lines omitted")
        .font(.app(13, .medium))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.bottom, 4)
      ForEach(trace.lines, id: \.number) { line in
        HStack(alignment: .firstTextBaseline, spacing: 12) {
          Text(String(line.number)).foregroundStyle(palette.mutedForeground.color)
          Text(line.text)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
        }
        .font(.mono(12))
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(palette.muted.color, ignoresSafeAreaEdges: [])
  }

  private func load(_ ref: ReviewJobRef) async {
    await attempt {
      excerpt = nil
      review.select(job: job.id)
      excerpt = try await review.api.reviewTrace(pin, ref)
    }
  }

  private func explain(_ ref: ReviewJobRef) async {
    await attempt {
      let input =
        asked
        ?? ReviewQuestionInput(
          job: ref, pin: pin, requestId: newRequestId(),
          question: "Explain the failure in GitLab job #\(String(ref.job)).")
      asked = input
      _ = try await review.api.askReview(input)
      asked = nil
      review.live.refresh()
    }
  }

  private func attempt(_ work: () async throws -> Void) async {
    guard !busy else { return }
    busy = true
    error = ""
    defer { busy = false }
    do {
      try await work()
    } catch {
      if let refusal = error as? APIError, [403, 404, 409].contains(refusal.status) {
        review.recheck()
      } else {
        self.error = errorMessage(error)
      }
    }
  }
}

/// Hands a failed job or some threads to the chat that published the merge request. Follows the
/// web app's `review-fix.tsx`.
struct ReviewFixButton: View {
  let review: ReviewModel
  let pin: ReviewPin
  let chat: ReviewChat?
  let selection: ReviewFixInput.Selection
  var onTraceUnavailable: ((String) -> Void)?
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var fixer = ReviewFixer()

  var body: some View {
    if let chat, chat.published, chat.fixes == true, pin.state == "opened" {
      let input = ReviewFixInput(
        taskId: chat.taskId, requestId: "", pin: pin, selection: selection)
      VStack(alignment: .leading, spacing: 4) {
        Button(fixer.pending ? "Opening chat…" : "Fix in chat") {
          Task {
            if let id = await fixer.start(
              review, chat: chat.taskId, pin: pin, selection,
              onTraceUnavailable: onTraceUnavailable)
            {
              // The reader may have gone elsewhere meanwhile.
              if model.route == .reviews(review.key) { model.open(id) }
            }
          }
        }
        .buttonStyle(.app(.primary, height: 28, fontSize: 13))
        .disabled(chat.busy || fixer.pending || selection == .discussions([]))
        Text(
          chat.busy
            ? "Wait for the current turn to finish."
            : "Edit in the linked chat. Review the diff before publishing."
        )
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize(horizontal: false, vertical: true)
        if let error = fixer.error, fixer.isLast(input) {
          Text(error)
            .foregroundStyle(palette.foreground.color)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .font(.app(13))
    }
  }
}
