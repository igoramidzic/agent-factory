import SwiftUI

/// The Jira demo: its board or backlog, the filters and the page's own list of views. Follows
/// the web app's `pages/jira.tsx`.
struct JiraPage: View {
  @Environment(AppModel.self) private var model
  @State private var jira: JiraModel?

  var body: some View {
    Group {
      if let jira { JiraScreen(jira: jira) } else { Color.clear }
    }
    .task {
      let jira = self.jira ?? JiraModel(api: api, user: user, app: model)
      self.jira = jira
      await jira.follow()
    }
    .onReceive(
      NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)
    ) { _ in reload() }
    .onChange(of: model.refreshes) { reload() }
    .onDisappear { model.jiraDialog = nil }
  }

  private var api: JiraAPI {
    #if DEBUG
      if let sample = JiraSample.asked { return sample }
    #endif
    return model.client
  }

  private var user: String {
    #if DEBUG
      if JiraSample.asked != nil { return JiraSample.user }
    #endif
    return model.user?.id ?? ""
  }

  private func reload() {
    if let jira { Task { await jira.load() } }
  }
}

private struct JiraScreen: View {
  @Bindable var jira: JiraModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var folded: Bool?

  /// Too narrow for the list of views beside the board: it lies over it.
  private var narrow: Bool { model.pageWidth < 850 }
  private var collapsed: Bool { folded ?? narrow }

