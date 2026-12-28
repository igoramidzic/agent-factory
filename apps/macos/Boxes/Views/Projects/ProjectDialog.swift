import SwiftUI

/// A dialog whose fields scroll between its title and its buttons, both of which stay in view.
/// It says when fields are out of sight below. A click outside or Escape closes it unless
/// `locked`. Follows the web app's `ProjectDialog` in `components/projects.tsx`.
struct ProjectDialog<Content: View, Footer: View>: View {
  let title: String
  let description: String
  var width: CGFloat = 512
  var locked = false
  /// What went wrong, right over the buttons.
  var problem: String?
  let close: () -> Void
  @ViewBuilder let content: () -> Content
  @ViewBuilder let footer: () -> Footer
  @Environment(\.palette) private var palette
  @State private var height: CGFloat = 0
  @State private var position = ScrollPosition(edge: .top)
  @State private var extent = Extent()

  private struct Extent: Equatable {
    var offset: CGFloat = 0
    var shown: CGFloat = 0
    var whole: CGFloat = 0

    var more: Bool { shown > 0 && offset + shown < whole - 1 }
  }

  var body: some View {
    GeometryReader { geometry in
      let top = min(128, max(16, (geometry.size.height - 768) / 3))
      ZStack(alignment: .top) {
        Color.black.opacity(palette.isDark ? 0.45 : 0.2)
          .contentShape(Rectangle())
          .onTapGesture { if !locked { close() } }
        VStack(spacing: 0) {
          header
          Hairline()
          ScrollView {
            content()
              .padding(16)
              .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
          }
          .scrollPosition($position)
          .scrollBounceBehavior(.basedOnSize)
          .onScrollGeometryChange(for: Extent.self) { geometry in
            Extent(
              offset: geometry.contentOffset.y, shown: geometry.containerSize.height,
              whole: geometry.contentSize.height)
          } action: { _, new in
            extent = new
          }
          .frame(maxHeight: height)
          Hairline()
          VStack(alignment: .leading, spacing: 12) {
            if let problem {
              Text(problem)
                .font(.app(14))
                .foregroundStyle(palette.negative.color)
                .lineLimit(5)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .help(problem)
            }
            buttons
          }
          .padding(16)
        }
        .frame(width: min(width, geometry.size.width - 32))
        .floatingPanel(lifted: true)
        .frame(maxHeight: max(120, geometry.size.height - top - 16), alignment: .top)
        .padding(.top, top)
        .frame(maxWidth: .infinity)
      }
    }
    .ignoresSafeArea()
    .accessibilityElement(children: .contain)
    .accessibilityLabel(title)
    .accessibilityAddTraits(.isModal)
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(title).font(.app(16, .medium)).foregroundStyle(palette.foreground.color)
      Text(description)
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(16)
    .padding(.trailing, 24)
    .overlay(alignment: .topTrailing) {
      if !locked {
        Button(action: close) {
          Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
        }
        .buttonStyle(.icon(size: 28))
        .padding(8)
        .help("Close")
        .accessibilityLabel("Close")
      }
    }
  }

  private var buttons: some View {
    HStack(spacing: 8) {
      if extent.more {
        Button {
          withAnimation(.panel) { position.scrollTo(y: extent.offset + extent.shown * 0.75) }
        } label: {
          Label("More below", systemImage: "arrow.down")
            .foregroundStyle(palette.mutedForeground.color)
        }
        .buttonStyle(.app(.ghost))
        .padding(.leading, -10)
      }
      Spacer(minLength: 0)
      footer()
    }
  }
}

/// Picks a project's repositories on a copy of the selection, which replaces the project's only
/// on Save. Follows `ManageRepositories` in the web app's `components/project-repositories.tsx`
/// and `components/repository-checklist.tsx`.
struct ManageRepositories: View {
  let save: ([SelectedRepo]) -> Void
  let close: () -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var choices: [SelectedRepo]
  @State private var search: RepositorySearch?
  /// Nil shows every account's and team's.
  @State private var owner: String?
  @State private var onlySelected = false
  @State private var mark = PickerMark()

