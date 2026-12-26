import AppKit
import SwiftUI

/// One issue to read, change and talk about, or the form for a new one, over the whole window.
/// Follows the web app's `jira-dialog.tsx`.
struct JiraDialog: View {
  let jira: JiraModel

  var body: some View {
    if let issue = jira.current {
      JiraIssueView(jira: jira, issue: issue).id(issue.id)
    } else if let status = jira.creating {
      JiraForm(jira: jira, status: status)
    }
  }
}

/// The dimmed page and the panel over it.
private struct JiraPanel<Title: View, Content: View>: View {
  let width: CGFloat
  /// A press outside leaves it open, as something is being written.
  let held: Bool
  let close: () -> Void
  @ViewBuilder let title: () -> Title
  /// Given how wide and how high it can be.
  @ViewBuilder let content: (CGSize) -> Content
  @Environment(\.palette) private var palette

  var body: some View {
    GeometryReader { geometry in
      let width = min(width, geometry.size.width * 0.94)
      // In a narrow window it starts below the window's own buttons.
      let least: CGFloat = geometry.size.width - width < 200 ? 44 : 16
      let top = min(72, max(least, (geometry.size.height - 768) / 3))
      ZStack(alignment: .top) {
        Color.black.opacity(palette.isDark ? 0.45 : 0.2)
          .contentShape(Rectangle())
          .onTapGesture { if !held { close() } }
        VStack(alignment: .leading, spacing: 14) {
          title().padding(.trailing, 32).padding(.horizontal, 28)
          content(CGSize(width: width - 56, height: max(160, geometry.size.height - top - 106)))
        }
        .padding(.top, 20)
        .padding(.bottom, 24)
        .frame(width: width, alignment: .leading)
        .overlay(alignment: .topTrailing) {
          Button(action: close) {
            Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
          }
          .buttonStyle(.icon(size: 28))
          .padding(10)
          .help("Close")
          .accessibilityLabel("Close")
        }
        .floatingPanel(lifted: true)
        .padding(.top, top)
        .frame(maxWidth: .infinity)
      }
    }
    .ignoresSafeArea()
    .onAppear {
      // Whatever was being typed into on the page is behind it now.
      NSApp.keyWindow?.makeFirstResponder(nil)
    }
  }
}

// MARK: - New issue

private struct JiraForm: View {
  let jira: JiraModel
  @Environment(\.palette) private var palette
  @State private var summary = ""
  @State private var description = ""
  @State private var kind = "Task"
  @State private var status: String
  @State private var assignee: String
  @State private var priority = "Medium"
  @State private var label = ""
  @State private var error = ""

  init(jira: JiraModel, status: String) {
    self.jira = jira
    _status = State(initialValue: status)
    _assignee = State(initialValue: jira.user)
  }

  var body: some View {
    JiraPanel(width: 680, held: false, close: jira.close) {
      Text("Create issue")
        .font(.app(18, .semibold))
        .foregroundStyle(palette.foreground.color)
        .accessibilityAddTraits(.isHeader)
    } content: { size in
      if !error.isEmpty { JiraProblem(message: error).padding(.horizontal, 28) }
      FittedScroll(limit: size.height - 48) {
        VStack(alignment: .leading, spacing: 18) {
          field("Summary") {
            TextBox(
              placeholder: "What needs to be done?", text: $summary, limit: 240, autofocus: true,
              onSubmit: submit)
          }
          field("Description") {
            PlainTextBox(
              label: "Description",
              placeholder:
                "Add context, acceptance criteria, and an optional Repo: TEAM/name line.",
              text: $description, limit: 12000, lines: 6...14)
          }
          LazyVGrid(
            columns: [GridItem(.flexible(), spacing: 18), GridItem(.flexible())], spacing: 18
          ) {
            field("Issue type") { select("Issue type", $kind, JiraOption.kinds) }
            field("Status") { select("Status", $status, JiraOption.statuses) }
            field("Assignee") { select("Assignee", $assignee, jira.assignees(none: "")) }
            field("Priority") { select("Priority", $priority, JiraOption.priorities) }
            field("Label") { TextBox(placeholder: "Add a label", text: $label, limit: 32) }
          }
        }
        .padding(.horizontal, 28)
        .padding(.vertical, 1)
      }
      HStack(spacing: 8) {
        Spacer(minLength: 0)
        Button("Cancel") { jira.close() }.buttonStyle(.app(.ghost))
        Button("Create issue", action: submit)
          .buttonStyle(.app(.primary))
          .disabled(jira.pending || summary.isEmpty)
      }
      .padding(.horizontal, 28)
    }
    .watchKeys { event in
      guard event.keyCode == 53 else { return false }
      jira.close()
      return true
    }
  }

