import SwiftUI

/// Chooses the project a new chat belongs to, or none.
struct ProjectPicker: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    @Bindable var model = model
    Button {
      if !model.floating.closedByThisPress("projects") { model.projectPickerOpen.toggle() }
    } label: {
      HStack(spacing: 6) {
        Image(systemName: "folder").font(.system(size: 12))
        Text(model.draftProject?.name ?? "No project").lineLimit(1)
        Image(systemName: "chevron.down").font(.system(size: 8, weight: .semibold)).opacity(0.7)
      }
    }
    .buttonStyle(.app(.ghost, height: 28, padding: 8, fontSize: 13))
    .help("Choose project (⇧⌘O)")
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

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      PickerSearch(prompt: "Search projects", text: $search)
      Hairline()
      VStack(alignment: .leading, spacing: 0) {
        PickerRow(icon: nil, title: "No project", selected: model.draft.project == nil) {
          model.choose(nil)
          model.projectPickerOpen = false
        }
        ForEach(model.projects ?? []) { project in
          PickerRow(
            icon: "folder", title: project.name, selected: model.draft.project == project.id
          ) {
            model.choose(project)
            model.projectPickerOpen = false
          }
        }
      }
      .padding(.vertical, 4)
    }
    .frame(width: 340)
  }
}
