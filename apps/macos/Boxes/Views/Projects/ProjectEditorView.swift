import SwiftUI

/// The dialog over the window for one project: making it, editing it, picking repositories for
/// it or deleting it. Follows the web app's `components/projects.tsx` and, for deleting,
/// `pages/projects.tsx`.
struct ProjectEditorView: View {
  let editor: ProjectEditor
  @Environment(AppModel.self) private var model

  var body: some View {
    if let picking = editor.picking {
      ManageRepositories(initial: picking.initial, save: picking.save) {
        model.projectEditor = nil
      }
    } else if editor.deletes, let project = editor.project {
      DeleteProject(project: project)
    } else if model.catalog != nil {
      ProjectForm(editor: editor, values: model.values(of: editor.project))
    } else {
      // The repositories cannot be told from removed ones until the catalog is there.
      DialogShell(title: "Edit project", width: 512, close: { model.projectEditor = nil }) {
        if let error = model.catalogError {
          Problems(error) { Task { await model.loadCatalog() } }
        } else {
          LoadingNote("Loading the project…")
        }
      } footer: {
        Button("Cancel") { model.projectEditor = nil }.buttonStyle(.app(.outline))
      }
      .onPickerKey { key in
        guard key == .escape else { return false }
        model.projectEditor = nil
        return true
      }
    }
  }
}

/// Makes a project, or edits one.
private struct ProjectForm: View {
  let editor: ProjectEditor
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var values: ProjectValues
  /// Suggesting a setup saves first. Should the chat then fail to start, what follows is an
  /// edit.
  @State private var saved: Project?
  @State private var work = Work.none
  @State private var error: String?
  @State private var managing = false
  /// The same one for each try with the same repositories, so that trying again never starts a
  /// second chat.
  @State private var request: (id: String, repositories: [RepoRef])?

  private enum Work { case none, saving, suggesting }

  init(editor: ProjectEditor, values: ProjectValues) {
    self.editor = editor
    _values = State(initialValue: values)
    _saved = State(initialValue: editor.project)
  }

  private var editing: Bool { editor.project != nil }
  private var busy: Bool { work != .none }
  private var ready: Bool { values.canSave && !busy }

  var body: some View {
    ZStack {
      ProjectDialog(
        title: editing ? "Edit project" : "New project",
        description: editing
          ? "Changes to the repositories and project type apply to new chats only."
          : "Keep chats about the same work together. Only a name is required.",
        locked: busy, problem: error, close: close
      ) {
        ProjectFields(
          values: values, id: "project", disabled: busy, autofocus: true, onSubmit: submit,
          onChange: change, manage: { managing = true }
        ) {
          if !values.choices.isEmpty { setup }
        }
      } footer: {
        Button("Cancel", action: close).buttonStyle(.app(.outline)).disabled(busy)
        Button(action: submit) {
          HStack(spacing: 6) {
            if work == .saving { Spinner(size: 12) }
            Text(editing ? "Save changes" : "Create project")
          }
        }
        .buttonStyle(.app(.primary))
        .disabled(!ready)
      }
      if managing {
        ManageRepositories(initial: values.choices) { change(values.replacing($0)) } close: {
          managing = false
        }
      }
    }
    .onPickerKey { key in
      // A menu or the dialog on top has the keyboard first.
      if managing || model.floating.isOpen { return false }
      switch key {
      case .escape: close()
      case .confirm: submit()
      default: return false
      }
      return true
    }
  }

  private var setup: some View {
    HStack(spacing: 12) {
      Text("Save it, then have a chat read the repositories and suggest a type and instructions.")
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      Button(action: suggest) {
        HStack(spacing: 6) {
          if work == .suggesting { Spinner(size: 12) }
          Text("Suggest a setup")
        }
      }
      .buttonStyle(.app(.outline, height: 28, fontSize: 13))
      .disabled(!ready)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }

  private func close() { if !busy { model.projectEditor = nil } }

  /// A new project is named after the first repository picked, unless it has a name.
  private func change(_ edit: ProjectEdit) {
    let before = values.choices
    values = values.with(edit)
    guard !editing, values.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      let picked = values.choices.first(where: { repo in !before.contains { $0.isSame(as: repo) } })
    else { return }
    values.name = String(
      RepoNames.short(picked.ref?.repo ?? picked.slug).prefix(ProjectValues.nameLimit))
  }

  private func submit() {
    guard ready else { return }
    work = .saving
    error = nil
    Task {
      do {
        let project = try await model.save(values, as: saved)
        work = .none
        model.projectEditor = nil
        if editor.chooses { model.newChat(in: project) }
      } catch {
        work = .none
        self.error = errorMessage(error)
      }
    }
  }

  private func suggest() {
    guard ready else { return }
    work = .suggesting
    error = nil
    Task {
      do {
        let project = try await model.save(values, as: saved)
        saved = project
        if request?.repositories != project.repositories {
          request = (UUID().uuidString.lowercased(), project.repositories)
        }
        let task = try await model.startSetup(of: project, request: request?.id ?? "")
        work = .none
        model.projectEditor = nil
        model.open(task.id)
      } catch {
        work = .none
        self.error = errorMessage(error)
      }
    }
  }
}

/// Asks before a project is gone. Its chats stay.
private struct DeleteProject: View {
  let project: Project
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var deleting = false
  @State private var error: String?

  var body: some View {
    DialogShell(title: "Delete project?", width: 448, locked: deleting, close: close) {
      VStack(alignment: .leading, spacing: 12) {
        Text(
          "This deletes \(Text(project.name).font(.app(14, .semibold))) and its instructions. Its chats stay, under Other chats."
        )
        .font(.app(14))
        .foregroundStyle(palette.mutedForeground.color)
        if let error {
          Text(error).font(.app(14)).foregroundStyle(palette.negative.color).textSelection(.enabled)
        }
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    } footer: {
      Button("Cancel", action: close).buttonStyle(.app(.outline)).disabled(deleting)
      Button(action: remove) {
        HStack(spacing: 6) {
          if deleting { Spinner(size: 12) }
          Text("Delete project")
        }
      }
      .buttonStyle(.app(.destructive))
      .disabled(deleting)
    }
    .onPickerKey { key in
      guard key == .escape else { return false }
      close()
      return true
    }
  }

  private func close() { if !deleting { model.projectEditor = nil } }

  private func remove() {
    deleting = true
    error = nil
    Task {
      do {
        try await model.delete(project)
        deleting = false
        model.projectEditor = nil
      } catch {
        deleting = false
        self.error = errorMessage(error)
      }
    }
  }
}
