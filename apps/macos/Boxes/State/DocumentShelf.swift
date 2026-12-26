import Foundation
import Observation

/// The documents of a chat that were read. What a save left never changes, so each is read once.
@MainActor
@Observable
final class DocumentShelf {
  struct Key: Hashable {
    var id: String
    var version: Int
    /// The save it was read at. Only the latest version, which may still be filled in, has one.
    var saved: Int
  }

  private(set) var pages: [Key: DocumentContent] = [:]
  private(set) var errors: [Key: String] = [:]
  @ObservationIgnored private var order: [Key] = []
  private static let kept = 40

  func read(_ key: Key, in chat: ChatModel) async {
    guard pages[key] == nil, let client = chat.client else { return }
    errors[key] = nil
    do {
      pages[key] = try await client.document(chat.id, key.id, version: key.version)
      order.append(key)
      if order.count > Self.kept { pages[order.removeFirst()] = nil }
    } catch {
      if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
      errors[key] = errorMessage(error)
    }
  }
}
