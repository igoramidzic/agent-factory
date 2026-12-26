import SwiftUI

/// The threads on a merge request, which can be answered, resolved and picked for a fix. Follows
/// the web app's `pages/reviews.tsx` and `discussion-controls.tsx`.
struct ReviewDiscussions: View {
  let review: ReviewModel
  let shown: ReviewModel.Shown
  @Environment(\.palette) private var palette

  var body: some View {
    let detail = shown.detail
    let page = detail.discussions
    let open = page.threads.filter { $0.unresolved == true }.count
    let picked = review.selection?.threads ?? []
    VStack(alignment: .leading, spacing: 12) {
      Text(
        "Discussions · \(open) open"
          + (page.next != nil || page.partial ? " in loaded threads" : "")
      )
      .font(.app(14, .semibold))
      .accessibilityAddTraits(.isHeader)
      if page.threads.isEmpty {
        Text("No comments on this page.").foregroundStyle(palette.mutedForeground.color)
      }
      if page.partial { Text("Some comments are shortened or omitted.") }
      if !picked.isEmpty { selection(detail, picked) }
      ForEach(page.threads) { thread in
        ThreadView(review: review, shown: shown, thread: thread)
          .id(ReviewSpot.thread(thread.id))
      }
      if page.next != nil {
        if detail.pin != nil {
          Button("More discussions") { review.live.refresh(more: true) }
            .buttonStyle(.app(.outline))
            .disabled(review.live.loading)
        } else {
          Text("More discussions in GitLab.")
        }
      }
    }
    .font(.app(13))
    .foregroundStyle(palette.foreground.color)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func selection(_ detail: ReviewDetail, _ picked: [DiscussionThreadRef]) -> some View {
    HStack(alignment: .top, spacing: 8) {
      Text("\(picked.count) selected").frame(minHeight: 28)
      if review.selectionIsStale {
        Text("Selection changed or is no longer loaded. Check the threads and select again.")
          .fixedSize(horizontal: false, vertical: true)
          .frame(minHeight: 28)
      } else if let pin = detail.pin {
        ReviewFixButton(
          review: review, pin: pin, chat: detail.chat, selection: .discussions(picked))
      }
      Spacer(minLength: 0)
      Button("Clear selection") { review.clearSelection() }
        .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
    }
    .padding(8)
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }
}

private struct ThreadView: View {
  let review: ReviewModel
  let shown: ReviewModel.Shown
  let thread: DiscussionThread
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let detail = shown.detail
    VStack(alignment: .leading, spacing: 12) {
      if review.canFix, thread.unresolved == true, thread.version != nil,
        !thread.notes.contains(where: { $0.placement == "outdated" })
      {
        picker
      }
      ForEach(thread.notes) { note in
        self.note(note).id(ReviewSpot.note(note.id))
      }
      if let actions = detail.discussionActions, let pin = detail.pin {
        DiscussionControls(
          review: review, writer: review.writer(for: thread.id, as: actions.actor),
          actions: actions, thread: thread, pin: pin)
      }
    }
    .padding(.leading, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay(alignment: .leading) { Rectangle().fill(palette.border.color).frame(width: 2) }
    .overlay {
      if review.spot == .thread(thread.id) {
        Rectangle().strokeBorder(palette.ring.color, lineWidth: 1).padding(-5)
          .allowsHitTesting(false)
      }
    }
  }

  private var picker: some View {
    let picked = review.selection?.threads ?? []
    let checked = picked.contains { $0.id == thread.id }
    let title = "Select thread #\(thread.notes.first.map { String($0.id) } ?? "") for a fix"
    return Button {
      review.pick(thread, !checked)
    } label: {
      HStack(spacing: 8) {
        CheckBox(checked: checked)
        Text(title)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(
      review.selectionIsStale || (picked.count >= ReviewModel.selectionLimit && !checked)
    )
    .accessibilityLabel(title)
    .accessibilityValue(checked ? "Checked" : "Not checked")
    .accessibilityAddTraits(.isToggle)
  }

  private func note(_ note: DiscussionThread.Note) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 0) {
        Text(
          "@\(note.author) · \(ReviewText.date(note.created)) · \(thread.unresolved.map { $0 ? "Open" : "Resolved" } ?? "Comment") · "
        )
        .foregroundStyle(palette.mutedForeground.color)
        ReviewLink("#" + String(note.id)) { review.follow(thread.id) }
          .accessibilityLabel("Link to discussion #\(String(note.id))")
          .help("Link to discussion #\(String(note.id))")
          .onRightClick { point in
            model.floating.menu(
              "thread:" + thread.id, anchor: CGRect(origin: point, size: .zero),
              placement: .pointer, entries: [.item("Copy link", icon: "link") { copyLink() }])
          }
      }
      if let anchor = note.anchor, note.placement == "current" {
        ReviewAnchorLink(review: review, anchor: anchor, diff: shown.diff)
      } else {
        Text(
          note.placement == "outdated"
            ? "Outdated · " + (note.anchor.map(ReviewText.label) ?? "") : "Unplaced")
      }
      Text(note.body)
        .lineSpacing(4)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay {
      if review.spot == .note(note.id) {
        Rectangle().strokeBorder(palette.ring.color, lineWidth: 1).padding(-5)
          .allowsHitTesting(false)
      }
    }
  }

