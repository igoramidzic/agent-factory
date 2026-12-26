import SwiftUI

/// Questions about a merge request and their answers, beside its diff. Follows the `Chat` part of
/// the web app's `pages/reviews.tsx`.
struct ReviewChatView: View {
  @Bindable var review: ReviewModel
  let shown: ReviewModel.Shown
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let detail = shown.detail
    let chat = detail.chat
    VStack(alignment: .leading, spacing: 12) {
      Text("Chat").font(.app(14, .semibold)).accessibilityAddTraits(.isHeader)
      Text("Questions stay in chat. A diagnosis includes selected job evidence.")
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize(horizontal: false, vertical: true)
      if let chat, chat.published {
        ReviewLink("Return to chat and unpublished work →") { model.open(chat.taskId) }
      }
      ForEach(chat?.turns ?? []) { turn in self.turn(turn) }
      if detail.pin != nil && detail.state == "opened" { form(chat) }
    }
    .font(.app(13))
    .foregroundStyle(palette.foreground.color)
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }

  private func turn(_ turn: ReviewChat.Turn) -> some View {
    let detail = shown.detail
    // It was asked of an earlier revision or of an earlier run of the pipeline.
    let stale =
      turn.answer?.stale == true || detail.pin != turn.pin
      || (turn.job.map { $0.pipeline != detail.ci?.pipeline } ?? false)
    return VStack(alignment: .leading, spacing: 8) {
      Hairline().padding(.bottom, 4)
      Text(turn.question).font(.app(13, .medium)).textSelection(.enabled)
      Text(
        (stale ? "Historical · " : "")
          + "Version \(String(turn.pin.version)) · \(turn.pin.head.prefix(12)) → \(turn.pin.target)"
      )
      .foregroundStyle(palette.mutedForeground.color)
      Text(
        turn.answer?.text
          ?? (turn.pending
            ? "Reading this revision…" : "Review interrupted. Refresh and ask again.")
      )
      .lineSpacing(4)
      .textSelection(.enabled)
      if !stale {
        ForEach(Array((turn.answer?.citations ?? []).enumerated()), id: \.offset) { _, citation in
          self.citation(citation)
        }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder
  private func citation(_ citation: ReviewCitation) -> some View {
    switch citation {
    case .job(let id, let line):
      ReviewLink("Job #\(String(id)) · line \(String(line))") { review.jump(to: .job(id)) }
    case .note(let id):
      ReviewLink("Note #\(String(id))") { review.jump(to: .note(id)) }
    case .line(let anchor):
      ReviewAnchorLink(review: review, anchor: anchor, diff: shown.diff)
    }
  }

  private func form(_ chat: ReviewChat?) -> some View {
    let empty = review.question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let ready = !review.asking && chat?.busy != true && !empty
    return VStack(alignment: .leading, spacing: 8) {
      PlainTextBox(
        label: "Ask in chat", placeholder: "What could break if we merge this change?",
        text: $review.question, limit: 4000, lines: 3...14, readOnly: review.asking,
        onCommandReturn: { if ready { ask() } })
      if !review.askError.isEmpty {
        Text(review.askError)
          .foregroundStyle(palette.negative.color)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      Button(action: ask) {
        HStack(spacing: 6) {
          Image(systemName: "paperplane").font(.system(size: 12))
          Text(chat?.busy == true ? "Chat in progress" : "Ask in chat")
        }
        .frame(maxWidth: .infinity)
      }
      .buttonStyle(.app(.primary))
      .disabled(!ready)
    }
  }

  private func ask() { Task { await review.ask() } }
}
