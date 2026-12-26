import Foundation

/// Somewhere on a merge request's page that can be jumped to.
enum ReviewSpot: Hashable {
  case file(Int)
  case line(ReviewAnchor)
  case thread(String)
  case note(Int)
  case job(Int)
}

/// One merge request on screen, and what the reader is writing about it. Follows the web app's
/// `pages/reviews.tsx`.
@MainActor
@Observable
final class ReviewModel {
  struct Shown {
    var detail: ReviewDetail
    var diff: ReviewDiff?
  }

  /// The threads picked for a fix, with the version they were picked in.
  struct Selection: Equatable {
    var pin: ReviewPin
    var threads: [DiscussionThreadRef]
  }

  static let selectionLimit = 8

  let key: ReviewKey
  let api: ReviewAPI
  let live = LiveReview<Shown>(
    busy: { $0.detail.chat?.turns.contains(where: \.pending) == true })

  /// The thread that was linked to. It is read even when it is on a later page.
  private(set) var thread: String?
  /// The job whose log is being looked at.
  private(set) var job: Int?
  /// The place that was jumped to last, which is ringed.
  private(set) var spot: ReviewSpot?
  /// Bumped with every jump, also one to the same place again.
  private(set) var jumps = 0

  // The question
  var question = ""
  private(set) var asking = false
  private(set) var askError = ""
  /// Kept until it is answered for, so that asking again after a lost answer asks once.
  @ObservationIgnored private var asked: ReviewQuestionInput?

  // The discussions
  private(set) var selection: Selection?
  @ObservationIgnored private var writers: [String: DiscussionWriter] = [:]
  @ObservationIgnored private var actor: Int?

  init(key: ReviewKey, api: ReviewAPI) {
    self.key = key
    self.api = api
    live.load = { [weak self] prior, more in
      guard let self else { throw CancellationError() }
      return try await self.read(prior, more: more)
    }
    live.onDenied = { [weak self] in self?.dropLocal() }
  }

  private func read(_ prior: Shown?, more: Bool) async throws -> Shown {
    if more, var next = prior, let pin = next.detail.pin, let page = next.detail.discussions.next {
      let answer = try await api.reviewDiscussions(pin, page: page)
      var threads = next.detail.discussions.threads
      for thread in answer.threads {
        if let index = threads.firstIndex(where: { $0.id == thread.id }) {
          threads[index] = thread
        } else {
          threads.append(thread)
        }
      }
      next.detail.discussions = DiscussionPage(
        next: answer.next, partial: answer.partial || next.detail.discussions.partial,
        threads: threads)
      return next
    }
    let wanted = thread
    let detail = try await api.reviewDetail(key, thread: wanted)
    var diff: ReviewDiff?
    if let pin = detail.pin {
      if let known = prior?.diff, prior?.detail.pin == pin {
        diff = known
      } else {
        diff = try await api.reviewDiff(pin)
      }
    }
    if let wanted, wanted == waiting,
      detail.discussions.threads.contains(where: { $0.id == wanted })
    {
      waiting = nil
      // After the page has drawn it.
      Task { jump(to: .thread(wanted)) }
    }
    return Shown(detail: detail, diff: diff)
  }

  /// Takes the merge request and all that was written about it off the screen: access to it may
  /// be gone. A fresh read then says.
  func recheck() {
    dropLocal()
    live.clear()
    live.refresh()
  }

  private func dropLocal() {
    question = ""
    askError = ""
    asked = nil
    selection = nil
    writers = [:]
  }

  // MARK: Places

  /// The linked thread that has not been jumped to yet.
  @ObservationIgnored private var waiting: String?

  func jump(to spot: ReviewSpot) {
    self.spot = spot
    jumps += 1
  }

  /// Follows the link to a thread: it is read again, and shown.
  func follow(_ thread: String) {
    self.thread = thread
    waiting = thread
    live.refresh()
  }

  func select(job: Int) {
    self.job = job
    guard thread != nil else { return }
    thread = nil
    live.refresh()
  }

  // MARK: Questions

  func ask() async {
    let text = question
    guard let pin = live.data?.detail.pin, !asking,
      !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { return }
    let input: ReviewQuestionInput
    if let asked, asked.question == text, asked.pin == pin {
      input = asked
    } else {
      input = ReviewQuestionInput(pin: pin, requestId: newRequestId(), question: text)
      asked = input
    }
    asking = true
    askError = ""
    defer { asking = false }
    do {
      _ = try await api.askReview(input)
      asked = nil
      question = ""
      live.refresh()
    } catch {
      askError = errorMessage(error)
      let status = (error as? APIError)?.status ?? 0
      if status == 403 || status == 404 { recheck() } else if status == 409 { live.refresh() }
    }
  }

  // MARK: Discussions

  /// Threads can be fixed in the chat that published the merge request.
  var canFix: Bool {
    guard let detail = live.data?.detail else { return false }
    return detail.pin?.state == "opened" && detail.chat?.published == true
      && detail.chat?.fixes == true
  }

  /// Something moved on since the threads were picked.
  var selectionIsStale: Bool {
    guard let selection, let detail = live.data?.detail else { return false }
    return !canFix || selection.pin != detail.pin
      || selection.threads.contains { chosen in
        !detail.discussions.threads.contains {
          $0.id == chosen.id && $0.version == chosen.version && $0.unresolved == true
        }
      }
  }

