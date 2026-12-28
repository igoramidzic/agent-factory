import SwiftUI

/// Chooses the repository a command is for.
struct JiraRepositoryPicker: View {
  private static let id = "jira:repository"

  /// The one the command names now, as "team/name" or a GitLab project's path.
  let selected: String?
  /// Given how the command is to name it.
  let choose: (String) -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var open = false

  private var value: SelectedRepo? {
    selected.map { name in
      SelectedRepo(
        slug: name,
        ref: (model.catalog?.tlas ?? []).lazy
          .flatMap { tla in tla.repos.map { RepoRef(tla: tla.key, repo: $0.name) } }
          .first { $0.tla + "/" + $0.repo == name })
    }
  }

  var body: some View {
    let title = value?.label
    Button {
      if !model.floating.closedByThisPress(Self.id) { open.toggle() }
    } label: {
      HStack(spacing: 6) {
        Image(systemName: "arrow.triangle.branch")
          .font(.system(size: 12))
          .foregroundStyle(palette.mutedForeground.color)
        Text(title ?? "Choose repository").lineLimit(1).truncationMode(.middle)
      }
    }
    .buttonStyle(.app(.outline, height: 30, fontSize: 13))
    .accessibilityLabel(title.map { "Repository: " + $0 } ?? "Choose repository")
    .floating(isPresented: $open, id: Self.id, placement: .below(.leading)) {
      RepositoryPicker(value: value, chat: false) { repo in
        open = false
        choose(repo.ref.map { $0.tla + "/" + $0.repo } ?? "gitlab:" + repo.slug)
      }
    }
  }
}