  /// The thread's address on the web, to send to someone.
  private func copyLink() {
    let id = thread.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? thread.id
    model.copy(
      model.serverURL + "/reviews/\(review.key.project)/\(review.key.iid)?thread=" + id,
      message: "Link copied")
  }
}

/// A line that a comment or an answer is about. It leads there while the line is in the diff.
struct ReviewAnchorLink: View {
  let review: ReviewModel
  let anchor: ReviewAnchor
  let diff: ReviewDiff?

  var body: some View {
    if ReviewText.placed(anchor, in: diff) {
      ReviewLink(ReviewText.label(anchor)) { review.jump(to: .line(anchor)) }
    } else {
      Text(ReviewText.label(anchor) + " · line unavailable")
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// Replies to a thread on GitLab, resolves it or opens it again, once that is confirmed.
private struct DiscussionControls: View {
  let review: ReviewModel
  @Bindable var writer: DiscussionWriter
  let actions: ReviewDetail.Actions
  let thread: DiscussionThread
  let pin: ReviewPin
  @Environment(\.palette) private var palette

  var body: some View {
    let pending = writer.pending(actions, thread)
    if thread.version != nil || pending != nil || writer.draft != nil {
      VStack(alignment: .leading, spacing: 8) {
        if pending != nil {
          Text("Delivery unknown. Check the discussion before taking another action.")
            .fixedSize(horizontal: false, vertical: true)
          Button("Check GitLab again", action: submit)
            .buttonStyle(.app(.outline, height: 28, fontSize: 13))
            .disabled(writer.busy)
        } else if let draft = writer.draft {
          form(draft)
        } else {
          offers
        }
        if !writer.message.isEmpty {
          Text(writer.message)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
  }

  private var offers: some View {
    HStack(spacing: 8) {
      Button("Reply") { writer.start("reply", thread, pin) }
        .buttonStyle(.app(.outline, height: 28, fontSize: 13))
      if actions.canResolve, let unresolved = thread.unresolved {
        Button(unresolved ? "Resolve thread" : "Reopen thread") {
          writer.start(unresolved ? "resolve" : "reopen", thread, pin)
        }
        .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
      }
      Text("GitLab · @" + actions.login).foregroundStyle(palette.mutedForeground.color)
    }
  }

  private func form(_ draft: DiscussionWriter.Draft) -> some View {
    let stale = writer.isStale(thread, pin)
    let reply = draft.action == "reply"
    let empty = draft.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let ready = !writer.busy && !stale && (reply ? !empty : actions.canResolve)
    return VStack(alignment: .leading, spacing: 8) {
      if reply {
        Text("Public reply as @" + actions.login)
        PlainTextBox(
          label: "Public reply as @" + actions.login,
          text: Binding(
            get: { writer.draft?.body ?? "" }, set: { writer.draft?.body = $0 }),
          limit: 4000, lines: 3...14, autofocus: true, readOnly: writer.busy,
          onCommandReturn: { if ready { submit() } })
      } else {
        Text(
          "\(draft.action == "resolve" ? "Resolve" : "Reopen") this thread in GitLab as @\(actions.login)?"
        )
      }
      if stale {
        Text("This discussion changed. Check the new version and start again.")
          .fixedSize(horizontal: false, vertical: true)
      }
      HStack(spacing: 8) {
        Button(
          writer.busy ? "Sending…" : reply ? "Post reply" : "Confirm " + draft.action,
          action: submit
        )
        .buttonStyle(.app(.primary, height: 28, fontSize: 13))
        .disabled(!ready)
        Button("Cancel") { writer.cancel() }
          .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
          .disabled(writer.busy)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(palette.muted.color.opacity(0.3), ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }

  private func submit() {
    Task { await writer.submit(review, actions, thread, pin) }
  }
}
