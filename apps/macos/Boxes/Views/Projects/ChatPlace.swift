import SwiftUI

/// Where a chat works, for under its message box: its project or repository. That is settled
/// once the chat has started, so its menu edits the project instead of choosing another. It
/// takes no room when there is nothing to say. Follows the web app's
/// `components/chat-place.tsx`.
///
///     ChatPlace(chat: chat)
struct ChatPlace: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    if let task = chat.task {
      let project = model.projectName(of: task)
      if let name = project ?? task.target {
        // Without the catalog, its repositories cannot be told from removed ones.
        if project != nil, let editable = model.project(task.projectId), model.catalog != nil {
          MenuButton(id: "place:" + chat.id, placement: .above(.leading)) {
            [
              .item("Edit project", icon: "gearshape") {
                model.projectEditor = ProjectEditor(project: editable)
              }
            ]
          } label: { _ in
            HStack(spacing: 6) {
              label(name)
              Image(systemName: "chevron.down")
                .font(.system(size: 8, weight: .semibold))
                .foregroundStyle(palette.mutedForeground.color)
            }
          }
          .buttonStyle(.app(.ghost, height: 28, padding: 8, fontSize: 13))
          .help(name)
          .accessibilityLabel("Project, " + name)
        } else {
          // As wide as the button's own text, so nothing moves when it becomes one.
          HStack(spacing: 6) { label(name) }
            .font(.app(13, .medium))
            .foregroundStyle(palette.foreground.color.opacity(0.85))
            .padding(.horizontal, 8)
            .frame(height: 28)
            .help(task.target ?? name)
        }
      }
    }
  }

  @ViewBuilder
  private func label(_ name: String) -> some View {
    Image(systemName: "folder").font(.system(size: 12)).accessibilityHidden(true)
    Text(name).lineLimit(1).truncationMode(.middle)
  }
}
