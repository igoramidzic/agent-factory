import SwiftUI

/// What there is to know about a chat beyond its name: where it works, then, under a divider,
/// what it has made so far. Each line is an icon and a value, with what it is as the tooltip.
/// Follows the web app's `task-summary.tsx` and `changes-section.tsx`.
struct ChatFacts: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  private static func branch(_ task: TaskDto) -> String? {
    guard let result = task.result, result.kind == "branch" || result.kind == "pull_request"
    else { return nil }
    return result.branch
  }

  private static func requests(_ chat: ChatModel, _ model: AppModel) -> [ChatRequest] {
    chat.changes.requests(listed: model.chatRequests[chat.id] ?? [])
  }

  /// Whether a chat has anything to list in its details.
  static func has(_ chat: ChatModel, _ model: AppModel) -> Bool {
    guard let task = chat.task else { return false }
    return task.projectId != nil || task.target != nil || branch(task) != nil
      || task.agent != nil || !chat.agents.isEmpty || !chat.documents.isEmpty
      || chat.changes.changed || !requests(chat, model).isEmpty
  }

  var body: some View {
    if let task = chat.task {
      let place = task.projectId != nil || task.environment != nil || task.target != nil
      VStack(alignment: .leading, spacing: 0) {
        if task.projectId != nil || !place {
          Text(place ? "Project" : "Details")
            .font(.app(14, .medium))
            .foregroundStyle(palette.mutedForeground.color.opacity(0.7))
            .padding(.bottom, 6)
        }
        if place { PlaceFacts(task: task) }
        work(task, divided: place)
      }
      .font(.app(14))
      .foregroundStyle(palette.mutedForeground.color)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  @ViewBuilder
  private func work(_ task: TaskDto, divided: Bool) -> some View {
    let branch = Self.branch(task)
    let requests = Self.requests(chat, model)
    let changed = chat.changes.changed || !requests.isEmpty
    if branch != nil || task.agent != nil || changed || !chat.agents.isEmpty
      || !chat.documents.isEmpty
    {
      if divided { Hairline().padding(.vertical, 8) }
      VStack(alignment: .leading, spacing: 8) {
        if let branch {
          VStack(alignment: .leading, spacing: 0) {
            Fact(icon: "arrow.triangle.branch", label: "Branch") {
              Text(branch).font(.mono(12.5)).textSelection(.enabled)
              Button {
                model.copy(branch, message: "Branch copied")
              } label: {
                Image(systemName: "doc.on.doc").font(.system(size: 10))
              }
              .buttonStyle(.icon(size: 22))
              .help("Copy branch")
              .accessibilityLabel("Copy branch")
            }
            if let result = task.result, let url = result.url { request(result, url) }
          }
        }
        if let agent = task.agent { AgentFacts(task: task, agent: agent) }
        if changed { ChangesSection(chat: chat, requests: requests) }
        if !chat.agents.isEmpty { AgentsSection(chat: chat) }
        if !chat.documents.isEmpty { DocumentsSection(documents: chat.documents) }
      }
    }
  }

  /// The pull or merge request it published, or the link to open one from its branch.
  private func request(_ result: TaskResult, _ url: String) -> some View {
    let gitlab = url.contains("/-/merge_requests/") || HostLogo.provider(of: url) == "gitlab"
    let kind = gitlab ? "Merge request" : "Pull request"
    // A draft says so in its words: the details carry no badges.
    let label =
      result.kind == "pull_request"
      ? (result.draft == true ? "Draft " + kind.lowercased() : kind)
        + (result.number.map { (gitlab ? " !" : " #") + String($0) } ?? "")
      : "Open " + kind.lowercased()
    return Fact(icon: "git.pull.request", label: kind) { FactLink(title: label, url: url) }
  }
}

/// One line of the details.
private struct Fact<Value: View, Icon: View>: View {
  let label: String
  @ViewBuilder let icon: () -> Icon
  @ViewBuilder let value: () -> Value

  var body: some View {
    HStack(spacing: 10) {
      icon().frame(width: 16)
      HStack(spacing: 4) { value() }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .frame(minHeight: 32)
    .help(label)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(label)
  }
}

extension Fact where Icon == AnyView {
  init(icon: String, label: String, @ViewBuilder value: @escaping () -> Value) {
    self.init(
      label: label, icon: { AnyView(Image(symbol: icon).font(.system(size: 13))) },
      value: value)
  }
}

private struct FactLink: View {
  let title: String
  let url: String?
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    if let url = url.flatMap(URL.init(string:)) {
      Link(destination: url) {
        HStack(spacing: 4) {
          Text(title).lineLimit(1).truncationMode(.middle)
          Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .medium))
        }
        .foregroundStyle((hovering ? palette.foreground : palette.mutedForeground).color)
      }
      .buttonStyle(.plain)
      .onHover { hovering = $0 }
      .help("Open \(title)")
    } else {
      Text(title).lineLimit(1).truncationMode(.middle)
    }
  }
}

