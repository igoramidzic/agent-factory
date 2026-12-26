import AppKit

extension MemoryLimits {
  /// The longest thing to ask about them, and how much of the exchange goes with it.
  static let question = 2000
  static let turns = 6
}

// What a person can do with their memories, after the web app's `hooks/use-memories.ts`. Each
// change answers with the list it leaves.
extension Library {
  func remember(_ text: String, insteadOf memory: Memory? = nil) async throws {
    let changes = MemoryChanges(
      remember: [.init(text: text, replaces: memory.map { [$0.id] } ?? [])])
    try await changeMemories { try await $0.changeMemories(changes) }
  }

  func forget(_ memory: Memory) async throws {
    try await changeMemories { try await $0.changeMemories(MemoryChanges(forget: [memory.id])) }
  }

  func setMemory(_ enabled: Bool) async throws {
    try await changeMemories { try await $0.setMemoryEnabled(enabled) }
  }

  func clearMemories() async throws {
    try await changeMemories { try await $0.clearMemories() }
  }

  /// Tells the agent in plain words what to change. Returns what it says to that.
  func ask(_ message: String, turns: [MemoryTurn]) async throws -> String {
    var reply = ""
    try await changeMemories {
      let answer = try await $0.askMemory(message, turns: Array(turns.suffix(MemoryLimits.turns)))
      reply = answer.reply
      return Memories(enabled: answer.enabled, memories: answer.memories)
    }
    return reply
  }

  private func changeMemories(_ change: (APIClient) async throws -> Memories) async throws {
    let session = session
    do {
      let left = try await change(client)
      if session == self.session { take(left) }
    } catch {
      await loadMemories()
      throw error
    }
  }
}

/// Things of one kind that were deleted shortly after each other, and how to take them back.
@MainActor
final class Deleted {
  let noun: (one: String, many: String)
  /// Whose they were. Nobody else gets them back.
  let session: Int
  var undos: [@MainActor () async throws -> Void] = []
  /// The notice that offers it.
  var toast: UUID?
  var takenBack = false

  init(noun: (one: String, many: String), session: Int) {
    self.noun = noun
    self.session = session
  }

  var things: String { undos.count == 1 ? noun.one : "\(undos.count) \(noun.many)" }
}

extension AppModel {
  /// Says something was deleted, with an Undo button that ⌘Z presses too. Deleting more of the
  /// same while that is on screen adds to it, and Undo then takes all of it back. After the web
  /// app's `lib/undo-toast.tsx`.
  func deleted(
    _ noun: (one: String, many: String), undo: @escaping @MainActor () async throws -> Void
  ) {
    let shown = library.deleted.flatMap { last in
      last.noun.one == noun.one && toasts.contains { $0.id == last.toast } ? last : nil
    }
    let batch = shown ?? Deleted(noun: noun, session: library.session)
    library.deleted = batch
    batch.undos.append(undo)
    if let old = batch.toast { dismiss(old) }
    toast("Deleted \(batch.things)", actionTitle: "Undo") { [weak self] in self?.takeBack(batch) }
    batch.toast = toasts.last?.id

    // The window's own undo, which typing uses too, so that ⌘Z takes back the latest of both.
    guard let manager = NSApp.mainWindow?.undoManager else { return }
    manager.registerUndo(withTarget: batch) { [weak self] batch in
      MainActor.assumeIsolated { self?.takeBack(batch) }
    }
    let last = batch.toast
    Task { [weak self] in
      // As long as the notice stays.
      while self?.toasts.contains(where: { $0.id == last }) == true {
        try? await Task.sleep(for: .milliseconds(250))
      }
      if batch.toast == last { manager.removeAllActions(withTarget: batch) }
    }
  }

  private func takeBack(_ batch: Deleted) {
    guard !batch.takenBack, batch.session == library.session else { return }
    batch.takenBack = true
    if library.deleted === batch { library.deleted = nil }
    if let toast = batch.toast { dismiss(toast) }
    Task {
      // The latest first. One that fails does not keep the others from it.
      var failure: Error?
      for undo in batch.undos.reversed() {
        do { try await undo() } catch { failure = failure ?? error }
      }
      if let failure {
        toast(errorMessage(failure), isError: true)
      } else {
        toast("Restored \(batch.things)")
      }
    }
  }
}
