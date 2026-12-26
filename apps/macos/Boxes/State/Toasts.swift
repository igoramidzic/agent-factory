import AppKit
import Observation

struct Toast: Identifiable {
  let id = UUID()
  var message: String
  var isError = false
  /// Something is still being done.
  var busy = false
  var actionTitle: String?
  /// The keys that do the same as the button.
  var shortcut: String?
  var action: (@MainActor () -> Void)?
}

/// Short notices in the corner, and what can still be taken back from one. Follows the web app's
/// `lib/undo-toast.tsx`: doing the same again counts up in the notice on screen, whose Undo then
/// takes back all of it, and ⌘Z presses it.
@MainActor
@Observable
final class Toasts {
  private struct Batch {
    var toast: UUID
    var did: String
    var one: String
    var many: String
    var undos: [@MainActor () async throws -> Void]

    var things: String { undos.count == 1 ? one : "\(undos.count) \(many)" }
  }

  private(set) var shown: [Toast] = []

  /// The notices that can still be undone, the latest last.
  @ObservationIgnored private var batches: [Batch] = []
  @ObservationIgnored private var timers: [UUID: Task<Void, Never>] = [:]
  /// Whether something was typed since the latest of them, which ⌘Z then takes back first.
  @ObservationIgnored private var typed = false

  init() {
    _ = NotificationCenter.default.addObserver(
      forName: NSText.didChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.typed = true }
    }
  }

  func add(_ toast: Toast) {
    shown.append(toast)
    while shown.count > 3 { dismiss(shown[0].id) }
    close(toast.id, after: toast.action == nil ? 3.5 : 6)
  }

  func dismiss(_ id: UUID) {
    timers.removeValue(forKey: id)?.cancel()
    batches.removeAll { $0.toast == id }
    shown.removeAll { $0.id == id }
  }

  func undoable(
    did: String, one: String, many: String, undo: @escaping @MainActor () async throws -> Void
  ) {
    typed = false
    if let index = batches.firstIndex(where: { $0.did == did && $0.one == one }) {
      // The latest thing done is the first to be undone.
      var batch = batches.remove(at: index)
      batch.undos.append(undo)
      batches.append(batch)
      change(batch.toast) { $0.message = "\(did) \(batch.things)" }
      close(batch.toast, after: 4)
      return
    }
    var toast = Toast(message: "\(did) \(one)", actionTitle: "Undo", shortcut: "⌘Z")
    let id = toast.id
    toast.action = { [weak self] in self?.undo(id) }
    batches.append(Batch(toast: id, did: did, one: one, many: many, undos: [undo]))
    add(toast)
  }

  /// ⌘Z. Returns whether there was anything to take back, other than what is being typed.
  func undoLatest(typing: Bool) -> Bool {
    guard let batch = batches.last, !(typing && typed) else { return false }
    undo(batch.toast)
    return true
  }

  /// Takes everything back, the latest first, and says so in the same notice. One that fails
  /// does not keep the others from it.
  private func undo(_ id: UUID) {
    guard let index = batches.firstIndex(where: { $0.toast == id }) else { return }
    let batch = batches.remove(at: index)
    timers.removeValue(forKey: id)?.cancel()
    change(id) {
      $0.actionTitle = nil
      $0.shortcut = nil
      $0.action = nil
    }
    // Undoing is usually quicker than this, and then it goes straight to the result.
    let patience = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 400_000_000)
      if Task.isCancelled { return }
      self?.change(id) {
        $0.message = "Restoring \(batch.things)…"
        $0.busy = true
      }
    }
    Task {
      var failure: Error?
      for undo in batch.undos.reversed() {
        do { try await undo() } catch { failure = failure ?? error }
      }
      patience.cancel()
      change(id) {
        $0.busy = false
        $0.isError = failure != nil
        $0.message = failure.map(errorMessage) ?? "Restored \(batch.things)"
      }
      close(id, after: 3.5)
    }
  }

  private func change(_ id: UUID, _ edit: (inout Toast) -> Void) {
    if let index = shown.firstIndex(where: { $0.id == id }) { edit(&shown[index]) }
  }

  private func close(_ id: UUID, after seconds: Double) {
    timers[id]?.cancel()
    timers[id] = Task { [weak self] in
      try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
      if !Task.isCancelled { self?.dismiss(id) }
    }
  }
}

extension AppModel {
  func toast(
    _ message: String, isError: Bool = false, actionTitle: String? = nil,
    action: (@MainActor () -> Void)? = nil
  ) {
    var toast = Toast(message: message, isError: isError, actionTitle: actionTitle)
    if let action {
      let id = toast.id
      toast.action = { [weak self] in
        self?.toasts.dismiss(id)
        action()
      }
    }
    toasts.add(toast)
  }
}