/// The chat's project, then the repositories it was started with.
private struct PlaceFacts: View {
  let task: TaskDto
  @Environment(AppModel.self) private var model

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let name = model.projectName(of: task) {
        Fact(icon: "folder", label: "Project") {
          Text(name).lineLimit(2)
          Spacer(minLength: 4)
          if let project = model.projects?.first(where: { $0.id == task.projectId }) {
            Button {
              model.floating.dismiss()
              model.projectEditor = ProjectEditor(project: project)
            } label: {
              Image(systemName: "gearshape").font(.system(size: 13))
            }
            .buttonStyle(.icon(size: 28))
            .help("Edit project")
            .accessibilityLabel("Edit project")
          }
        }
      }
      // In the project's order, wherever the chat is recorded.
      let held = task.environment?.repositories ?? []
      if !held.contains(where: { $0 == task.repository }) { recorded }
      ForEach(held, id: \.self) { reference in
        if reference == task.repository {
          recorded
        } else {
          let entry = model.catalogRepo(reference)
          repository(
            repoTarget(tla: reference.tla, repo: reference.repo, slug: entry?.slug)
              ?? reference.repo, entry?.scmProvider, entry?.repoUrl)
        }
      }
    }
  }

  @ViewBuilder
  private var recorded: some View {
    if let target = task.target {
      repository(target, provider(of: task.repository), task.repositoryURL?.absoluteString)
    }
  }

  private func provider(of reference: RepoRef?) -> String? {
    reference.flatMap(model.catalogRepo)?.scmProvider
  }

  private func repository(_ name: String, _ provider: String?, _ url: String?) -> some View {
    Fact(label: "Repository") {
      HostLogo(provider: provider ?? HostLogo.provider(of: url))
    } value: {
      FactLink(title: name, url: url)
    }
  }
}

extension AppModel {
  func catalogRepo(_ reference: RepoRef) -> CatalogRepo? {
    catalog?.tlas.first { $0.key == reference.tla }?.repos.first { $0.name == reference.repo }
  }
}

private struct SectionTitle: View {
  let title: String
  var strong = false
  @Environment(\.palette) private var palette

  init(_ title: String, strong: Bool = false) {
    self.title = title
    self.strong = strong
  }

  var body: some View {
    Text(title)
      .font(.app(14, .medium))
      .foregroundStyle(
        strong ? palette.foreground.color : palette.mutedForeground.color.opacity(0.7))
      .padding(.top, 4)
      .padding(.bottom, 4)
  }
}

/// A quiet line that opens something beside the chat.
private struct FactButton<Label: View>: View {
  let action: () -> Void
  @ViewBuilder let label: () -> Label
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button {
      model.floating.dismiss()
      action()
    } label: {
      HStack(spacing: 10) { label() }
        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
        .foregroundStyle((hovering ? palette.foreground : palette.mutedForeground).color)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
  }
}

// MARK: - Changes

