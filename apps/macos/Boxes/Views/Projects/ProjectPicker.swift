import SwiftUI

/// Chooses the project a new chat belongs to, or none. Follows `ProjectPicker` in the web app's
/// `components/projects.tsx`.
struct ProjectPicker: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  /// What the button says. Nil while the project's name is being looked up.
  private var label: String? {
    if model.draft.project != nil {
      return model.draftProject?.name ?? (model.checkingDraft ? nil : "Choose a project")
    }
    let repositories = model.draftRepositories
    return repositories.isEmpty
      ? "No project" : repositories.map(\.label).joined(separator: ", ")
  }

  var body: some View {
    @Bindable var model = model
    Button {
      if !model.floating.closedByThisPress("projects") { model.projectPickerOpen.toggle() }
    } label: {
      HStack(spacing: 6) {
        Image(systemName: "folder").font(.system(size: 12))
        if let label {
          Text(label).lineLimit(1).truncationMode(.tail)
        } else {
          Rectangle().fill(palette.tint(0.1)).frame(width: 80, height: 10)
        }
        Image(systemName: "chevron.down")
          .font(.system(size: 8, weight: .semibold))
          .foregroundStyle(palette.mutedForeground.color)
      }
    }
    .buttonStyle(.app(.ghost, height: 28, padding: 8, fontSize: 13))
    .disabled(model.creating)
    .help((label.map { $0 + "\n" } ?? "") + "Choose project (⇧⌘O)")
    .accessibilityLabel(
      model.draft.project == nil ? label ?? "" : "Project, " + (label ?? "loading"))
    .onKeyPress(.downArrow) {
      model.projectPickerOpen = true
      return .handled
    }
    .floating(
      isPresented: $model.projectPickerOpen, id: "projects", placement: .below(.leading)
    ) {
      ProjectPickerPanel()
    }
  }
}

private struct ProjectPickerPanel: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var search = ""
  @State private var mark = PickerMark()

  private static let none = "none"
  private static let create = "action:create"
  private static let manage = "action:manage"

  private var needle: String {
    search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  }
  private var isDefault: Bool { model.draft.project == nil && model.draftRepositories.isEmpty }
  private var showsDefault: Bool { needle.isEmpty || "no project".contains(needle) }
  private var failed: Bool { model.projects == nil && model.projectsError != nil }
  private var results: [Project] { failed ? [] : model.projects(matching: search) }

  private var choices: [String] {
    (showsDefault ? [Self.none] : []) + results.filter(model.canStart).map(\.id)
  }

  private var rows: [String] {
    choices + [Self.create, Self.manage]
  }

  var body: some View {
    list
      .frame(width: 320)
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Choose a project")
  }

  private var list: some View {
    VStack(alignment: .leading, spacing: 0) {
      PickerSearch(prompt: "Search projects", text: $search)
      Hairline()
      // The projects scroll. The actions stay in view below them.
      PickerScroll(mark: mark) {
        VStack(alignment: .leading, spacing: 0) {
          if showsDefault {
            row(Self.none, nil, "No project", checked: isDefault)
          }
          ForEach(results) { project in
            row(
              project.id, "folder", project.name, checked: model.draft.project == project.id
            )
            .disabled(!model.canStart(project))
            .help(project.name)
          }
          if failed {
            HStack(spacing: 8) {
              Text("Could not load projects.")
              Spacer(minLength: 0)
              Button("Retry") { Task { await model.loadProjects() } }
                .buttonStyle(.app(.outline, height: 26, padding: 8, fontSize: 13))
            }
            .font(.app(13))
            .foregroundStyle(palette.foreground.color)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
          } else if results.isEmpty && !(showsDefault && !needle.isEmpty) {
            Text(
              model.projects == nil
                ? "Loading projects…" : needle.isEmpty ? "No projects yet." : "No matching projects."
            )
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 24)
          }
        }
        .padding(.vertical, 4)
      }
      Hairline()
      VStack(alignment: .leading, spacing: 0) {
        row(Self.create, "plus", "New project")
        row(Self.manage, "gearshape", "Manage projects")
      }
      .padding(.vertical, 4)
    }
    .onChange(of: search) { _, search in mark.searched(search, choices) }
    .onPickerKey { key in
      switch key {
      case .down: mark.step(1, over: rows)
      case .up: mark.step(-1, over: rows)
      case .return: if let id = mark.id, rows.contains(id) { pick(id) }
      default: return false
      }
      return true
    }
  }

  private func row(
    _ id: String, _ icon: String?, _ title: String, checked: Bool = false
  ) -> some View {
    PickerRow(
      icon: icon, title: title, selected: checked, lit: mark.isOn(id),
      onEnter: { mark.point(at: id) }
    ) {
      pick(id)
    }
    .id(id)
  }

  private func pick(_ id: String) {
    switch id {
    case Self.none:
      if !isDefault { model.choose(nil) }
    case Self.create:
      model.projectEditor = ProjectEditor(project: nil, chooses: true)
    case Self.manage:
      model.route = .projects
    default:
      if model.draft.project != id, let project = model.project(id) { model.choose(project) }
    }
    model.projectPickerOpen = false
  }
}