  private func field(_ title: String, @ViewBuilder _ control: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title).font(.app(13, .medium)).foregroundStyle(palette.foreground.color)
      control()
    }
  }

  private func select(_ title: String, _ value: Binding<String>, _ options: [JiraOption])
    -> some View
  {
    JiraSelect(
      id: "jira:new:" + title, label: title, value: value.wrappedValue, options: options,
      user: jira.user, look: title == "Status" ? .status : .box
    ) { value.wrappedValue = $0 }
  }

  private func submit() {
    guard !jira.pending, !summary.isEmpty else { return }
    error = ""
    Task {
      do {
        try await jira.create([
          "summary": .string(summary), "description": .string(description), "kind": .string(kind),
          "status": .string(status), "priority": .string(priority), "label": .string(label),
          "assignee": assignee.isEmpty ? .null : .string(assignee),
        ])
      } catch {
        self.error = errorMessage(error)
      }
    }
  }
}

private struct JiraProblem: View {
  let message: String
  @Environment(\.palette) private var palette

  var body: some View {
    Text(message)
      .font(.app(13))
      .foregroundStyle(palette.negative.color)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
  }
}

// MARK: - Issue

/// A field that is being changed in place. It is saved over the revision it was opened from.
private struct JiraDraft: Equatable {
  enum Field: String {
    case summary
    case description
    case label

    var name: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
  }

  var field: Field
  var revision: Int
  var original: String
  var value: String

  var trimmed: String { value.trimmingCharacters(in: .whitespacesAndNewlines) }
  /// A summary cannot be empty.
  var invalid: Bool { field == .summary && trimmed.isEmpty }
}

private struct JiraIssueView: View {
  let jira: JiraModel
  let issue: JiraIssue
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var draft: JiraDraft?
  @State private var error = ""
  @State private var text = ""
  /// Sent with the comment, so that sending the same one twice posts it once.
  @State private var nonce = newRequestId()
  @State private var focusComposer = 0

  private var dirty: Bool { draft.map { $0.value != $0.original } ?? false }
  /// Nothing else is changed, and nothing sent to Codi, until the draft is saved or dropped.
  private var locked: Bool { jira.pending || dirty }

  var body: some View {
    JiraPanel(width: 920, held: dirty, close: jira.close) {
      HStack(spacing: 6) {
        JiraKind(kind: issue.kind)
        Text("Codi Platform  /  CODI-" + String(issue.id))
          .font(.app(14, .medium))
          .foregroundStyle(palette.mutedForeground.color)
          .textSelection(.enabled)
      }
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
    } content: { size in
      if !error.isEmpty { JiraProblem(message: error).padding(.horizontal, 28) }
      FittedScroll(limit: size.height) {
        Group {
          if size.width >= 640 {
            HStack(alignment: .top, spacing: 32) {
              article
              details.frame(width: 262)
            }
          } else {
            VStack(alignment: .leading, spacing: 24) {
              article
              details
            }
          }
        }
        .padding(.horizontal, 28)
        .padding(.vertical, 1)
      }
    }
    .watchKeys { event in
      guard event.keyCode == 53 else { return false }
      if draft == nil { jira.close() } else if !jira.pending { edit(nil) }
      return true
    }
  }