/// What a chat changed and the requests it opened.
private struct ChangesSection: View {
  let chat: ChatModel
  let requests: [ChatRequest]
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let changes = chat.changes!
    if changes.drafts.allSatisfy({ $0.draft == nil }) && requests.isEmpty {
      FactButton {
        model.openChanges()
      } label: {
        Image(symbol: PanelTool.changes.icon).font(.system(size: 13)).frame(width: 16)
        Text("Changes")
        if let counts = changes.counts, counts.files > 0 {
          LineCounts(additions: counts.additions, deletions: counts.deletions)
        }
      }
    } else {
      VStack(alignment: .leading, spacing: 0) {
        SectionTitle("Changes", strong: true)
        if changes.changed, let draft = changes.draft, let latest = changes.latest,
          changes.others.isEmpty || (changes.counts?.files ?? 0) > 0
        {
          row(
            draft, latest, changes.counts, name: changes.name, repository: nil,
            holds: changes.locked || changes.prepared)
        }
        ForEach(changes.others) { other in
          if let latest = other.read.latest, let draft = latest.draft {
            row(
              draft, latest, Diff.counts(draft.allChanges ?? latest.files), name: other.name,
              repository: other.repository)
          }
        }
        ForEach(requests, id: \.url) { request in RequestRow(chat: chat, request: request) }
      }
    }
  }

  /// What one repository's draft holds, with what to do next. Once all of it is in a request,
  /// the request's own row stands for it.
  @ViewBuilder
  private func row(
    _ draft: Draft, _ latest: ChangesResponse, _ all: ChangeCounts?, name: String?,
    repository: RepoRef?, holds: Bool = false
  ) -> some View {
    let published = draft.published?.link != nil
    if !published || !latest.files.isEmpty || holds {
      // The request's row counts what was pushed. This one counts what was not.
      let counts = published ? Diff.counts(latest.files) : all
      HStack(spacing: 8) {
        FactButton {
          model.openChanges(repository ?? chat.changes.workingRepository?.ref)
        } label: {
          Image(systemName: "plusminus")
            .font(.system(size: 8, weight: .semibold))
            .frame(width: 14, height: 14)
            .overlay { Rectangle().strokeBorder(lineWidth: 1) }
            .frame(width: 16)
          if let name { Text(name).lineLimit(1).truncationMode(.tail) }
          if let counts, counts.additions + counts.deletions > 0 {
            LineCounts(additions: counts.additions, deletions: counts.deletions)
          } else if name == nil {
            // A rename or a binary file changes no lines.
            Text(
              (counts?.files ?? 0) > 0 ? Format.count(counts!.files, "file") : "View changes")
          }
        }
        .help(name.map { "View changes in \($0)" } ?? "View changes")
        if draft.readOnly == true && !latest.files.isEmpty {
          Text("No push access")
            .font(.app(12))
            .foregroundStyle(palette.mutedForeground.color)
            .fixedSize()
            .help("You can’t push to this repository, so these changes stay in the chat.")
        } else {
          PublishButton(chat: chat, repository: repository)
        }
      }
      .frame(minHeight: 36)
    }
  }
}

/// A request the chat opened or pushed to, and how it is doing.
private struct RequestRow: View {
  let chat: ChatModel
  let request: ChatRequest
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    let look = RequestLook(request)
    let title = request.title ?? (request.isGitLab ? "Merge request " : "Pull request ")
      + request.name
    HStack(alignment: .top, spacing: 10) {
      Image(symbol: look.icon)
        .font(.system(size: 13, weight: .medium))
        .foregroundStyle(look.tone.color(palette))
        .frame(width: 16, height: 24)
        .help(look.label)
        .accessibilityLabel(look.label)
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 8) {
          Button {
            model.floating.dismiss()
            model.openRequest(RequestLink(number: request.number, url: request.url))
          } label: {
            Text(title)
              .underline(hovering)
              .lineLimit(1)
              .truncationMode(.tail)
              .foregroundStyle(palette.foreground.color)
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .onHover { hovering = $0 }
          .help(title)
          MenuButton(id: "request-\(request.url)", placement: .below(.trailing), width: 192) {
            entries
          } label: { open in
            Image(systemName: "ellipsis")
              .font(.system(size: 12, weight: .medium))
              .frame(width: 24, height: 24)
              .background(open ? palette.muted.color : .clear, ignoresSafeAreaEdges: [])
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Options for \(request.name)")
        }
        .frame(height: 24)
        HStack(spacing: 6) {
          Text(request.name)
          if let additions = request.additions, let deletions = request.deletions {
            Text("+\(additions.formatted())").foregroundStyle(palette.positive.color)
            Text("−\(deletions.formatted())").foregroundStyle(palette.negative.color)
          }
          Spacer(minLength: 8)
          checks
        }
        .font(.mono(13))
        .frame(minHeight: 20)
      }
    }
    .padding(.vertical, 6)
  }

  private var entries: [MenuEntry] {
    var entries: [MenuEntry] = []
    if let from = chat.changes.drafts.first(where: { $0.draft?.published?.link?.url == request.url })
    {
      entries.append(
        .item("View changes", icon: PanelTool.changes.icon) {
          model.openChanges(from.repository)
        })
    }
    return entries + [
      .item("Open in \(request.isGitLab ? "GitLab" : "GitHub")", icon: "arrow.up.right.square") {
        if let url = URL(string: request.url) { NSWorkspace.shared.open(url) }
      },
      .item("Copy link", icon: "link") { model.copy(request.url, message: "Link copied") },
    ]
  }

  /// How far an open request's checks are: what passed, out of all that count.
  @ViewBuilder
  private var checks: some View {
    if request.state == "open", let state = request.checks {
      let counts = request.checkCounts
      let word = request.isGitLab ? "Pipeline" : "Checks"
      HStack(spacing: 6) {
        switch state {
        case "running", "pending": Circle().frame(width: 6, height: 6)
        case "failed":
          Image(systemName: "xmark").font(.system(size: 10, weight: .semibold))
            .foregroundStyle(palette.negative.color)
        default:
          Image(systemName: "checkmark").font(.system(size: 10, weight: .semibold))
            .foregroundStyle(palette.positive.color)
        }
        if let counts { Text("\(counts.passed)/\(counts.total)") }
      }
      .fixedSize()
      .help(
        "\(word) \(state)" + (counts.map { ", \($0.passed) of \($0.total) passed" } ?? ""))
    }
  }
}

