import AppKit
import Foundation
import Network

/// The routes the Reviews pages use, so that debug builds can answer them with sample data.
protocol ReviewAPI: Sendable {
  func reviews(authored: Bool, page: Int) async throws -> ReviewList
  func openReview(url: String) async throws -> ReviewKey
  func reviewDetail(_ key: ReviewKey, thread: String?) async throws -> ReviewDetail
  func reviewDiff(_ pin: ReviewPin) async throws -> ReviewDiff
  func reviewDiscussions(_ pin: ReviewPin, page: Int) async throws -> DiscussionPage
  func discussionAction(_ action: DiscussionActionInput) async throws -> DiscussionReceipt
  func reviewTrace(_ pin: ReviewPin, _ ref: ReviewJobRef) async throws -> ReviewTrace
  func fixReview(_ input: ReviewFixInput) async throws -> String
  func askReview(_ input: ReviewQuestionInput) async throws -> String
}

extension APIClient: ReviewAPI {}

/// Something read from GitLab that is kept fresh while it is looked at. It lives only as long as
/// its page: nothing is cached, and coming back to the window checks access again. Follows the
/// web app's `use-live-review.ts`.
@MainActor
@Observable
final class LiveReview<Value> {
  private(set) var data: Value?
  private(set) var error = ""
  private(set) var loading = true

  /// Reads it, given what is shown now and whether more of it was asked for.
  @ObservationIgnored var load: (Value?, Bool) async throws -> Value
  /// Something in it is still on its way, so it is read again soon.
  @ObservationIgnored private let busy: (Value) -> Bool
  /// The reader may no longer see it.
  @ObservationIgnored var onDenied: () -> Void = {}
  /// Counts the reads, so that a late answer to an earlier one is dropped.
  @ObservationIgnored private var generation = 0
  @ObservationIgnored private var timer: Task<Void, Never>?
  /// GitLab asked for no more requests until then.
  @ObservationIgnored private var retryAt = Date.distantPast
  @ObservationIgnored private var backoff: Double = 0
  @ObservationIgnored private var observers: [NSObjectProtocol] = []
  @ObservationIgnored private var network: NWPathMonitor?
  @ObservationIgnored private var offline = false

  init(
    busy: @escaping (Value) -> Bool = { _ in false },
    load: @escaping (Value?, Bool) async throws -> Value = { _, _ in throw CancellationError() }
  ) {
    self.busy = busy
    self.load = load
  }

  /// Nobody looks at a window that is out of sight.
  private var hidden: Bool {
    !Storage.scripted && NSApp.occlusionState.contains(.visible) == false
  }

  func start() {
    guard observers.isEmpty else { return }
    let names = [
      NSApplication.didBecomeActiveNotification,
      NSApplication.didChangeOcclusionStateNotification,
    ]
    for name in names {
      observers.append(
        NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) {
          [weak self] _ in MainActor.assumeIsolated { self?.refresh() }
        })
    }
    let network = NWPathMonitor()
    network.pathUpdateHandler = { [weak self] path in
      let online = path.status == .satisfied
      MainActor.assumeIsolated {
        guard let self else { return }
        if self.offline && online { self.refresh() }
        self.offline = !online
      }
    }
    network.start(queue: .main)
    self.network = network
    refresh()
  }

  func stop() {
    generation += 1
    timer?.cancel()
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers = []
    network?.cancel()
    network = nil
  }

  /// Takes what is shown off the screen.
  func clear() {
    generation += 1
    timer?.cancel()
    data = nil
  }

  func refresh(more: Bool = false) {
    guard !hidden else { return }
    timer?.cancel()
    let wait = retryAt.timeIntervalSinceNow
    if wait > 0 { return again(in: wait) }
    generation += 1
    let turn = generation
    loading = true
    error = ""
    Task {
      do {
        let value = try await load(data, more)
        guard generation == turn else { return }
        data = value
        backoff = 0
        loading = false
        again(in: busy(value) ? 3 : 90)
      } catch {
        guard generation == turn else { return }
        clear()
        loading = false
        self.error = errorMessage(error)
        let status = (error as? APIError)?.status ?? 0
        if status == 403 || status == 404 { return onDenied() }
        backoff = min(600, max(status == 429 ? 90 : 10, backoff * 2))
        if status == 429 { retryAt = Date(timeIntervalSinceNow: backoff) }
        again(in: backoff)
      }
    }
  }

  private func again(in seconds: Double) {
    timer = Task { [weak self] in
      try? await Task.sleep(for: .seconds(seconds))
      if !Task.isCancelled { self?.refresh() }
    }
  }
}
