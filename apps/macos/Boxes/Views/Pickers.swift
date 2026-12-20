import SwiftUI

/// The label of a control in the strip above the new-chat box.
private struct ContextLabel: View {
  let icon: String
  let title: String

  var body: some View {
    HStack(spacing: 6) {
      Image(systemName: icon).font(.system(size: 12))
      Text(title).lineLimit(1).truncationMode(.middle)
      Image(systemName: "chevron.down").font(.system(size: 8, weight: .semibold)).opacity(0.7)
    }
  }
}

private struct PickerSearch: View {
  let prompt: String
  @Binding var text: String
  var onSubmit: (() -> Void)?
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: 12))
        .foregroundStyle(palette.mutedForeground.color)
      // Takes the keyboard from the message box as soon as the popover is up.
      FocusField(text: $text, placeholder: prompt, palette: palette, onSubmit: onSubmit)
    }
    .padding(.horizontal, 12)
    .frame(height: 40)
  }
}

private struct PickerHeading: View {
  let title: String
  @Environment(\.palette) private var palette

  var body: some View {
    Text(title)
      .font(.app(12, .medium))
      .foregroundStyle(palette.mutedForeground.color)
      .padding(.horizontal, 12)
      .padding(.top, 8)
      .padding(.bottom, 4)
  }
}

private struct PickerRow: View {
  let icon: String?
  let title: String
  var detail: String?
  /// `nil` draws no tick box: the row is a plain choice.
  var checked: Bool?
  var selected = false
  let action: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        if let checked {
          ZStack {
            Rectangle()
              .fill(checked ? palette.primary.color : .clear)
              .overlay { Rectangle().strokeBorder((checked ? palette.primary : palette.input).color, lineWidth: 1) }
            if checked {
              Image(systemName: "checkmark")
                .font(.system(size: 8, weight: .bold))
                .foregroundStyle(palette.primaryForeground.color)
            }
          }
          .frame(width: 14, height: 14)
        }
        if let icon {
          Image(systemName: icon)
            .font(.system(size: 12))
            .frame(width: 16)
            .foregroundStyle(palette.mutedForeground.color)
        }
        VStack(alignment: .leading, spacing: 1) {
          Text(title)
            .font(.app(14))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.middle)
          if let detail {
            Text(detail)
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color)
              .lineLimit(1)
              .truncationMode(.tail)
          }
        }
        Spacer(minLength: 8)
        if selected {
          Image(systemName: "checkmark")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(palette.foreground.color)
        }
      }
      .padding(.horizontal, 12)
      .frame(minHeight: detail == nil ? 32 : 44)
      .background(hovering ? palette.accent.color : .clear, ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
  }
}

/// A button on the strip over the message box. The strip is the muted colour a plain button
/// turns under the pointer, so these go a step further to show.
private struct StripButtonStyle: ButtonStyle {
  var open = false

  func makeBody(configuration: Configuration) -> some View {
    Face(configuration: configuration, open: open)
  }

  private struct Face: View {
    let configuration: Configuration
    let open: Bool
    @Environment(\.palette) private var palette
    @State private var hovering = false

    var body: some View {
      let lit = hovering || open
      configuration.label
        .font(.app(13, .medium))
        .lineLimit(1)
        .foregroundStyle(palette.foreground.color.opacity(lit ? 1 : 0.85))
        .padding(.horizontal, 8)
        .frame(height: 26)
        .background(
          lit ? palette.muted.mix(palette.foreground, configuration.isPressed ? 0.14 : 0.09).color : .clear,
          ignoresSafeAreaEdges: [])
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
  }
}

/// Chooses a saved environment for a new chat: a prepared set of repositories.
struct EnvironmentPicker: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    @Bindable var model = model
    Button {
      model.repositoryPickerOpen = false
      if !model.floating.closedByThisPress("environments") { model.environmentPickerOpen.toggle() }
    } label: {
      ContextLabel(icon: "shippingbox", title: chosen?.name ?? "Environment")
    }
    .buttonStyle(StripButtonStyle(open: model.environmentPickerOpen))
    .help("Start from a saved environment")
    .floating(
      isPresented: $model.environmentPickerOpen, id: "environments", placement: .below(.leading)
    ) {
      EnvironmentPanel()
    }
  }

  private var chosen: WorkspaceEnvironment? {
    guard let id = model.draft.environment?.id else { return nil }
    return model.environments.first { $0.id == id }
  }
}

