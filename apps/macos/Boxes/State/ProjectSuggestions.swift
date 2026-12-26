import AppKit
import Foundation
import Observation

/// What the open requests of a project's repositories need, and taking that on in a chat.
/// Follows the web app's `hooks/use-suggestions.ts`.
@MainActor
@Observable
final class SuggestionList {
  let project: String
  private(set) var data: ProjectSuggestions?
  /// The one whose chat is starting.
  private(set) var starting: String?

  @ObservationIgnored private let app: AppModel
  /// The same request ID for each try, so a suggestion never starts two chats.
  @ObservationIgnored private var requests: [String: String] = [:]
  /// Taken away here. An answer that was on its way would bring them back for a moment.
  @ObservationIgnored private var gone: Set<String> = []

  init(project: String, app: AppModel) {
    self.project = project
    self.app = app
  }

  /// Asks until it is cancelled: often while the service is looking, now and then otherwise.
  /// Asking is also what keeps the service looking.
  func follow() async {
    while !Task.isCancelled {
      await load()
      try? await Task.sleep(for: .seconds(data?.checking == true ? 4 : 20))
      // Nobody looks at a window that is out of sight.
      while !Task.isCancelled, !NSApp.occlusionState.contains(.visible) {
        try? await Task.sleep(for: .seconds(2))
      }
    }
  }

  func load() async {
    guard var next = try? await app.client.projectSuggestions(project) else { return }
    next.suggestions.removeAll { gone.contains($0.id) }
    if next != data { data = next }
  }

  private func remove(_ id: String) {
    gone.insert(id)
    data?.suggestions.removeAll { $0.id == id }
  }

  func start(_ suggestion: ProjectSuggestion, choice: ModelChoice?) {
    guard starting == nil else { return }
    let id = suggestion.id
    let request = requests[id] ?? UUID().uuidString.lowercased()
    requests[id] = request
    starting = id
    Task {
      do {
        let task = try await app.client.startSuggestion(
          project: project, id,
          StartSuggestionInput(requestId: request, model: choice?.model, effort: choice?.effort))
        app.upsert(task)
        app.open(task.id)
        // Its row says that the chat is starting until the chat is there.
        remove(id)
      } catch {
        app.toast(errorMessage(error), isError: true)
        await load()
      }
      starting = nil
    }
  }

  func dismiss(_ id: String) {
    remove(id)
    Task {
      do {
        try await app.client.dismissSuggestion(project: project, id)
      } catch {
        app.toast(errorMessage(error), isError: true)
        gone.remove(id)
        await load()
      }
    }
  }

  #if DEBUG
    /// Photographs show made-up suggestions in place of the server's.
    func debugShow(_ data: ProjectSuggestions, starting: String? = nil) {
      self.data = data
      self.starting = starting
    }
  #endif
}

#if DEBUG
  extension ProjectSuggestions {
    static let sample = ProjectSuggestions(
      suggestions: [
        ("Fix the failing type check", "The type check fails since the last push.", 41, "fix"),
        ("Answer the question about retries", "A reviewer asked why retries stop at three.", 38, "reply"),
        ("Rename the timeout option", "A comment asks for a clearer name.", 38, "fix"),
        ("Update the snapshot tests", "Two snapshots no longer match.", 35, "fix"),
        ("Drop the unused helper", "A reviewer noticed that nothing calls it.", 33, "fix"),
      ].enumerated().map { index, entry in
        ProjectSuggestion(
          id: "sample-\(index)", action: entry.3, title: entry.0, reason: entry.1, tla: "github",
          repo: "example/website",
          request: .init(
            provider: "github", number: entry.2, title: "Improve the client",
            url: "https://github.com/example/website/pull/\(entry.2)"),
          createdAt: "2026-12-26T12:00:00.000Z")
      }, checkedAt: "2026-12-26T12:00:00.000Z", checking: false)
  }
#endif
