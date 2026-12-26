import Foundation

/// Something the reader has to know, in a sentence of the app's own.
struct Problem: LocalizedError {
  var message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

/// The dialog over the window for one project. It makes a project or edits one, unless it asks
/// to delete it or only picks repositories.
struct ProjectEditor: Identifiable, Equatable {
  /// Picking repositories for a form that is not a dialog itself.
  struct Picking {
    var initial: [SelectedRepo]
    var save: @MainActor ([SelectedRepo]) -> Void
  }

  let id = UUID()
  /// Nil makes a new one.
  var project: Project?
  /// A project made on the way to a new chat is what that chat gets.
  var chooses = false
  /// Asks whether to delete `project`.
  var deletes = false
  var picking: Picking?

  static func == (a: ProjectEditor, b: ProjectEditor) -> Bool { a.id == b.id }
}

/// A project while it is being filled in.
struct ProjectValues: Equatable {
  static let instructionsLimit = 16_000
  static let repositoryLimit = 5
  static let nameLimit = 80

  var name = ""
  var instructions = ""
  var choices: [SelectedRepo] = []
  /// Which of the choices new chats work in.
  var target = 0
  var profile = "auto"

  /// Only a name is required. What repositories there are must be usable, one of them first.
  var canSave: Bool {
    !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && (choices.isEmpty || choices.indices.contains(target))
      && choices.allSatisfy { !$0.slug.isEmpty }
  }

  /// The one to work in first.
  var ordered: [SelectedRepo] {
    guard choices.indices.contains(target) else { return choices }
    var rest = choices
    let first = rest.remove(at: target)
    return [first] + rest
  }
}

// Projects and the repositories they hold.
extension AppModel {
  func project(_ id: String?) -> Project? { id.flatMap { id in projects?.first { $0.id == id } } }

  /// The project a chat belongs to. Its name is known before the list arrives when the chat was
  /// launched with the project's settings.
  func projectName(of task: TaskDto) -> String? {
    guard let id = task.projectId else { return nil }
    if let project = project(id) { return project.name }
    return projects == nil && task.environment?.id == id ? task.environment?.name : nil
  }

  /// A project's repositories as they can be picked. One that is unavailable stays visible for
  /// removal, with an empty slug, and is never swapped for another of the same name.
  func choices(of project: Project) -> [SelectedRepo] {
    project.repositories.map { ref in
      let known = catalog?.repository(ref)
      return SelectedRepo(
        slug: known?.slug ?? "", provider: known?.scmProvider == "github" ? "github" : nil,
        ref: ref)
    }
  }

  func values(of project: Project?) -> ProjectValues {
    guard let project else { return ProjectValues() }
    return ProjectValues(
      name: project.name, instructions: project.instructions ?? "", choices: choices(of: project),
      profile: project.profile)
  }

  /// Whether these are the project's own repositories, in any order.
  static func owns(_ project: Project, _ choices: [SelectedRepo]) -> Bool {
    choices.count == project.repositories.count
      && project.repositories.allSatisfy { ref in choices.contains { $0.ref == ref } }
  }

  /// Gives the new chat a project, or none.
  func choose(_ project: Project?, _ repositories: [SelectedRepo]? = nil) {
    draft.project = project?.id
    draft.repos = repositories ?? project.map(choices(of:)) ?? []
    createError = nil
  }

  /// Discovery is no stable reference. Registers only what was picked, then checks the saved
  /// names against a fresh catalog.
  func resolve(_ selected: [SelectedRepo]) async throws -> [RepoRef] {
    var added: [Int: RepoRef] = [:]
    for (index, entry) in selected.enumerated() where entry.ref == nil {
      if entry.provider == "github" {
        added[index] = try await client.addGitHubRepository(entry.slug)
      } else {
        try await client.setGitLabRepository(entry.slug, added: true)
      }
    }
    let current = try await client.catalog()
    take(current)
    return try selected.enumerated().map { index, entry in
      guard let ref = added[index] ?? current.ref(of: entry) else {
        throw Problem(entry.slug + " is unavailable. Choose a repository again.")
      }
      return ref
    }
  }

  /// Creates a project, or replaces `project`.
  func save(_ values: ProjectValues, as project: Project?) async throws -> Project {
    do {
      let refs = try await resolve(values.ordered)
      let instructions = values.instructions.trimmingCharacters(in: .whitespacesAndNewlines)
      let saved = try await client.saveProject(
        ProjectInput(
          id: project?.id, version: project?.version,
          name: values.name.trimmingCharacters(in: .whitespacesAndNewlines),
          profile: values.profile, instructions: instructions.isEmpty ? nil : instructions,
          repositories: refs))
      take(
        ((projects ?? []).filter { $0.id != saved.id } + [saved]).sorted {
          $0.name.localizedStandardCompare($1.name) == .orderedAscending
        })
      // It may be a while until the next read, so the new chat follows the project now.
      if draft.project == saved.id { choose(saved) }
      Task { await loadProjects() }
      return saved
    } catch {
      // The project may have changed or gone.
      Task { await loadProjects() }
      throw error
    }
  }

  /// Starts the chat that reads a project's repositories and suggests its setup. `request` is
  /// the same for each try, so that trying again never starts a second one.
  func startSetup(of project: Project, request: String) async throws -> TaskDto {
    guard let first = project.repositories.first else {
      throw Problem("Choose a repository first.")
    }
    let others = Array(project.repositories.dropFirst())
    let task = try await client.createConversation(
      ConversationInput(
        requestId: request, prompt: "Set up this project", repo: first.repo, tla: first.tla,
        contextRepos: others.isEmpty ? nil : others, projectId: project.id,
        setupEnvironment: true))
    upsert(task)
    return task
  }

  /// Projects by name or by what they hold, as the web app's `searchProjects` finds them.
  func projects(matching search: String) -> [Project] {
    let needle = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !needle.isEmpty else { return projects ?? [] }
    return (projects ?? []).filter { project in
      project.name.lowercased().contains(needle)
        || project.repositories.contains { "\($0.tla)/\($0.repo)".lowercased().contains(needle) }
    }
  }

  /// Whether a chat can start in it: every repository it names is still there.
  func canStart(_ project: Project) -> Bool { choices(of: project).allSatisfy { !$0.slug.isEmpty } }

  /// Its chats stay, without a project.
  func delete(_ project: Project) async throws {
    defer { Task { await loadProjects() } }
    try await client.deleteProject(project.id, version: project.version)
    take((projects ?? []).filter { $0.id != project.id })
    if draft.project == project.id { choose(nil) }
  }
}

extension CatalogResponse {
  /// Refuses a stale selection if the same catalog name now points to a different project.
  func ref(of selection: SelectedRepo) -> RepoRef? {
    let slug = selection.slug.lowercased()
    for tla in tlas {
      if let ref = selection.ref, tla.key != ref.tla { continue }
      if let match = tla.repos.first(where: { entry in
        (selection.ref != nil || entry.scmProvider != "github")
          && (selection.ref == nil || entry.name == selection.ref?.repo)
          && entry.slug.lowercased() == slug
      }) {
        return RepoRef(tla: tla.key, repo: match.name)
      }
      // GitLab expands short names when another selected project has the same last part. Follow
      // only a unique exact path in the same workspace.
      if selection.ref != nil, selection.provider != "github" {
        let renamed = tla.repos.filter { $0.scmProvider != "github" && $0.slug == selection.slug }
        if renamed.count == 1 { return RepoRef(tla: tla.key, repo: renamed[0].name) }
      }
    }
    return nil
  }
}
