import SwiftUI

/// Chooses the repository a command is for. Follows the web app's `repository-search.tsx` and
/// `repo-picker.tsx`.
struct JiraRepositoryPicker: View {
  private static let id = "jira:repository"

  /// The one the command names now, as "team/name" or a GitLab project's path.
  let selected: String?
  /// Given how the command is to name it.
  let choose: (String) -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var open = false

  private var title: String? {
    let known = (model.catalog?.tlas ?? []).lazy
      .flatMap { tla in tla.repos.map { RepoRef(tla: tla.key, repo: $0.name) } }
      .first { $0.tla + "/" + $0.repo == selected }
    return known?.label ?? selected
  }

  var body: some View {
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
      JiraRepositoryPanel(selected: selected) {
        open = false
        choose($0)
      }
    }
  }
}

private struct JiraRepositoryPanel: View {
  let selected: String?
  let choose: (String) -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var search = ""
  /// The projects GitLab found, and the search it was asked.
  @State private var gitlab: GitLabStatus?
  @State private var answered: String?
  @State private var problem: String?
  @State private var searching = false
  @State private var lit: String?

  var body: some View {
    let groups = groups
    let choices = groups.flatMap(\.choices)
    // The first row is lit until the arrows or the pointer move on.
    let lit = choices.contains { $0.id == self.lit } ? self.lit : choices.first(where: canPick)?.id
    VStack(alignment: .leading, spacing: 0) {
      PickerSearch(prompt: "Search repositories", text: $search)
      Hairline()
      ScrollViewReader { proxy in
        FittedScroll(limit: 300) {
          VStack(alignment: .leading, spacing: 0) {
            if groups.isEmpty { empty }
            ForEach(groups) { group in
              PickerHeading(title: group.heading)
              ForEach(group.choices) { choice in
                row(choice, lit: choice.id == lit).id(choice.id)
              }
            }
            if let problem = problem ?? model.catalogError {
              Text(problem)
                .font(.app(12))
                .foregroundStyle(palette.negative.color)
                .fixedSize(horizontal: false, vertical: true)
                .padding(12)
            }
          }
          .padding(.vertical, 4)
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .onChange(of: lit) { _, id in if let id { proxy.scrollTo(id) } }
      }
    }
    .frame(width: 420)
    .task(id: search) { await find() }
    .watchKeys(inFloating: true) { event in
      guard event.modifierFlags.intersection([.command, .control, .option]).isEmpty else {
        return false
      }
      switch event.keyCode {
      case 125, 126:
        let rows = choices.filter(canPick)
        guard !rows.isEmpty else { return true }
        let index = rows.firstIndex { $0.id == lit } ?? 0
        self.lit = rows[(index + (event.keyCode == 125 ? 1 : -1) + rows.count) % rows.count].id
        return true
      case 36, 76:
        if let choice = choices.first(where: { $0.id == lit }), canPick(choice) { pick(choice) }
        return true
      default: return false
      }
    }
  }

  private var groups: [JiraRepositoryGroup] {
    JiraRepositoryGroup.groups(
      chats: model.list.all, catalog: model.catalog, gitlab: answered == wanted ? gitlab : nil,
      search: search)
  }

  private var wanted: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }

  private var empty: some View {
    Group {
      if searching || (model.catalog == nil && model.catalogError == nil) {
        Spinner(size: 14).accessibilityLabel("Loading repositories")
      } else {
        Text(wanted.isEmpty ? "No repositories yet." : "No repository matches.")
      }
    }
    .font(.app(13))
    .foregroundStyle(palette.mutedForeground.color)
    .padding(.vertical, 24)
    .frame(maxWidth: .infinity)
  }

  private func isChosen(_ choice: JiraRepositoryGroup.Choice) -> Bool {
    guard let selected = selected?.lowercased() else { return false }
    return choice.id == selected
      || choice.ref.map { ($0.tla + "/" + $0.repo).lowercased() } == selected
  }

  private func canPick(_ choice: JiraRepositoryGroup.Choice) -> Bool {
    choice.blocked == nil || isChosen(choice)
  }

  private func row(_ choice: JiraRepositoryGroup.Choice, lit: Bool) -> some View {
    let detail = choice.blocked ?? choice.description
    return Button {
      pick(choice)
    } label: {
      HStack(spacing: 8) {
        VStack(alignment: .leading, spacing: 1) {
          Text(choice.label)
            .font(.app(14))
            .foregroundStyle(palette.foreground.color)
            .lineLimit(1)
            .truncationMode(.middle)
          if !detail.isEmpty {
            Text(detail)
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color)
              .lineLimit(1)
          }
        }
        Spacer(minLength: 8)
        if isChosen(choice) {
          Image(systemName: "checkmark")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(palette.foreground.color)
        }
      }
      .padding(.horizontal, 12)
      .frame(minHeight: detail.isEmpty ? 32 : 44)
      .background(lit ? palette.accent.color : .clear, ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!canPick(choice))
    .opacity(canPick(choice) ? 1 : 0.5)
    .onHover { if $0 { self.lit = choice.id } }
    .help(choice.slug)
    .accessibilityAddTraits(isChosen(choice) ? .isSelected : [])
  }

  private func pick(_ choice: JiraRepositoryGroup.Choice) {
    choose(choice.ref.map { $0.tla + "/" + $0.repo } ?? "gitlab:" + choice.slug)
  }

  /// Asks GitLab a little after the last key, so that it is not asked for every letter.
  private func find() async {
    guard model.me?.gitlabAvailable != false else { return }
    searching = true
    let search = wanted
    if answered != nil { try? await Task.sleep(for: .milliseconds(300)) }
    guard !Task.isCancelled else { return }
    do {
      let status = try await model.client.gitlabStatus(search: search.isEmpty ? nil : search)
      guard !Task.isCancelled else { return }
      gitlab = status
      problem = status.problem
    } catch {
      if isCancellation(error) || Task.isCancelled { return }
      // Not every factory has GitLab: its page is then missing.
      problem = (error as? APIError)?.status == 404 ? nil : errorMessage(error)
    }
    answered = search
    searching = false
  }
}