  func pick(_ thread: DiscussionThread, _ on: Bool) {
    guard let pin = live.data?.detail.pin, let version = thread.version else { return }
    var threads = selection?.threads ?? []
    threads.removeAll { $0.id == thread.id }
    if on { threads.append(DiscussionThreadRef(id: thread.id, version: version)) }
    selection = Selection(pin: pin, threads: threads)
  }

  func clearSelection() { selection = nil }

  /// What is being written in a thread. Belongs to the person it is written as.
  func writer(for thread: String, as actor: Int) -> DiscussionWriter {
    if self.actor != actor {
      self.actor = actor
      writers = [:]
    }
    if let known = writers[thread] { return known }
    let writer = DiscussionWriter()
    writers[thread] = writer
    return writer
  }
}

func newRequestId() -> String { UUID().uuidString.lowercased() }

/// A public reply in a thread, or its resolving or reopening, until GitLab has it. What is typed
/// stays with this thread and is never filled in from the chat. Follows the web app's
/// `discussion-controls.tsx`.
@MainActor
@Observable
final class DiscussionWriter {
  struct Draft: Equatable {
    /// `reply`, `resolve` or `reopen`.
    var action: String
    var pin: ReviewPin
    var version: String
    var body = ""
  }

  var draft: Draft?
  private(set) var busy = false
  private(set) var message = ""
  /// A request whose outcome was never heard.
  private(set) var uncertain: String?

  func pending(_ actions: ReviewDetail.Actions, _ thread: DiscussionThread) -> String? {
    actions.pending.first { $0.thread == thread.id }?.requestId ?? uncertain
  }

  func isStale(_ thread: DiscussionThread, _ pin: ReviewPin) -> Bool {
    guard let draft else { return false }
    return draft.pin != pin || draft.version != thread.version
  }

  func start(_ action: String, _ thread: DiscussionThread, _ pin: ReviewPin) {
    guard let version = thread.version else { return }
    message = ""
    draft = Draft(action: action, pin: pin, version: version)
  }

  func cancel() {
    draft = nil
    message = ""
  }

  func submit(
    _ review: ReviewModel, _ actions: ReviewDetail.Actions, _ thread: DiscussionThread,
    _ pin: ReviewPin
  ) async {
    guard !busy else { return }
    let request: DiscussionActionInput
    if let pending = pending(actions, thread) {
      request = DiscussionActionInput(
        action: "check", requestId: pending, project: pin.project, iid: pin.iid)
    } else if let draft, !isStale(thread, pin) {
      request = DiscussionActionInput(
        action: draft.action, requestId: newRequestId(), actor: actions.actor, pin: pin,
        thread: DiscussionThreadRef(id: thread.id, version: draft.version),
        body: draft.action == "reply"
          ? draft.body.trimmingCharacters(in: .whitespacesAndNewlines) : nil)
    } else {
      return
    }
    busy = true
    message = ""
    defer { busy = false }
    do {
      let result = try await review.api.discussionAction(request)
      switch result.status {
      case "uncertain": uncertain = result.requestId
      case "confirmed":
        uncertain = nil
        draft = nil
        message =
          switch result.action {
          case "reply": "Reply posted."
          case "resolve": "Thread resolved."
          default: "Thread reopened."
          }
      default:
        uncertain = nil
        message = "GitLab rejected the action. Review the thread and your permissions."
      }
      review.live.refresh()
    } catch let error as APIError where error.status > 0 && error.status < 500 {
      if error.code == "discussion_receipt" {
        uncertain = nil
      } else if error.status == 403 || error.status == 404 {
        return review.recheck()
      }
      message = error.message
      review.live.refresh()
    } catch {
      uncertain = request.requestId
      review.live.refresh()
    }
  }
}

/// Asks the linked chat to fix something. The same choice sent again after a lost answer is the
/// same request. Follows the web app's `review-fix.tsx`.
@MainActor
@Observable
final class ReviewFixer {
  private(set) var pending = false
  private(set) var error: String?
  /// What the error is about, so that it goes when something else is picked.
  private(set) var last: ReviewFixInput?

  /// Returns the chat that does it.
  func start(
    _ review: ReviewModel, chat: String, pin: ReviewPin, _ selection: ReviewFixInput.Selection,
    onTraceUnavailable: ((String) -> Void)?
  ) async -> String? {
    guard !pending else { return nil }
    let input = ReviewFixInput(
      taskId: chat, requestId: "", pin: pin, selection: selection)
    if !isLast(input) {
      last = input
      last?.requestId = newRequestId()
    }
    guard let request = last else { return nil }
    pending = true
    error = nil
    defer { pending = false }
    do {
      return try await review.api.fixReview(request)
    } catch {
      self.error = errorMessage(error)
      guard let refusal = error as? APIError else { return nil }
      if [401, 403, 404, 409].contains(refusal.status) {
        review.recheck()
      } else if refusal.status == 422, let onTraceUnavailable {
        onTraceUnavailable(refusal.message)
        review.live.refresh()
      }
      return nil
    }
  }

  func isLast(_ input: ReviewFixInput) -> Bool {
    guard var last else { return false }
    last.requestId = input.requestId
    return last == input
  }
}