  private var article: some View {
    VStack(alignment: .leading, spacing: 0) {
      inline(.summary)
      heading("Description")
      inline(.description)
      heading("Activity")
      composer
      VStack(alignment: .leading, spacing: 16) {
        ForEach(jira.comments(issue.id).reversed()) { comment in
          JiraCommentView(jira: jira, comment: comment)
        }
      }
      .padding(.top, 18)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func heading(_ title: String) -> some View {
    Text(title)
      .font(.app(15, .semibold))
      .foregroundStyle(palette.foreground.color)
      .padding(.top, 20)
      .padding(.bottom, 8)
      .accessibilityAddTraits(.isHeader)
  }

  // MARK: Changes

  private func edit(_ next: JiraDraft?) {
    error = ""
    draft = next
  }

  private func update(_ fields: Payload, revision: Int? = nil) {
    error = ""
    Task {
      do {
        try await jira.update(issue, fields, revision: revision)
        draft = nil
      } catch {
        self.error = errorMessage(error)
      }
    }
  }

  private func save() {
    guard let draft, !jira.pending, !draft.invalid else { return }
    if draft.trimmed == draft.original {
      edit(nil)
    } else {
      update([draft.field.rawValue: .string(draft.trimmed)], revision: draft.revision)
    }
  }

  // MARK: Fields changed in place

  private func value(_ field: JiraDraft.Field) -> String {
    switch field {
    case .summary: issue.summary
    case .description: issue.description
    case .label: issue.label
    }
  }

  @ViewBuilder
  private func inline(_ field: JiraDraft.Field) -> some View {
    if draft?.field == field {
      editor(field)
    } else {
      let value = value(field)
      JiraInlineValue(title: "Edit " + field.rawValue) {
        edit(JiraDraft(field: field, revision: issue.revision, original: value, value: value))
      } content: {
        if field == .label, !value.isEmpty {
          JiraLabel(text: value)
        } else if value.isEmpty {
          Text(field == .description ? "Add a description…" : "Add label")
            .foregroundStyle(palette.mutedForeground.color)
        } else {
          Text(value)
        }
      }
      .font(field == .summary ? .app(22, .semibold) : .app(14))
      .disabled(locked)
    }
  }

  private func editor(_ field: JiraDraft.Field) -> some View {
    let binding = Binding(get: { draft?.value ?? "" }, set: { draft?.value = $0 })
    let invalid = draft?.invalid == true
    return VStack(alignment: .leading, spacing: 8) {
      switch field {
      case .summary:
        PlainTextBox(
          label: field.name, placeholder: "What needs to be done?", text: binding, size: 22,
          weight: .semibold, invalid: invalid, limit: 240, lines: 1...14, autofocus: true,
          readOnly: jira.pending,
          // One long line stays one, whatever is pasted into it.
          clean: { $0.replacing(/\r?\n/, with: " ") }, onReturn: save)
      case .description:
        PlainTextBox(
          label: field.name, placeholder: "Add a description…", text: binding, limit: 12000,
          lines: 5...24, autofocus: true, readOnly: jira.pending, onCommandReturn: save)
      case .label:
        TextBox(placeholder: "Add label", text: binding, limit: 32, autofocus: true, onSubmit: save)
          .disabled(jira.pending)
      }
      HStack(spacing: 6) {
        if field == .description {
          Button("Save", action: save).buttonStyle(.app(.primary, height: 28, fontSize: 13))
          Button("Cancel") { edit(nil) }.buttonStyle(.app(.ghost, height: 28, fontSize: 13))
        } else {
          Button(action: save) {
            Image(systemName: "checkmark").font(.system(size: 12, weight: .medium))
          }
          .buttonStyle(.app(.primary, height: 28, padding: 9))
          .disabled(invalid)
          .help("Save " + field.rawValue)
          .accessibilityLabel("Save " + field.rawValue)
          Button {
            edit(nil)
          } label: {
            Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
          }
          .buttonStyle(.app(.outline, height: 28, padding: 9))
          .help("Cancel editing " + field.rawValue)
          .accessibilityLabel("Cancel editing " + field.rawValue)
        }
      }
      .disabled(jira.pending)
    }
  }

  // MARK: Comments and commands

  private var repositories: [JiraRepository] {
    (model.catalog?.tlas ?? []).flatMap { tla in
      tla.repos.map {
        JiraRepository(tla: tla.key, name: $0.name, slug: $0.slug, aliases: $0.aliases ?? [])
      }
    }
  }

  private func compose(_ value: String) {
    text = value
    focusComposer += 1
  }

  private var composer: some View {
    let command = JiraCommand.isCommand(text)
    let repositories = command ? repositories : []
    let gitlab = command ? JiraCommand.gitlabPath(text, repositories) : nil
    let target =
      gitlab
      ?? (command ? JiraCommand.repository(issue, text, repositories)?.label : nil)
    let empty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return VStack(alignment: .leading, spacing: 8) {
      PlainTextBox(
        label: "Add a comment", placeholder: "Add a comment or mention @Codi-Integration…",
        text: $text, limit: 4000, lines: 3...14, focus: focusComposer, readOnly: jira.pending
      )
      .onChange(of: text) { nonce = newRequestId() }
      if JiraCommand.suggestsBot(text) {
        Button {
          compose(JiraFields.bot + " implement this ticket ")
        } label: {
          HStack(spacing: 6) {
            BotMark(size: 16)
            Text(JiraFields.bot)
          }
        }
        .buttonStyle(.app(.outline, height: 30))
      }
      if command { warning(target) }
      HStack(spacing: 8) {
        Button {
          compose(JiraCommand.command(from: text))
        } label: {
          HStack(spacing: 5) {
            Image(systemName: "at").font(.system(size: 12))
            Text("Codi-Integration")
          }
        }
        .buttonStyle(.app(.ghost, height: 30, fontSize: 13))
        Spacer(minLength: 0)
        Button(command ? "Send command" : "Comment") { send(gitlab: gitlab != nil) }
          .buttonStyle(.app(.primary, height: 30, fontSize: 13))
          .disabled(locked || empty || (command && model.catalog == nil))
      }
    }
  }

  private func warning(_ target: String?) -> some View {
    let name = model.user?.displayName ?? ""
    let message =
      issue.assignee != jira.user
      ? "Assign this issue to yourself to start work."
      : target.map { "Start a real Codi Box as \(name) in \($0)? It can publish changes." }
        ?? "Choose a repository or name one in the command. Sending a command can start a real Codi Box."
    return VStack(alignment: .leading, spacing: 10) {
      Text(message)
        .font(.app(13))
        .foregroundStyle(palette.foreground.color)
        .fixedSize(horizontal: false, vertical: true)
      JiraRepositoryPicker(selected: target) { compose(JiraCommand.with(repository: $0, text)) }
        .disabled(locked)
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay(alignment: .leading) { Rectangle().fill(palette.warning.color).frame(width: 2) }
    .background(palette.warning.color.opacity(0.08), ignoresSafeAreaEdges: [])
  }

  private func send(gitlab: Bool) {
    guard !locked else { return }
    error = ""
    let sent = text
    let nonce = nonce
    Task {
      do {
        try await jira.comment(issue, sent, nonce: nonce)
        // The project is one the factory knows from now on.
        if gitlab { Task { await model.loadCatalog() } }
        text = ""
        self.nonce = newRequestId()
        draft = nil
      } catch {
        self.error = errorMessage(error)
      }
    }
  }

  // MARK: Details

  private var details: some View {
    VStack(alignment: .leading, spacing: 0) {
      select("Status", value: issue.status, JiraOption.statuses, look: .status) {
        update(["status": .string($0)])
      }
      heading("Details")
      Text("Assignee")
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.bottom, 6)
      select("Assignee", value: issue.assignee ?? "", jira.assignees(none: ""), look: .box) {
        update(["assignee": $0.isEmpty ? .null : .string($0)])
      }
      if issue.assignee != jira.user {
        ReviewLink("Assign to me") { update(["assignee": .string(jira.user)]) }
          .disabled(locked)
          .padding(.top, 8)
      }
      VStack(alignment: .leading, spacing: 10) {
        row("Reporter") {
          Text(jira.person(issue.reporter)?.name ?? "Codi Platform")
            .font(.app(14))
            .foregroundStyle(palette.foreground.color)
            .padding(.horizontal, 6)
            .textSelection(.enabled)
        }
        row("Priority") {
          select("Priority", value: issue.priority, JiraOption.priorities, look: .plain) {
            update(["priority": .string($0)])
          }
        }
        row("Issue type") {
          select("Issue type", value: issue.kind, JiraOption.kinds, look: .plain) {
            update(["kind": .string($0)])
          }
        }
        row("Label") { inline(.label).padding(.leading, 6) }
      }
      .padding(.top, 18)
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay {
      Rectangle().strokeBorder(palette.border.color, lineWidth: 1).allowsHitTesting(false)
    }
  }

  private func row(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
    HStack(alignment: .top, spacing: 8) {
      Text(title)
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        .frame(width: 76, alignment: .leading)
        .frame(minHeight: 30)
      content().frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
    }
  }

  private func select(
    _ title: String, value: String, _ options: [JiraOption], look: JiraSelect.Look,
    onChange: @escaping (String) -> Void
  ) -> some View {
    JiraSelect(
      id: "jira:issue:" + title, label: title, value: value, options: options, user: jira.user,
      look: look, marked: look == .plain
    ) { if $0 != value { onChange($0) } }
    .disabled(locked)
  }
}

/// A value that turns into a field when it is clicked.
private struct JiraInlineValue<Content: View>: View {
  let title: String
  let edit: () -> Void
  @ViewBuilder let content: () -> Content
  @Environment(\.palette) private var palette
  @Environment(\.isEnabled) private var isEnabled
  @State private var hovering = false

  var body: some View {
    Button(action: edit) {
      content()
        .lineSpacing(3)
        .foregroundStyle(palette.foreground.color)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
        .padding(.vertical, 4)
        .padding(.horizontal, 6)
        .background(
          hovering && isEnabled ? palette.accent.color : .clear, ignoresSafeAreaEdges: []
        )
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .padding(.horizontal, -6)
    .onHover { hovering = $0 }
    .help(title)
    .accessibilityHint(title)
  }
}

/// The integration's own mark, where a person's initials would be.
struct BotMark: View {
  var size: CGFloat = 24
  @Environment(\.palette) private var palette

  var body: some View {
    Image(systemName: "sparkles")
      .font(.system(size: size * 0.5, weight: .medium))
      .foregroundStyle(palette.primaryForeground.color)
      .frame(width: size, height: size)
      .background(palette.primary.color, ignoresSafeAreaEdges: [])
      .accessibilityHidden(true)
  }
}

private struct JiraCommentView: View {
  let jira: JiraModel
  let comment: JiraBoard.Comment
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  private var author: String {
    comment.bot ? "Codi-Integration" : jira.person(comment.author)?.name ?? "Former user"
  }

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      if comment.bot {
        BotMark(size: 28)
      } else {
        JiraAvatar(
          person: jira.person(comment.author), you: comment.author == jira.user, size: 28)
      }
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(author).font(.app(13, .semibold)).foregroundStyle(palette.foreground.color)
          Text(Self.date(comment.createdAt))
            .font(.app(12))
            .foregroundStyle(palette.mutedForeground.color)
        }
        Text(comment.body)
          .font(.app(14))
          .lineSpacing(3)
          .foregroundStyle(palette.foreground.color)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
        if let task = comment.task {
          HStack(spacing: 14) {
            ReviewLink(
              "View Codi Box · " + task.status.replacingOccurrences(of: "_", with: " "), out: true
            ) {
              jira.close()
              model.open(task.id)
            }
            if let mr = task.mr, isWeb(mr) { ReviewLink("Merge request", url: mr) }
          }
          .padding(.top, 2)
        }
      }
      Spacer(minLength: 0)
    }
  }

  private func isWeb(_ address: String) -> Bool {
    let scheme = URL(string: address)?.scheme?.lowercased()
    return scheme == "https" || scheme == "http"
  }

  private static func date(_ value: String) -> String {
    guard let date = Format.date(value) else { return value }
    return date.formatted(date: .abbreviated, time: .shortened)
  }
}
