import SwiftUI

/// What a project holds, to fill in. Whatever comes and goes with its repositories is last, so
/// choosing them moves nothing else. `extra` comes right after them. Follows the web app's
/// `components/project-fields.tsx` and `components/project-repositories.tsx`.
struct ProjectFields<Extra: View>: View {
  let values: ProjectValues
  /// Tells the menus of two open forms apart.
  let id: String
  var disabled = false
  var autofocus = false
  var onSubmit: () -> Void = {}
  let onChange: (ProjectEdit) -> Void
  /// Opens the dialog that picks the repositories.
  let manage: () -> Void
  @ViewBuilder let extra: () -> Extra
  @Environment(\.palette) private var palette
  @State private var width: CGFloat = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Field(label: "Name") {
        TextBox(
          placeholder: "Website redesign",
          text: Binding { values.name } set: { onChange(ProjectEdit(name: $0)) },
          limit: ProjectValues.nameLimit, autofocus: autofocus, onSubmit: onSubmit
        )
        .accessibilityLabel("Name")
      }
      Field(
        label: "Instructions",
        hint: "Every chat follows these from its next message. Keep credentials out."
      ) {
        PlainTextBox(
          label: "Instructions",
          placeholder: "How to build and test, conventions to follow, what to avoid",
          text: Binding { values.instructions } set: { onChange(ProjectEdit(instructions: $0)) },
          limit: ProjectValues.instructionsLimit, lines: 3...9)
      }
      ProjectRepositories(values: values, onChange: onChange, manage: manage)
      extra()
      if !values.choices.isEmpty {
        // Beside each other while both have room.
        let layout =
          width >= 384
          ? AnyLayout(HStackLayout(alignment: .top, spacing: 12))
          : AnyLayout(VStackLayout(alignment: .leading, spacing: 16))
        layout {
          if values.choices.count > 1 || !values.choices.indices.contains(values.target) {
            defaultRepository.frame(maxWidth: .infinity)
          }
          projectType.frame(maxWidth: .infinity)
        }
      }
    }
    .disabled(disabled)
    .frame(maxWidth: .infinity, alignment: .leading)
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
  }

  /// Which of the repositories new chats work in. Nothing to pick while there is only one.
  private var defaultRepository: some View {
    let chosen = values.choices.indices.contains(values.target) ? values.choices[values.target] : nil
    return Field(label: "Default repository", hint: "Where new chats make changes") {
      SelectMenu(id: id + ":default", title: chosen?.label ?? "Choose one") {
        values.choices.enumerated().map { index, repo in
          .item(repo.label, checked: index == values.target, disabled: repo.slug.isEmpty) {
            onChange(ProjectEdit(target: index))
          }
        }
      }
      .accessibilityLabel("Default repository")
      .accessibilityValue(chosen?.label ?? "Choose one")
    }
  }

  private var projectType: some View {
    Field(label: "Project type", hint: "The tools new chats start with") {
      SelectMenu(id: id + ":type", title: Profile.label(values.profile)) {
        Profile.all.map { profile in
          .item(Profile.label(profile), checked: profile == values.profile) {
            onChange(ProjectEdit(profile: profile))
          }
        }
      }
      .accessibilityLabel("Project type")
      .accessibilityValue(Profile.label(values.profile))
    }
  }
}

private struct ProjectRepositories: View {
  let values: ProjectValues
  let onChange: (ProjectEdit) -> Void
  let manage: () -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let choices = values.choices
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        Text("Repositories").font(.app(13, .medium)).foregroundStyle(palette.foreground.color)
        Spacer(minLength: 8)
        Button("Manage", action: manage)
          .buttonStyle(.app(.secondary, height: 26, padding: 9, fontSize: 13))
      }
      if choices.isEmpty {
        Text("None. A chat can still find one when it needs it.")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .frame(maxWidth: .infinity)
          .padding(12)
          .overlay {
            Rectangle()
              .strokeBorder(palette.border.color, style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
          }
      } else {
        VStack(spacing: 0) {
          ForEach(Array(choices.enumerated()), id: \.offset) { index, repo in
            if index > 0 { Hairline() }
            row(repo) {
              var next = choices
              next.remove(at: index)
              onChange(values.replacing(next))
            }
          }
        }
        .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
      }
      if choices.contains(where: { $0.slug.isEmpty }) {
        Text("Remove unavailable entries")
          .font(.app(12))
          .foregroundStyle(palette.negative.color)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Repositories")
  }

  private func row(_ repo: SelectedRepo, remove: @escaping () -> Void) -> some View {
    let provider = repo.ref.flatMap { model.catalog?.repository($0)?.scmProvider } ?? repo.provider
    return HStack(spacing: 12) {
      HostLogo(provider: RepoNames.host(provider, url: repo.slug), size: 15)
        .foregroundStyle(palette.mutedForeground.color)
      VStack(alignment: .leading, spacing: 1) {
        Text(repo.label)
          .font(.app(14))
          .foregroundStyle(palette.foreground.color)
          .lineLimit(1)
          .truncationMode(.middle)
          .help(repo.label)
        if repo.slug.isEmpty {
          Text("Unavailable. Remove it to save.")
            .font(.app(12))
            .foregroundStyle(palette.negative.color)
        }
      }
      Spacer(minLength: 0)
      Button(action: remove) {
        Image(systemName: "trash").font(.system(size: 12))
          .foregroundStyle(palette.mutedForeground.color)
      }
      .buttonStyle(.icon(size: 28))
      .help("Remove " + repo.label)
      .accessibilityLabel("Remove " + repo.label)
    }
    .padding(.vertical, 4)
    .padding(.leading, 12)
    .padding(.trailing, 6)
  }
}
