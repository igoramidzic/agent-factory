#if DEBUG
  import Foundation

  /// A made-up merge request to look at the Reviews pages with, where the server has none:
  /// `-snapshotSample YES`. It answers in memory, so replies, questions and fixes can be tried.
  final class ReviewSample: ReviewAPI, @unchecked Sendable {
    static let asked: ReviewSample? =
      UserDefaults.standard.bool(forKey: "snapshotSample") ? ReviewSample() : nil

    private let lock = NSLock()
    private var detail: ReviewDetail
    private let diff: ReviewDiff

    private static let pin = ReviewPin(
      project: 12, iid: 9, version: 22, base: String(repeating: "b", count: 40),
      start: String(repeating: "c", count: 40), head: "4f1d2a90c3e84f1d2a90c3e84f1d2a90c3e8aaaa",
      source: "feat/rounding", target: "main", state: "opened")

    init() {
      let anchor = ReviewAnchor(path: "src/prices.ts", side: "new", line: 8)
      func version(_ letter: String) -> String { String(repeating: letter, count: 64) }
      detail = ReviewDetail(
        project: 12, iid: 9, slug: "demo/shop/api",
        title: "Round totals once, after the discounts are in", author: "sam", draft: true,
        updated: "2026-12-19T09:30:00Z",
        url: "https://gitlab.example/demo/shop/api/-/merge_requests/9",
        created: "2026-12-18T14:05:00Z", state: "opened", source: "feat/rounding", target: "main",
        reviewers: ["pat", "alex"], fork: false, head: Self.pin.head, pin: Self.pin,
        pipeline: "failed",
        ci: ReviewCi(
          kind: "merge-request", pipeline: 42, sha: Self.pin.head,
          url: "https://gitlab.example/demo/shop/api/-/pipelines/42", status: "failed",
          jobs: [
            Self.job(101, "build", "compile", "success", 48),
            Self.job(102, "test", "prices", "failed", 125),
            Self.job(103, "test", "checkout", "running", nil),
            Self.job(104, "test", "lint", "failed", 12, optional: true, erased: true),
            Self.job(105, "deploy", "preview", "manual", nil),
            Self.job(106, "deploy", "docs", "success", 9),
          ], partial: true, traces: true),
        conflicts: false, mergeStatus: "ci_must_pass",
        approvals: .init(approved: false, remaining: 1, by: ["alex"]),
        discussions: DiscussionPage(
          next: 2, partial: false,
          threads: [
            DiscussionThread(
              id: "one", unresolved: true, version: version("a"),
              notes: [
                .init(
                  id: 12, author: "pat",
                  body:
                    "This rounds each line, so three items at 0.335 come to 1.02. Can we round the total once?",
                  created: "2026-12-18T15:12:00Z", placement: "current", anchor: anchor),
                .init(
                  id: 13, author: "sam", body: "Good catch. I moved it into `total`.",
                  created: "2026-12-18T15:40:00Z", placement: "current", anchor: anchor),
              ]),
            DiscussionThread(
              id: "two", unresolved: true, version: version("b"),
              notes: [
                .init(
                  id: 14, author: "alex", body: "Is the currency always two decimals?",
                  created: "2026-12-18T16:02:00Z", placement: "outdated",
                  anchor: ReviewAnchor(path: "src/math.ts", side: "old", line: 3))
              ]),
            DiscussionThread(
              id: "three", unresolved: false, version: version("c"),
              notes: [
                .init(
                  id: 15, author: "pat", body: "Name reads well now.",
                  created: "2026-12-18T17:20:00Z", placement: "unplaced")
              ]),
          ]),
        discussionActions: .init(actor: 10, login: "pat", canResolve: true, pending: []),
        chat: ReviewChat(
          taskId: "sample", published: true, fixes: true, busy: false,
          turns: [
            .init(
              turn: 1, pin: Self.pin, question: "What could break if we merge this?",
              answer: .init(
                text:
                  "Totals that used to round per line can differ by a cent. The refund path still rounds twice.",
                citations: [
                  .line(anchor), .note(12), .job(102, line: 17),
                  .line(ReviewAnchor(path: "src/gone.ts", side: "new", line: 4)),
                ], stale: false),
              pending: false)
          ]))
      let long = (1...900).map { number in
        ReviewDiff.Line(
          old: number > 300 && number < 320 ? nil : number, new: number,
          text: (number > 300 && number < 320 ? "+" : " ")
            + "  \"item.\(number)\": \"Item \(number)\",")
      }
      diff = ReviewDiff(
        partial: true,
        files: [
          .init(
            oldPath: "src/math.ts", newPath: "src/prices.ts", status: "renamed",
            lines: [
              .init(text: "@@ -1,8 +1,12 @@"),
              .init(old: 1, new: 1, text: " import { currency } from \"./currency\";"),
              .init(old: 2, new: 2, text: " "),
              .init(
                old: 3, text: "-export const line = (item: Item) => round(item.price * item.count);"
              ),
              .init(new: 3, text: "+/** Not rounded: only a total is. */"),
              .init(new: 4, text: "+export const line = (item: Item) => item.price * item.count;"),
              .init(old: 4, new: 5, text: " "),
              .init(old: 5, new: 6, text: " export function total(items: Item[]) {"),
              .init(
                old: 6, text: "-  return items.reduce((sum, item) => sum + line(item), 0);"),
              .init(
                new: 7,
                text:
                  "+  const sum = items.reduce((all, item) => all + line(item) * (1 - (item.discount ?? 0)), 0); // discounts come off each line, before the rounding"
              ),
              .init(new: 8, text: "+  return round(sum);"),
              .init(old: 7, new: 9, text: " }"),
            ]),
          .init(
            oldPath: "locales/en.json", newPath: "locales/en.json", status: "modified",
            lines: [.init(text: "@@ -1,880 +1,900 @@")] + long),
          .init(
            oldPath: "assets/logo.png", newPath: "assets/logo.png", status: "modified",
            omitted: "binary", lines: []),
        ])
    }

    private static func job(
      _ id: Int, _ stage: String, _ name: String, _ status: String, _ duration: Double?,
      optional: Bool = false, erased: Bool = false
    ) -> ReviewJob {
      ReviewJob(
        id: id, stage: stage, name: name, status: status, duration: duration,
        url: "https://gitlab.example/demo/shop/api/-/jobs/\(id)", erased: erased,
        optional: optional)
    }

    private func with<T>(_ work: () throws -> T) rethrows -> T {
      lock.lock()
      defer { lock.unlock() }
      return try work()
    }

    func reviews(authored: Bool, page: Int) async throws -> ReviewList {
      if authored { return ReviewList(items: []) }
      let row = with { detail }
      let first = ReviewRow(
        project: 12, iid: 9, slug: row.slug, title: row.title, author: row.author, draft: true,
        updated: row.updated)
      let rest = ["Cache the catalog for a minute", "Move the refund job to its own queue"]
        .enumerated().map { index, title in
          ReviewRow(
            project: 13 + index, iid: 40 + index, slug: "demo/shop/web", title: title,
            author: "alex", draft: false, updated: "2026-12-17T11:00:00Z")
        }
      return page == 1
        ? ReviewList(items: [first, rest[0]], next: 2) : ReviewList(items: [rest[0], rest[1]])
    }

    func openReview(url: String) async throws -> ReviewKey {
      guard url.contains("/-/merge_requests/") else {
        throw APIError(status: 400, message: "Enter the address of a GitLab merge request.")
      }
      return ReviewKey(project: 12, iid: 9)
    }

    func reviewDetail(_ key: ReviewKey, thread: String?) async throws -> ReviewDetail {
      try await Task.sleep(for: .milliseconds(150))
      if key.iid == 403 { throw APIError(status: 403, message: "GitLab review unavailable.") }
      var answer = with { detail }
      if key.iid == 7 {
        answer.pin = nil
        answer.fork = true
        answer.chat = nil
        answer.ci = nil
      }
      return answer
    }

    func reviewDiff(_ pin: ReviewPin) async throws -> ReviewDiff { diff }

    func reviewDiscussions(_ pin: ReviewPin, page: Int) async throws -> DiscussionPage {
      DiscussionPage(
        partial: true,
        threads: [
          DiscussionThread(
            id: "four",
            notes: [
              .init(
                id: 16, author: "sam", body: "Ready for another look.",
                created: "2026-12-19T08:00:00Z", placement: "unplaced")
            ])
        ])
    }

    func discussionAction(_ action: DiscussionActionInput) async throws -> DiscussionReceipt {
      try await Task.sleep(for: .milliseconds(200))
      return try with {
        guard let thread = action.thread,
          let index = detail.discussions.threads.firstIndex(where: { $0.id == thread.id })
        else { throw APIError(status: 409, message: "The discussion changed.") }
        if action.action == "reply" {
          detail.discussions.threads[index].notes.append(
            .init(
              id: 90 + detail.discussions.threads[index].notes.count, author: "pat",
              body: action.body ?? "", created: "2026-12-19T10:00:00Z", placement: "unplaced"))
        } else {
          detail.discussions.threads[index].unresolved = action.action == "reopen"
        }
        detail.discussions.threads[index].version = String(repeating: "d", count: 64)
        return DiscussionReceipt(
          requestId: action.requestId, thread: thread.id, action: action.action,
          status: "confirmed")
      }
    }

    func reviewTrace(_ pin: ReviewPin, _ ref: ReviewJobRef) async throws -> ReviewTrace {
      ReviewTrace(
        ref: ref, sha: pin.head,
        lines: [
          .init(
            number: 16, text: " FAIL  test/prices.test.ts > total > takes a discount off each line"),
          .init(number: 17, text: "AssertionError: expected 1.02 to be 1.01"),
          .init(number: 18, text: "  at test/prices.test.ts:24:18"),
        ])
    }

    func fixReview(_ input: ReviewFixInput) async throws -> String {
      throw APIError(status: 500, message: "The sample has no chat to open.")
    }

    func askReview(_ input: ReviewQuestionInput) async throws -> String {
      with {
        let turn = (detail.chat?.turns.count ?? 0) + 1
        detail.chat?.turns.append(
          .init(
            turn: turn, pin: input.pin, job: input.job, question: input.question, pending: true))
        detail.chat?.busy = true
      }
      return "sample"
    }
  }
#endif