  init(
    initial: [SelectedRepo], save: @escaping ([SelectedRepo]) -> Void, close: @escaping () -> Void
  ) {
    _choices = State(initialValue: initial)
    self.save = save
    self.close = close
  }

  private static var limit: Int { ProjectValues.repositoryLimit }

  var body: some View {
    let rows = search?.groups(selected: choices).flatMap(\.choices) ?? []
    let shown = rows.filter {
      (owner == nil || $0.owner == owner) && (!onlySelected || $0.checkedIndex != nil)
    }
    DialogShell(
      title: "Manage repositories",
      description: "Choose up to \(Self.limit) repositories for this project.", width: 448,
      close: close
    ) {
      VStack(alignment: .leading, spacing: 12) {
        HStack(spacing: 8) {
          Text("Account")
          Spacer(minLength: 8)
          owners(rows)
        }
        HStack(spacing: 8) {
          Text("Select repositories").font(.app(14, .medium))
          Spacer(minLength: 8)
          quiet("repository-filter", "Show repositories", onlySelected ? "Selected" : "All") {
            [
              .item("All", checked: !onlySelected) { onlySelected = false },
              .item("Selected", checked: onlySelected) { onlySelected = true },
            ]
          }
        }
        if let search { field(search) }
        list(shown, search)
      }
      .font(.app(14))
      .foregroundStyle(palette.foreground.color)
    } footer: {
      Text(
        choices.isEmpty
          ? "None selected" : "\(choices.count) of \(Self.limit) selected"
      )
      .font(.app(13))
      .foregroundStyle(palette.mutedForeground.color)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.leading, -8)
      Button("Cancel", action: close).buttonStyle(.app(.secondary))
      Button("Save", action: finish).buttonStyle(.app(.primary))
    }
    .onAppear {
      let search = RepositorySearch(app: model)
      self.search = search
      search.start()
    }
    .onChange(of: model.catalog == nil) { search?.start() }
    .onDisappear { search?.stop() }
    .onPickerKey { key in
      if model.floating.isOpen { return false }
      let usable = shown.filter { !unavailable($0) }
      switch key {
      case .escape: close()
      case .confirm: finish()
      case .down: mark.step(1, over: usable.map(\.key))
      case .up: mark.step(-1, over: usable.map(\.key))
      case .space, .return:
        // Nothing is marked while a search is being typed, so a space goes into it.
        guard let choice = usable.first(where: { mark.isOn($0.key) }) else {
          return key == .return
        }
        toggle(choice)
      case .left: return false
      }
      return true
    }
  }

  private func finish() {
    save(choices)
    close()
  }

  private func unavailable(_ choice: RepoChoice) -> Bool {
    choice.checkedIndex == nil && (choice.blocked != nil || choices.count >= Self.limit)
  }

  private func toggle(_ choice: RepoChoice) {
    if unavailable(choice) { return }
    if let index = choice.checkedIndex, choices.indices.contains(index) {
      choices.remove(at: index)
    } else {
      choices.append(choice.repo)
    }
  }

  private func field(_ search: RepositorySearch) -> some View {
    @Bindable var search = search
    return HStack(spacing: 10) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: 13))
        .foregroundStyle(palette.mutedForeground.color)
      FocusField(text: $search.typed, placeholder: "Search", palette: palette)
        .accessibilityLabel("Search repositories")
    }
    .padding(.horizontal, 12)
    .frame(height: 36)
    .background(
      palette.isDark ? palette.input.color.opacity(0.3) : .clear, ignoresSafeAreaEdges: []
    )
    .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
    .onChange(of: search.typed) { mark.clear() }
  }

  @ViewBuilder
  private func list(_ shown: [RepoChoice], _ search: RepositorySearch?) -> some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          if search?.connectsGitLab == true { ConnectGitLabHint().padding(8) }
          if let problem = search?.problem {
            Text(problem)
              .font(.app(13))
              .foregroundStyle(palette.negative.color)
              .fixedSize(horizontal: false, vertical: true)
              .padding(8)
          }
          if shown.isEmpty {
            Text(emptyNote(search))
              .foregroundStyle(palette.mutedForeground.color)
              .frame(maxWidth: .infinity)
              .padding(16)
          }
          ForEach(shown) { choice in
            ChecklistRow(
              choice: choice, disabled: unavailable(choice), lit: mark.isOn(choice.key)
            ) {
              toggle(choice)
            }
            .id(choice.key)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .onChange(of: mark) {
        if mark.byKeyboard, let id = mark.id { proxy.scrollTo(id) }
      }
    }
    .frame(height: 256)
  }

  private func emptyNote(_ search: RepositorySearch?) -> String {
    guard let search, !search.loading else { return "Loading repositories…" }
    if !search.typed.trimmingCharacters(in: .whitespaces).isEmpty || owner != nil {
      return "No repository matches."
    }
    return onlySelected ? "No repositories selected." : "No repositories yet."
  }

  /// Picks the account or team whose repositories are listed.
  private func owners(_ rows: [RepoChoice]) -> some View {
    let names = Set(rows.map(\.owner)).union(owner.map { [$0] } ?? []).sorted()
    return quiet(
      "repository-owner", "Account or team", owner ?? "All accounts and teams", icon: "person.2"
    ) {
      [.item("All accounts and teams", checked: owner == nil) { owner = nil }]
        + names.map { name in .item(name, checked: owner == name) { owner = name } }
    }
  }

  /// A select without a box around it.
  private func quiet(
    _ id: String, _ label: String, _ title: String, icon: String? = nil,
    entries: @escaping () -> [MenuEntry]
  ) -> some View {
    MenuButton(id: id, placement: .below(.trailing), entries: entries) { open in
      HStack(spacing: 6) {
        if let icon { Image(symbol: icon).font(.system(size: 12)) }
        Text(title).lineLimit(1).truncationMode(.middle)
        Image(systemName: "chevron.down").font(.system(size: 9, weight: .medium)).opacity(0.7)
      }
      .foregroundStyle((open ? palette.foreground : palette.mutedForeground).color)
      .frame(height: 28)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .help(label)
    .accessibilityLabel(label)
    .accessibilityValue(title)
  }
}

