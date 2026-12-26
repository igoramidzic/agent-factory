import Foundation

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

extension AppModel {
  /// Says something was deleted, and offers to put it back. Nobody else gets it back: after
  /// signing in as another person, an old notice does nothing.
  func deleted(
    _ noun: (one: String, many: String), undo: @escaping @MainActor () async throws -> Void
  ) {
    let session = library.session
    toasts.undoable(did: "Deleted", one: noun.one, many: noun.many) { [weak self] in
      if self?.library.session == session { try await undo() }
    }
  }
}
