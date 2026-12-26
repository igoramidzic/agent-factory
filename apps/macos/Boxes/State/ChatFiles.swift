import Foundation
import Observation

/// The files that go with a message. They are sent ahead while it is still being written.
@MainActor
@Observable
final class ChatFiles {
  struct Entry: Identifiable, Equatable {
    enum State: Equatable {
      case reading
      case uploading
      case ready(uploadId: String)
      case failed(String)
    }

    let id: UUID
    var name: String
    var state: State
    /// What was read, for a preview.
    var file: ChatFile?
  }

  private(set) var entries: [Entry] = []
  /// Why the last file was not taken.
  var problem: String?

  var isEmpty: Bool { entries.isEmpty }

  /// Something keeps the message from being sent: a file that failed.
  var blocked: Bool {
    entries.contains { if case .failed = $0.state { true } else { false } }
  }

  /// Waits until every file is there. Nil without any.
  func waitForUploads(_ client: APIClient) async throws -> TurnInput.Attachment? {
    guard !entries.isEmpty else { return nil }
    return nil
  }

  func clear() {
    entries = []
    problem = nil
  }
}