private struct ChecklistRow: View {
  let choice: RepoChoice
  let disabled: Bool
  let lit: Bool
  let toggle: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let name = choice.fullName
    let cut = name.lastIndex(of: "/").map { name.index(after: $0) } ?? name.startIndex
    let note = choice.repo.slug.isEmpty ? "Unavailable" : choice.blocked
    Button(action: toggle) {
      HStack(spacing: 12) {
        CheckBox(checked: choice.checkedIndex != nil)
        (Text(name[..<cut]).foregroundStyle(palette.mutedForeground.color)
          + Text(name[cut...]).foregroundStyle(palette.foreground.color))
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 0)
        if let note {
          Text(note)
            .font(.app(12))
            .foregroundStyle(palette.mutedForeground.color)
            .lineLimit(1)
            .layoutPriority(1)
        }
      }
      .padding(.horizontal, 12)
      .frame(minHeight: 32)
      .background(
        !disabled && (hovering || lit) ? palette.muted.color : .clear, ignoresSafeAreaEdges: []
      )
      .opacity(disabled ? 0.5 : 1)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(disabled)
    .onHover { hovering = $0 }
    .help(name)
    .accessibilityLabel(name + (note.map { ", " + $0 } ?? ""))
    .accessibilityValue(choice.checkedIndex != nil ? "Checked" : "Not checked")
    .accessibilityAddTraits(.isToggle)
  }
}