private struct EnvironmentPanel: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var search = ""

  private var matches: [WorkspaceEnvironment] {
    let needle = search.trimmingCharacters(in: .whitespaces).lowercased()
    guard !needle.isEmpty else { return model.environments }
    return model.environments.filter { environment in
      environment.name.lowercased().contains(needle)
        || environment.repositories.contains { $0.repo.lowercased().contains(needle) }
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      PickerSearch(prompt: "Search environments or repositories", text: $search)
      Hairline()
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          let environments = matches
          if environments.isEmpty {
            Text(model.environments.isEmpty ? "No saved environments yet." : "Nothing matches.")
              .font(.app(13))
              .foregroundStyle(palette.mutedForeground.color)
              .padding(12)
          } else {
            PickerHeading(title: "Saved environments")
          }
          ForEach(environments) { environment in
            PickerRow(
              icon: "shippingbox",
              title: environment.name,
              detail: environment.profileLabel + " · "
                + environment.repositories.map { "\($0.tla)/\($0.repo)" }.joined(separator: ", "),
              selected: model.draft.environment?.id == environment.id
            ) {
              if model.draft.environment?.id == environment.id {
                model.draft.environment = nil
                model.draft.repos = []
              } else {
                model.select(environment: environment)
              }
              model.environmentPickerOpen = false
            }
          }
        }
        .padding(.vertical, 4)
      }
      .frame(maxHeight: 280)
      Hairline()
      Text("Environments are created and managed in the web app.")
        .font(.app(12))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(12)
    }
    .frame(width: 380)
  }
}

/// Chooses the repositories a new chat works in. Opened with ⇧⌘O.
struct RepositoryPicker: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    @Bindable var model = model
    Button {
      model.environmentPickerOpen = false
      if !model.floating.closedByThisPress("repositories") { model.repositoryPickerOpen.toggle() }
    } label: {
      ContextLabel(icon: "folder", title: label)
    }
    .buttonStyle(StripButtonStyle(open: model.repositoryPickerOpen))
    .help("Choose repositories (⇧⌘O)")
    .floating(
      isPresented: $model.repositoryPickerOpen, id: "repositories", placement: .below(.leading)
    ) {
      RepositoryPanel()
    }
  }

  private var label: String {
    let repos = model.draft.repos
    guard let first = repos.first else { return "Add repositories" }
    return repos.count == 1 ? first.shortName : "\(first.shortName) +\(repos.count - 1)"
  }
}

private struct RepositoryPanel: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var search = ""

  private var matches: [SelectedRepo] {
    let needle = search.trimmingCharacters(in: .whitespaces).lowercased()
    let all = model.repositories
    guard !needle.isEmpty else { return all }
    return all.filter { $0.slug.lowercased().contains(needle) || $0.repo.lowercased().contains(needle) }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      PickerSearch(prompt: "Search repositories", text: $search) {
        model.repositoryPickerOpen = false
      }
      Hairline()
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          let repos = matches
          if repos.isEmpty {
            Text(model.catalog == nil ? "Loading…" : "No repositories match.")
              .font(.app(13))
              .foregroundStyle(palette.mutedForeground.color)
              .padding(12)
          } else {
            PickerHeading(title: "You can work on")
          }
          ForEach(repos) { repo in
            let position = model.draft.repos.firstIndex(of: repo)
            PickerRow(
              icon: nil,
              title: repo.shortName,
              detail: position == 0 && model.draft.repos.count > 1 ? "Working repository" : nil,
              checked: position != nil
            ) {
              model.toggle(repo: repo)
            }
            .help(repo.slug)
          }
        }
        .padding(.vertical, 4)
      }
      .frame(maxHeight: 300)
      Hairline()
      HStack(spacing: 12) {
        Text(
          model.draft.repos.isEmpty
            ? "Without a repository the chat just answers."
            : "The first is the working repository. Up to \(NewChatDraft.maxContextRepos) more for context."
        )
        .font(.app(12))
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
        Button("Done") { model.repositoryPickerOpen = false }
          .buttonStyle(.app(.primary, height: 28, padding: 12, fontSize: 13))
      }
      .padding(12)
    }
    .frame(width: 340)
  }
}
