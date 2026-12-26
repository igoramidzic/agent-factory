import SwiftUI

/// Every project, to start a chat in, search, edit and delete. Without any, what they are for.
/// Follows the web app's `pages/projects.tsx`.
struct ProjectsPage: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var search = ""
  @State private var byName = false
  @State private var width: CGFloat = 0

  private var projects: [Project]? {
    #if DEBUG
      if UserDefaults.standard.string(forKey: "snapshotOverlay") == "projects-empty" { return [] }
    #endif
    return model.projects
  }

  var body: some View {
    PageShell(title: "Projects") {
      if model.catalog?.projectsAvailable == true, projects?.isEmpty == false { actions }
    } content: {
      content
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }
  }

  private func create() { model.projectEditor = ProjectEditor(project: nil, chooses: true) }

  private var actions: some View {
    HStack(spacing: 8) {
      SearchBox(placeholder: "Search", text: $search)
        .accessibilityLabel("Search projects")
        .frame(width: min(220, max(120, width - 320)))
      MenuButton(id: "sort-projects", placement: .below(.trailing), width: 160) {
        [
          .item("Last updated", checked: !byName) { byName = false },
          .item("Name", checked: byName) { byName = true },
        ]
      } label: { _ in
        Image(systemName: "arrow.up.arrow.down").font(.system(size: 13))
      }
      .buttonStyle(.icon(size: 32))
      .help("Sort projects")
      .accessibilityLabel("Sort projects")
      Button(action: create) { Label("New project", systemImage: "plus") }
        .buttonStyle(.app(.primary))
    }
  }

  @ViewBuilder
  private var content: some View {
    if let catalog = model.catalog {
      if !catalog.projectsAvailable {
        note("Projects are unavailable here.")
      } else if let projects {
        if projects.isEmpty {
          AboutProjects(width: width, create: create)
        } else {
          cards(projects)
        }
      } else if let error = model.projectsError {
        Problems(error) { Task { await model.loadProjects() } }
      }
    } else if let error = model.catalogError {
      Problems(error) { Task { await model.loadCatalog() } }
    }
  }

  private func note(_ text: String) -> some View {
    Text(text).font(.app(14)).foregroundStyle(palette.mutedForeground.color)
  }

  @ViewBuilder
  private func cards(_ projects: [Project]) -> some View {
    let found = Set(model.projects(matching: search).map(\.id))
    // In the sidebar's order: the project with the latest chat first.
    let groups = SidebarChats(chats: model.list.chats, projects: projects, sort: "updated").projects
      .filter { group in group.project.map { found.contains($0.id) } ?? false }
    let shown =
      byName
      ? groups.sorted { ($0.name ?? "").localizedCompare($1.name ?? "") == .orderedAscending }
      : groups
    if shown.isEmpty {
      note("No matching projects.")
    } else {
      let columns = Array(
        repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: width >= 640 ? 2 : 1)
      TimelineView(.periodic(from: .now, by: 60)) { context in
        LazyVGrid(columns: columns, spacing: 12) {
          ForEach(shown) { group in
            if let project = group.project {
              ProjectCard(
                project: project,
                active: group.chats.first.flatMap { age($0.lastActivity, at: context.date) })
            }
          }
        }
      }
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Projects")
    }
  }

  private func age(_ iso: String, at now: Date) -> String? {
    guard let date = Format.date(iso) else { return nil }
    let minutes = Int(max(0, now.timeIntervalSince(date)) / 60)
    if minutes < 1 { return "just now" }
    if minutes < 60 { return "\(minutes)m ago" }
    return minutes < 48 * 60 ? "\(minutes / 60)h ago" : "\(minutes / (24 * 60))d ago"
  }
}

