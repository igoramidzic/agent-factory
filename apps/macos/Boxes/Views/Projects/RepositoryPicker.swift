import SwiftUI

/// A searchable list of repositories to pick one from: type to search, arrows to move and
/// Return or a click to pick. Put it in a popover. Follows the web app's
/// `components/repo-picker.tsx`.
///
///     .floating(isPresented: $open, id: "repository", placement: .below(.leading)) {
///       RepositoryPicker(value: chosen) { chosen = $0; open = false }
///     }
struct RepositoryPicker: View {
  /// The one picked before, which gets the tick.
  var value: SelectedRepo?
  /// For a chat or a project, which can also use GitHub repositories that are new here. A
  /// ticket cannot.
  var chat = true
  let choose: (SelectedRepo) -> Void
  @Environment(AppModel.self) private var model
  @State private var search: RepositorySearch?

  var body: some View {
    VStack(spacing: 0) {
      if let search {
        RepositoryList(search: search, value: value, choose: choose)
      }
    }
    .frame(width: 448)
    .onAppear {
      let search = RepositorySearch(app: model, chat: chat)
      self.search = search
      search.start()
    }
    .onChange(of: model.catalog == nil) { search?.start() }
    .onDisappear { search?.stop() }
  }
}

private struct RepositoryList: View {
  @Bindable var search: RepositorySearch
  let value: SelectedRepo?
  let choose: (SelectedRepo) -> Void
  @Environment(\.palette) private var palette
  @State private var mark = PickerMark()

  private func chosen(_ choice: RepoChoice) -> Bool {
    value.map { RepoGroups.isSame($0, choice) } ?? false
  }

  private func available(_ choice: RepoChoice) -> Bool { choice.blocked == nil || chosen(choice) }

  var body: some View {
    let groups = search.groups()
    let rows = groups.flatMap(\.choices).filter(available)
    VStack(spacing: 0) {
      PickerSearch(prompt: "Search repositories", text: $search.typed)
      Hairline()
      if groups.isEmpty {
        Group {
          if search.loading {
            Spinner(size: 14).accessibilityLabel("Loading repositories")
          } else {
            Text(
              search.typed.trimmingCharacters(in: .whitespaces).isEmpty
                ? "No repositories yet." : "No repository matches.")
          }
        }
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 24)
      } else {
        PickerScroll(mark: mark, maxHeight: 288) {
          ForEach(groups) { group in
            PickerHeading(title: group.heading)
            ForEach(group.choices) { choice in row(choice) }
          }
        }
      }
      if search.connectsGitLab { ConnectGitLabHint().padding(12) }
      if let problem = search.problem {
        Text(problem)
          .font(.app(13))
          .foregroundStyle(palette.negative.color)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(12)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Choose repository")
    .onChange(of: search.typed) { _, typed in mark.searched(typed, rows.map(\.key)) }
    .onPickerKey { key in
      switch key {
      case .down: mark.step(1, over: rows.map(\.key))
      case .up: mark.step(-1, over: rows.map(\.key))
      case .return:
        if let choice = rows.first(where: { mark.isOn($0.key) }) { choose(choice.repo) }
      default: return false
      }
      return true
    }
  }

  private func row(_ choice: RepoChoice) -> some View {
    let note = choice.blocked ?? choice.description
    return PickerRow(
      icon: nil, title: choice.repo.label,
      detail: note.isEmpty || note == choice.repo.label ? nil : note,
      selected: chosen(choice), lit: mark.isOn(choice.key),
      onEnter: { mark.point(at: choice.key) }
    ) {
      choose(choice.repo)
    }
    .disabled(!available(choice))
    .help(choice.repo.slug)
    .id(choice.key)
  }
}

/// The part of a picker that scrolls, up to a height. It follows the keyboard, never the
/// pointer. Its rows have the IDs the mark knows them by.
struct PickerScroll<Rows: View>: View {
  let mark: PickerMark
  var maxHeight: CGFloat = 288
  @ViewBuilder let rows: () -> Rows
  @State private var height: CGFloat = 0

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 0, content: rows)
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
      }
      .scrollIndicators(.never)
      .frame(height: min(height, maxHeight))
      .onChange(of: mark) {
        if mark.byKeyboard, let id = mark.id { proxy.scrollTo(id) }
      }
    }
  }
}