// MARK: - Sub-agents and documents

private struct AgentFacts: View {
  let task: TaskDto
  let agent: TaskDto.Agent
  @Environment(AppModel.self) private var model

  var body: some View {
    // The list knows the main chat's title before this chat's own details have arrived.
    let parent = task.parent?.title ?? model.list[agent.parentId]?.title ?? "Main chat"
    VStack(alignment: .leading, spacing: 0) {
      SectionTitle("Sub-agent")
      Fact(label: "Name") {
        AgentShape(chat: agent.parentId, ordinal: agent.ordinal)
      } value: {
        Text(agent.name).lineLimit(1).truncationMode(.tail)
      }
      Fact(icon: "arrow.turn.left.up", label: "Started by") {
        FactButton { model.open(agent.parentId) } label: {
          Text(parent).lineLimit(1).truncationMode(.tail)
        }
      }
      if let name = task.model {
        Fact(icon: "cpu", label: "Model") {
          Text(modelName(name) + (task.effort.map { " · " + Effort.label($0) } ?? ""))
            .lineLimit(1)
            .truncationMode(.tail)
        }
      }
    }
  }
}

/// The sub-agents of a chat: their marks, and how many are at work or through.
private struct AgentsSection: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model

  var body: some View {
    let now = chat.agents.map { AgentNow($0, in: chat, model) }
    VStack(alignment: .leading, spacing: 0) {
      SectionTitle("Sub-agents")
      FactButton {
        model.openAgents()
      } label: {
        AgentMarks(agents: now, most: 6)
        Text(Agents.tally(now.map(\.status))).lineLimit(1).truncationMode(.tail)
      }
    }
  }
}

private struct DocumentsSection: View {
  let documents: [WrittenDocument]
  @Environment(AppModel.self) private var model

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      SectionTitle("Documents")
      ForEach(documents) { document in
        FactButton {
          model.openDocument(document.id)
        } label: {
          Image(symbol: document.ref.icon).font(.system(size: 13)).frame(width: 16)
          Text(document.ref.title).lineLimit(1).truncationMode(.tail)
        }
        .help("Open document")
      }
    }
  }
}

/// A chat's details listed beside the conversation: no panel, border or bar, on the thread's
/// own background.
struct DetailsColumn: View {
  let chat: ChatModel
  @Environment(\.palette) private var palette

  var body: some View {
    let content = ChatFacts(chat: chat)
      .padding(.horizontal, 20)
      .padding(.top, 20)
      .padding(.bottom, 32)
    ViewThatFits(in: .vertical) {
      content
      ScrollView { content }
    }
    .frame(width: Layout.sidebarWidth)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }
}

/// The same details behind the header's button, where there is no room beside the chat.
struct DetailsPopover: View {
  let chat: ChatModel

  var body: some View {
    ViewThatFits(in: .vertical) {
      ChatFacts(chat: chat).padding(12)
      ScrollView { ChatFacts(chat: chat).padding(12) }
    }
    .frame(width: 320)
    .frame(maxHeight: 560)
  }
}