  var body: some View {
    VStack(spacing: 0) {
      if let board = jira.board {
        PaneHeader(divider: true) { header }
        HStack(spacing: 0) {
          if !collapsed && !narrow {
            aside.frame(width: 216)
            Hairline(vertical: true)
          }
          main(board)
        }
        .overlay(alignment: .leading) {
          if !collapsed && narrow { aside.frame(width: 220).floatingPanel() }
        }
        .clipped()
      } else {
        PaneHeader { Spacer() }
        waiting
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    // A link to an issue opens it once the board is there.
    .onChange(of: [jira.board == nil ? nil : model.jiraIssue], initial: true) { _, asked in
      guard let id = asked[0] else { return }
      model.jiraIssue = nil
      if jira.board?.issues.contains(where: { $0.id == id }) == true { jira.open(id) }
    }
  }

  @ViewBuilder
  private var waiting: some View {
    VStack(spacing: 10) {
      if let error = jira.error {
        Text(error)
          .font(.app(14))
          .foregroundStyle(palette.foreground.color)
          .multilineTextAlignment(.center)
          .textSelection(.enabled)
        HStack(spacing: 8) {
          Button("Try again") { Task { await jira.load() } }.buttonStyle(.app(.outline))
          Button("Boxes") { model.newChat() }.buttonStyle(.app(.ghost))
        }
      } else {
        Spinner(size: 18)
          .foregroundStyle(palette.mutedForeground.color)
          .accessibilityLabel("Loading project")
      }
    }
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  // MARK: Header

  private var header: some View {
    HStack(spacing: 10) {
      Button {
        folded = !collapsed
      } label: {
        Image(systemName: "line.3.horizontal").font(.system(size: 14))
      }
      .buttonStyle(.icon(size: 28))
      .help("Toggle sidebar")
      .accessibilityLabel("Toggle sidebar")
      .accessibilityValue(collapsed ? "Collapsed" : "Expanded")
      HStack(spacing: 6) {
        JiraLogo(size: 20, brand: true)
        Text("Jira").font(.app(16, .semibold)).foregroundStyle(palette.foreground.color)
        if !narrow {
          Text("Demo").font(.app(13)).foregroundStyle(palette.mutedForeground.color)
        }
      }
      .fixedSize()
      Spacer(minLength: 0)
      HStack(spacing: 8) {
        TextBox(placeholder: "Search issues", text: $jira.search, height: 30)
          .overlay(alignment: .trailing) {
            if jira.search.isEmpty {
              Image(systemName: "magnifyingglass")
                .font(.system(size: 12))
                .foregroundStyle(palette.mutedForeground.color)
                .padding(.trailing, 10)
                .allowsHitTesting(false)
            } else {
              Button {
                jira.search = ""
              } label: {
                Image(systemName: "xmark").font(.system(size: 10, weight: .medium))
              }
              .buttonStyle(.icon(size: 24))
              .padding(.trailing, 3)
              .help("Clear search")
              .accessibilityLabel("Clear search")
            }
          }
        Button {
          jira.create(in: jira.backlog ? "New" : "Ready")
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "plus").font(.system(size: 12, weight: .medium))
            Text("Create")
          }
        }
        .buttonStyle(.app(.primary, height: 30))
      }
      .frame(maxWidth: 620)
      Spacer(minLength: 0)
      if !narrow { JiraAvatar(person: jira.person(jira.user), you: true, size: 26) }
    }
  }

  // MARK: Views and filters

  private var aside: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 10) {
          Image(systemName: "square.3.layers.3d")
            .font(.system(size: 15))
            .foregroundStyle(palette.primaryForeground.color)
            .frame(width: 34, height: 34)
            .background(palette.primary.color, ignoresSafeAreaEdges: [])
            .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 1) {
            Text("Codi Platform")
              .font(.app(14, .semibold))
              .foregroundStyle(palette.foreground.color)
            Text("Software project").font(.app(12)).foregroundStyle(palette.mutedForeground.color)
          }
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 12)
        heading("Planning")
        AsideRow(title: "Backlog", current: jira.backlog) {
          Image(systemName: "list.bullet").font(.system(size: 13))
        } action: {
          show(backlog: true)
        }
        AsideRow(title: "Kanban board", current: !jira.backlog) {
          Image(systemName: "rectangle.split.3x1").font(.system(size: 13))
        } action: {
          show(backlog: false)
        }
        Hairline().padding(.horizontal, 8).padding(.top, 14)
        heading("Filters")
        AsideRow(title: "My issues", current: jira.assignee == jira.user) {
          JiraAvatar(person: jira.person(jira.user), you: true, size: 18)
        } action: {
          filter(jira.user)
        }
        AsideRow(title: "Unassigned", current: jira.assignee == JiraModel.nobody) {
          Image(systemName: "person").font(.system(size: 13))
        } action: {
          filter(JiraModel.nobody)
        }
      }
      .padding(.horizontal, 10)
      .padding(.top, 18)
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      AsideRow(title: "Boxes", current: false) {
        Image(systemName: "arrow.left").font(.system(size: 13))
      } action: {
        model.newChat()
      }
      .padding(10)
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }

  private func heading(_ title: String) -> some View {
    Text(title)
      .font(.app(12, .medium))
      .foregroundStyle(palette.mutedForeground.color)
      .padding(.horizontal, 8)
      .padding(.top, 14)
      .padding(.bottom, 6)
      .accessibilityAddTraits(.isHeader)
  }

  private func show(backlog: Bool) {
    jira.backlog = backlog
    if narrow { folded = true }
  }

  private func filter(_ person: String) {
    jira.assignee = jira.assignee == person ? "" : person
    if narrow { folded = true }
  }

  // MARK: Issues

  private func main(_ board: JiraBoard) -> some View {
    let visible = jira.visible
    return VStack(alignment: .leading, spacing: 0) {
      if jira.backlog {
        top(visible) { EmptyView() }
        JiraBacklog(jira: jira, issues: visible)
      } else {
        JiraColumns(jira: jira, issues: visible, narrow: narrow) { arrows in
          top(visible) { arrows }
        }
      }
    }
    .padding(.top, 18)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func top(_ visible: [JiraIssue], @ViewBuilder arrows: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Projects  /  Codi Platform")
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .accessibilityLabel("Projects, Codi Platform")
      HStack(spacing: 8) {
        Text(jira.backlog ? "Backlog" : "Kanban board")
          .font(.app(20, .semibold))
          .tracking(-0.3)
          .foregroundStyle(palette.foreground.color)
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: 0)
        arrows()
      }
      .frame(height: 32)
      .padding(.top, 2)
      .padding(.bottom, 12)
      filters(visible)
      if jira.error != nil {
        Button("Refresh failed. Retry") { Task { await jira.load() } }
          .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
          .padding(.top, 8)
      }
    }
    .padding(.horizontal, 24)
    .padding(.bottom, 14)
  }

  private func filters(_ visible: [JiraIssue]) -> some View {
    HStack(alignment: .top, spacing: 8) {
      ReviewFlow(spacing: 8, lineSpacing: 8) {
        if !narrow {
          HStack(spacing: 4) {
            ForEach(jira.people.prefix(5)) { person in face(person) }
          }
          .padding(.trailing, 4)
        }
        select(
          "Assignee", all: "All assignees", label: "Assignee filter", value: $jira.assignee,
          options: jira.assignees(none: JiraModel.nobody))
        select(
          "Type", all: "All types", label: "Issue type filter", value: $jira.kind,
          options: JiraOption.kinds)
        select(
          "Priority", all: "All priorities", label: "Priority filter", value: $jira.priority,
          options: JiraOption.priorities)
        if jira.filtered {
          Button {
            jira.clearFilters()
          } label: {
            HStack(spacing: 5) {
              Image(systemName: "xmark").font(.system(size: 10, weight: .medium))
              Text("Clear")
            }
          }
          .buttonStyle(.app(.ghost, height: 30))
        }
      }
      Spacer(minLength: 0)
      if !narrow {
        // The board leaves new issues to the backlog.
        let count = visible.filter { jira.backlog || $0.status != "New" }.count
        Text("\(count) issues")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize()
          .frame(height: 30)
      }
    }
  }

  private func face(_ person: JiraBoard.Person) -> some View {
    let on = jira.assignee == person.id
    return Button {
      jira.assignee = on ? "" : person.id
    } label: {
      JiraAvatar(person: person, you: person.id == jira.user, size: 26)
        .padding(2)
        .overlay {
          if on { Rectangle().strokeBorder(palette.foreground.color, lineWidth: 1.5) }
        }
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Filter by " + jira.name(person))
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private func select(
    _ title: String, all: String, label: String, value: Binding<String>, options: [JiraOption]
  ) -> some View {
    JiraSelect(
      id: "jira:filter:" + title, label: label, value: value.wrappedValue,
      options: [JiraOption(value: "", label: all)] + options, user: jira.user, look: .filter,
      placeholder: title, onChange: { value.wrappedValue = $0 }
    )
    .frame(maxWidth: 170, alignment: .leading)
    .fixedSize(horizontal: true, vertical: false)
  }
}

private struct AsideRow<Icon: View>: View {
  let title: String
  let current: Bool
  @ViewBuilder let icon: () -> Icon
  let action: () -> Void
  @Environment(\.palette) private var palette

  var body: some View {
    Button(action: action) {
      HStack(spacing: 10) {
        icon().frame(width: 18)
        Text(title).font(.app(14, current ? .medium : .regular))
        Spacer(minLength: 0)
      }
      .foregroundStyle(palette.foreground.color)
      .padding(.horizontal, 8)
      .frame(height: 34)
      .rowHighlight(current: current)
      .overlay(alignment: .leading) {
        if current { Rectangle().fill(palette.primary.color).frame(width: 2) }
      }
    }
    .buttonStyle(.plain)
    .accessibilityLabel(title)
    .accessibilityAddTraits(current ? .isSelected : [])
  }
}
