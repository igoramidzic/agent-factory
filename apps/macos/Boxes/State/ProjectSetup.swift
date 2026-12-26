import Foundation
import Observation

/// The settings beside a project's setup chat, while they are being gone through. They live on
/// the chat, so edits and a save under way outlast the panel being closed. Follows the web
/// app's `components/project-setup.tsx`.
@MainActor
@Observable
final class ProjectSetup {
  /// What was changed by hand.
  var edits = ProjectEdit()
  /// When the save under way began.
  private(set) var savingSince: Date?
  private(set) var error: String?
  /// The panel was opened or closed by hand, so it no longer opens by itself.
  @ObservationIgnored var chosen = false

  var saving: Bool { savingSince != nil }

  /// What the panel starts from: the project the chat belongs to, or what the chat inspected.
  /// Nil until both can be told: without the project, saving would make another one.
  func values(for chat: ChatModel, app: AppModel) -> ProjectValues? {
    guard let task = chat.task, app.catalog != nil, !loading(task, app) else { return nil }
    let project = app.project(task.projectId)
    let inspected = task.chat?.repositories ?? []
    let suggestion = SetupSuggestion(answer(of: chat))
    var values = app.values(of: project)
    if values.name.isEmpty {
      values.name = String(
        RepoNames.short(inspected.first?.repo ?? "").prefix(ProjectValues.nameLimit))
    }
    if project == nil {
      values.choices = inspected.map { SelectedRepo(slug: $0.slug ?? "", ref: $0.ref) }
    }
    if let suggestion {
      values.profile = suggestion.profile
      values.instructions = SetupSuggestion.adding(
        suggestion.instructions, to: values.instructions)
    }
    return values.with(edits)
  }

  private func loading(_ task: TaskDto, _ app: AppModel) -> Bool {
    task.projectId != nil && app.projects == nil && app.projectsError == nil
  }

  /// The agent's latest answer, which ends with what it suggests.
  func answer(of chat: ChatModel) -> String {
    #if DEBUG
      if let sample { return sample }
    #endif
    return chat.answer?.payload["summary"]?.string ?? ""
  }

  /// Whether the values hold a repository that this chat did not read.
  func strays(_ values: ProjectValues, from task: TaskDto) -> Bool {
    let read = Set((task.chat?.repositories ?? []).map(\.ref))
    return values.choices.contains { $0.ref.map { !read.contains($0) } ?? true }
  }

  /// Saves the project and goes on to a new chat in it.
  func save(_ values: ProjectValues, as project: Project?, app: AppModel) {
    guard !saving else { return }
    savingSince = Date()
    error = nil
    Task {
      do {
        let saved = try await app.save(values, as: project)
        edits = ProjectEdit()
        app.toast(saved.name + " saved for new chats")
        app.newChat(in: saved)
      } catch {
        self.error = errorMessage(error)
        app.toast(errorMessage(error), isError: true)
      }
      savingSince = nil
    }
  }

  #if DEBUG
    /// Photographs show a made-up answer in a chat that is no setup.
    var sample: String?
    func debugSaving() { savingSince = Date() }
  #endif
}