/// A project. Clicking it leads to a new chat in it.
private struct ProjectCard: View {
  let project: Project
  /// How long ago its latest chat changed, if it has one.
  let active: String?
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let startable = model.canStart(project)
    HStack(spacing: 12) {
      Button {
        model.newChat(in: project)
      } label: {
        HStack(spacing: 12) {
          Image(systemName: "folder")
            .font(.system(size: 14))
            .foregroundStyle(palette.mutedForeground.color)
            .frame(width: 36, height: 36)
            .background(palette.muted.color, ignoresSafeAreaEdges: [])
          VStack(alignment: .leading, spacing: 3) {
            Text(project.name)
              .font(.app(14, .medium))
              .foregroundStyle(palette.foreground.color)
              .lineLimit(1)
              .help(project.name)
            if startable {
              detail
            } else {
              Text("A repository is unavailable. Edit the project to remove it.")
                .font(.app(13))
                .foregroundStyle(palette.negative.color)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          Spacer(minLength: 0)
        }
        .padding(.leading, 16)
        .padding(.vertical, 16)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .allowsHitTesting(startable)
      .accessibilityLabel(startable ? "New chat in " + project.name : project.name)
      .onHover { hovering = $0 }
      MenuButton(id: "project:" + project.id, placement: .below(.trailing), width: 160) {
        (startable
          ? [.item("New chat", icon: "square.and.pencil") { model.newChat(in: project) }] : [])
          + [
            .item("Edit", icon: "pencil") { model.projectEditor = ProjectEditor(project: project) },
            .item("Delete", icon: "trash", destructive: true) {
              model.projectEditor = ProjectEditor(project: project, deletes: true)
            },
          ]
      } label: { _ in
        Image(systemName: "ellipsis")
          .font(.system(size: 13))
          .foregroundStyle(palette.mutedForeground.color)
      }
      .buttonStyle(.icon(size: 28))
      .help("Project options")
      .accessibilityLabel(project.name + " options")
      .padding(.trailing, 16)
    }
    .background(
      hovering && startable ? palette.background.mix(palette.muted, 0.5).color : palette.card.color,
      ignoresSafeAreaEdges: []
    )
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }

  private var detail: some View {
    let names = project.repositories.map(\.label).joined(separator: ", ")
    let repositories = names.isEmpty ? "No repositories" : names
    return HStack(spacing: 6) {
      Text(repositories).lineLimit(1).truncationMode(.tail).help(repositories)
      if let active { Text("· " + active).fixedSize() }
    }
    .font(.app(13))
    .foregroundStyle(palette.mutedForeground.color)
  }
}

/// What projects are for, until there is one to list.
private struct AboutProjects: View {
  let width: CGFloat
  let create: () -> Void
  @Environment(\.palette) private var palette

  private static let points = [
    ("bubble.left.and.bubble.right", "Start as many chats as you like, one for each task"),
    ("doc.text", "Every chat follows its instructions, even after you edit them"),
    ("arrow.triangle.branch", "New chats start with its repositories already picked"),
    ("lock", "Your projects are private to you"),
  ]

  var body: some View {
    let wide = width >= 768
    let layout =
      wide
      ? AnyLayout(HStackLayout(alignment: .center, spacing: 40))
      : AnyLayout(VStackLayout(alignment: .leading, spacing: 40))
    layout {
      words.frame(maxWidth: .infinity, alignment: .leading)
      Picture().frame(width: wide ? 384 : nil)
    }
    .padding(.vertical, wide ? 48 : 0)
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: 20) {
      Image(systemName: "folder.badge.plus")
        .font(.system(size: 15))
        .foregroundStyle(palette.foreground.color)
        .frame(width: 36, height: 36)
        .background(palette.muted.color, ignoresSafeAreaEdges: [])
      VStack(alignment: .leading, spacing: 6) {
        Text("Keep chats about the same work together")
          .font(.app(18, .semibold))
          .tracking(-0.3)
          .foregroundStyle(palette.foreground.color)
        Text(
          "Set a project up once, and each new chat in it already knows what you are working on and how you want it done."
        )
        .foregroundStyle(palette.mutedForeground.color)
        .lineSpacing(3)
      }
      VStack(alignment: .leading, spacing: 12) {
        ForEach(Self.points, id: \.1) { icon, text in
          HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: icon)
              .font(.system(size: 13))
              .foregroundStyle(palette.mutedForeground.color)
              .frame(width: 18)
            Text(text).foregroundStyle(palette.foreground.color)
          }
        }
      }
      HStack(spacing: 16) {
        Button(action: create) { Label("New project", systemImage: "plus") }
          .buttonStyle(.app(.primary))
        Text("All it needs is a name.")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
      }
      .padding(.top, 4)
    }
    .font(.app(14))
    .fixedSize(horizontal: false, vertical: true)
  }
}

/// One project and the separate chats that start from it. Only a picture.
private struct Picture: View {
  @Environment(\.palette) private var palette

  private static let examples: [(title: String, status: String, state: ChatState)] = [
    ("Rebuild the home page", "Working", .working),
    ("Why is search slow?", "New result", .newResult),
    ("Plan the new menu", "Done", .none),
  ]

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 12) {
        HStack(spacing: 8) {
          Image(systemName: "folder")
            .font(.system(size: 13))
            .foregroundStyle(palette.mutedForeground.color)
          Text("Website redesign").font(.app(14, .medium))
        }
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 4) {
          line("Instructions", "Run the tests first")
          line("Repositories", "website, api")
        }
      }
      .padding(16)
      .frame(maxWidth: .infinity, alignment: .leading)
      .modifier(Box())
      VStack(spacing: 0) {
        ForEach(Array(Self.examples.enumerated()), id: \.offset) { index, example in
          HStack(spacing: 8) {
            Text(example.title).lineLimit(1)
            Spacer(minLength: 0)
            Text(example.status).foregroundStyle(palette.mutedForeground.color)
            ChatStateGlyph(state: example.state)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 10)
          .modifier(Box())
          .padding(.top, 12)
          .padding(.leading, 20)
          .background { Branch(last: index == Self.examples.count - 1).stroke(palette.border.color) }
        }
      }
      .padding(.leading, 20)
    }
    .font(.app(13))
    .foregroundStyle(palette.foreground.color)
    .padding(28)
    .background(
      palette.background.mix(palette.muted, 0.55).color, ignoresSafeAreaEdges: []
    )
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
    .accessibilityHidden(true)
    .allowsHitTesting(false)
  }

  private func line(_ label: String, _ value: String) -> some View {
    GridRow {
      Text(label).foregroundStyle(palette.mutedForeground.color)
      Text(value)
    }
  }

  private struct Box: ViewModifier {
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
      content
        .background(palette.card.color, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
    }
  }

  /// A line runs down from the project, with a branch to each chat.
  private struct Branch: Shape {
    let last: Bool

    func path(in rect: CGRect) -> Path {
      let x = rect.minX + 0.5
      let y = (rect.midY + 6).rounded() + 0.5
      var path = Path()
      path.move(to: CGPoint(x: x, y: rect.minY))
      path.addLine(to: CGPoint(x: x, y: last ? y : rect.maxY))
      path.move(to: CGPoint(x: x, y: y))
      path.addLine(to: CGPoint(x: rect.minX + 20, y: y))
      return path
    }
  }
}
