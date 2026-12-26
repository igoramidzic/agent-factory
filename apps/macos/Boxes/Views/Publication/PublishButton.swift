import SwiftUI

/// Publishes a repository's draft. The button says the same message as the suggestion under the
/// answer, and the agent does the rest. Its menu leads to the exact text, to write by hand.
/// Follows the web app's `PublishButton` in `publication.tsx`.
///
/// `repository` is nil for the one the chat works in. Shows nothing where there is no draft to
/// publish.
struct PublishButton: View {
  let chat: ChatModel
  var repository: RepoRef?
  /// The details use the quiet one, which stays muted until it is pointed at.
  var kind: ButtonKind = .secondary
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    if let state = chat.changes.publishState(repository) {
      let pending = chat.changes.acting.contains(repository)
      let busy = chat.busy || (repository != nil && chat.changes.locked)
      let disabled = state.disabled(pending: pending, busy: busy)
      let verb = Publishing.verb(state.draft)
      let quiet = kind == .secondary && !hovering
      HStack(spacing: 1) {
        Button {
          if state.shows { open(form: false) } else { ask(state) }
        } label: {
          HStack(spacing: 6) {
            if kind != .secondary || state.shows {
              Image(symbol: icon(state)).font(.system(size: 11, weight: .medium))
            }
            Text(pending && !state.shows ? "Preparing…" : state.label)
          }
          .foregroundStyle((quiet ? palette.mutedForeground : palette.foreground).color)
        }
        .buttonStyle(.app(kind, height: 28, padding: 10, fontSize: 13))
        .disabled(pending || (!state.shows && disabled))
        .help(
          state.shows ? Publishing.status(state.publication?.phase ?? "") : verb.hint)
        if !state.shows {
          MenuButton(
            id: "publish:" + chat.id + (repository?.label ?? ""), placement: .below(.trailing),
            width: 192,
            entries: {
              [
                .item("Edit details first", icon: "pencil") { open(form: true) },
                .item("View changes", icon: PanelTool.changes.icon) {
                  model.openChanges(repository ?? chat.changes.workingRepository?.ref)
                },
              ]
            }
          ) { _ in
            Image(systemName: "chevron.down")
              .font(.system(size: 9, weight: .semibold))
              .foregroundStyle((quiet ? palette.mutedForeground : palette.foreground).color)
          }
          .buttonStyle(.app(kind, height: 28, padding: 7, fontSize: 13))
          .help("More publishing options")
          .accessibilityLabel("More publishing options")
        }
      }
      .fixedSize()
      .onHover { hovering = $0 }
    }
  }

  private func open(form: Bool) {
    model.panelDialog = .publish(
      PublishDialog(chat: chat, repository: repository, app: model, form: form))
  }

  private func ask(_ state: PublishState) {
    let text = Publishing.prompt(state.draft)
    Task { await chat.publish(state.draft, text) }
  }

  private func icon(_ state: PublishState) -> String {
    if state.label == "Published" { return "checkmark" }
    if state.shows { return "arrow.up.to.line" }
    return state.draft.published == nil ? "git.pull.request" : "smallcircle.filled.circle"
  }
}

/// Whichever dialog a chat's changes have open, over the whole window.
struct PanelDialogView: View {
  let dialog: PanelDialog
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    switch dialog {
    case .publish(let dialog): PublishDialogView(dialog: dialog)
    case .partial(let step):
      DialogShell(title: step.label + "?", width: 420, close: { model.panelDialog = nil }) {
        Text("This affects only your draft. Earlier saved edits stay.")
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color)
          .frame(maxWidth: .infinity, alignment: .leading)
      } footer: {
        Button("Cancel") { model.panelDialog = nil }.buttonStyle(.app(.ghost))
        Button(step.label) {
          model.panelDialog = nil
          step.confirm()
        }
        .buttonStyle(.app(.primary))
        .keyboardShortcut(.defaultAction)
      }
    }
  }
}

/// The text and destination of a push, before anything of it is public.
private struct PublishDialogView: View {
  @Bindable var dialog: PublishDialog
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  /// The confirmation that was ticked: the push and how far it was.
  @State private var agreed: String?

  var body: some View {
    if let state = dialog.state {
      DialogShell(
        title: state.shows ? Publishing.status(state.publication?.phase ?? "") : "Publish draft",
        description: description(state), width: 576, close: { model.panelDialog = nil }
      ) {
        if state.shows, let publication = state.publication {
          shown(state, publication)
        } else {
          form(state)
        }
      } footer: {
        if state.shows, let publication = state.publication {
          // What is agreed to stays in view while the rest scrolls.
          VStack(alignment: .leading, spacing: 12) {
            agreement(state, publication)
            HStack(spacing: 8) {
              Spacer(minLength: 0)
              buttons(state, publication)
            }
          }
          .layoutPriority(1)
        } else {
          let disabled = state.disabled(pending: dialog.pending, busy: dialog.busy)
          Button {
            Task { await dialog.prepare() }
          } label: {
            Text(submitLabel(state))
          }
          .buttonStyle(.app(.primary))
          .keyboardShortcut(.defaultAction)
          .disabled(disabled || !dialog.complete)
        }
      }
      .task(id: state.publication?.id) { await dialog.readDiff() }
    }
  }

  private func submitLabel(_ state: PublishState) -> String {
    if state.draft.base.provider == "git" { return "Preview push" }
    return state.makesRequest ? Publishing.verb(state.draft).label : "Prepare preview"
  }

  private func description(_ state: PublishState) -> String {
    guard state.shows, let publication = state.publication else {
      return state.makesRequest
        ? "Creating the request pushes this commit to a new branch."
        : "Review the public text and destination. Nothing is sent until you confirm."
    }
    if publication.pushed { return "The branch has been pushed." }
    if state.active { return "You can close this window and return here." }
    return publication.phase == "uncertain"
      ? "A write may have reached the host." : "Nothing has been published from this preview."
  }

  // MARK: What was prepared

  /// The push that is agreed to, and how far it was.
  private func mark(_ publication: Publication) -> String { publication.id + publication.phase }

  @ViewBuilder
  private func agreement(_ state: PublishState, _ publication: Publication) -> some View {
    if publication.phase == "ready" || publication.phase == "missing", state.valid {
      let checked = agreed == mark(publication)
      Button {
        agreed = checked ? nil : mark(publication)
      } label: {
        HStack(alignment: .top, spacing: 8) {
          CheckBox(checked: checked).padding(.top, 2)
          Text(confirmation(publication) + " The host may run CI or notify subscribers.")
            .font(.app(13))
            .foregroundStyle(palette.foreground.color)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(checked ? [.isToggle, .isSelected] : .isToggle)
    }
  }

  private func shown(_ state: PublishState, _ publication: Publication) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      if let issue = publication.issue {
        Text(issue)
          .foregroundStyle(palette.warning.color)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let preview = dialog.preview {
        PublicationPreview(publication: preview)
      } else if publication.evidence != nil {
        if let error = dialog.diffError {
          Problems(error) { Task { await dialog.readDiff() } }
        } else {
          Text("Loading the diff…").foregroundStyle(palette.mutedForeground.color)
        }
      }
      failure
    }
    .font(.app(13))
    .foregroundStyle(palette.foreground.color)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func confirmation(_ publication: Publication) -> String {
    if publication.phase == "missing" {
      return "Create only the missing request. The branch is already public."
    }
    if publication.request != nil { return "Push this commit and open this request." }
    return publication.link != nil
      ? "Push this commit to the linked request. Its description stays unchanged."
      : "Push this commit to the branch only."
  }

  @ViewBuilder
  private func buttons(_ state: PublishState, _ publication: Publication) -> some View {
    if publication.phase == "ready" {
      Button("Cancel preview") { Task { await dialog.act("stop") } }
        .buttonStyle(.app(.ghost))
        .disabled(dialog.pending)
    }
    if state.recovery {
      Button("Check remote again") { Task { await dialog.act("reconcile") } }
        .buttonStyle(.app(.outline))
        .disabled(dialog.pending)
    }
    if !state.active && !state.recovery && state.hasChanges {
      Button("Edit public text") { dialog.edit() }.buttonStyle(.app(.outline))
    }
    if publication.phase == "ready" || publication.phase == "missing", state.valid {
      let blocked =
        state.draft.publishable != true || (publication.evidence != nil && dialog.preview == nil)
        || dialog.busy || dialog.pending
        || (publication.phase == "ready"
          && state.disabled(pending: dialog.pending, busy: dialog.busy))
      Button(publication.phase == "missing" ? "Finish request" : "Confirm publication") {
        Task { await dialog.confirm() }
      }
      .buttonStyle(.app(.primary))
      .disabled(blocked || agreed != mark(publication))
    }
  }

  @ViewBuilder
  private var failure: some View {
    if let error = dialog.error {
      Text(error)
        .font(.app(13))
        .foregroundStyle(palette.negative.color)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  // MARK: The text by hand

  private func form(_ state: PublishState) -> some View {
    let draft = state.draft
    let published = draft.published
    let word = Publishing.requestWord(draft.base.provider)
    return VStack(alignment: .leading, spacing: 12) {
      Text(
        [
          draft.base.provider, published?.target ?? draft.base.ref,
          String(draft.base.sha.prefix(12)),
        ]
        .joined(separator: " · ")
      )
      .font(.app(13))
      .foregroundStyle(palette.mutedForeground.color)
      .textSelection(.enabled)
      Field(label: "Source branch") {
        TextBox(
          placeholder: "", text: $dialog.branch, mono: true, limit: 250, onSubmit: submit
        )
        .disabled(published != nil)
      }
      Field(label: "Commit message") {
        TextBox(
          placeholder: "", text: $dialog.message, limit: 180, autofocus: true, onSubmit: submit)
      }
      if state.makesRequest {
        Field(label: word + " title") {
          TextBox(placeholder: "", text: $dialog.title, limit: 180, onSubmit: submit)
        }
        Field(label: "Public description") {
          PlainTextBox(
            label: "Public description", text: $dialog.body, limit: 8000, lines: 5...14)
        }
      } else {
        Text(
          published?.link != nil
            ? "Update the linked request with a new commit." : "Only the branch will be pushed."
        )
        .font(.app(13))
        .foregroundStyle(palette.foreground.color)
      }
      if state.disabled(pending: dialog.pending, busy: dialog.busy) {
        Text(state.reason(pending: dialog.pending, busy: dialog.busy))
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
      }
      failure
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func submit() { Task { await dialog.prepare() } }
}

/// Exactly what a push would send, onto what, and as whom.
private struct PublicationPreview: View {
  let publication: Publication
  @Environment(\.palette) private var palette
  @State private var identifiers = false

  var body: some View {
    let evidence = publication.evidence
    VStack(alignment: .leading, spacing: 12) {
      VStack(alignment: .leading, spacing: 2) {
        strong(
          [publication.base?.provider, evidence?.account].compactMap { $0 }.joined(separator: " · ")
        )
        line(publication.repository)
        line("Source · \(publication.branch) · \(publication.sourceHead ?? "must be absent")")
          .padding(.top, 8)
        line("Target · \(publication.target) · \(publication.targetHead ?? "")")
        line("Parent · \(publication.base?.sha ?? "")")
        line("Commit · \(publication.commit ?? "")")
        line("Author · \(evidence?.identity ?? "")")
        Button {
          identifiers.toggle()
        } label: {
          HStack(spacing: 4) {
            Image(systemName: "chevron.right")
              .font(.system(size: 9, weight: .medium))
              .rotationEffect(.degrees(identifiers ? 90 : 0))
            Text("Draft \(publication.revision.prefix(8)) · identifiers")
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.top, 4)
        if identifiers {
          Group {
            line("Chat and draft · \(publication.taskId ?? "")")
            line("Revision · \(publication.revision)")
            line("Digest · \(publication.digest ?? "")")
            line("Tree · \(evidence?.tree ?? "")")
            line("Requester · \(publication.actor ?? "")")
            if let updated = Format.date(publication.updatedAt) {
              line(updated.formatted(date: .numeric, time: .standard))
            }
          }
          .foregroundStyle(palette.mutedForeground.color)
        }
      }
      if let checks = evidence?.chatChecks { PublicationChecks(checks: checks) }
      VStack(alignment: .leading, spacing: 4) {
        strong("Commit message")
        Text(publication.message ?? "").font(.mono(12)).textSelection(.enabled)
        if let request = publication.request {
          strong(Publishing.requestWord(publication.base?.provider)).padding(.top, 8)
          line(request.title)
          Text(request.body).font(.mono(12)).textSelection(.enabled)
        }
        if let link = publication.link, let url = URL(string: link.url) {
          Link("Open request #\(link.number)", destination: url)
            .underline()
            .buttonStyle(.plain)
            .padding(.top, 4)
        }
      }
      .fixedSize(horizontal: false, vertical: true)
      VStack(alignment: .leading, spacing: 4) {
        strong("Complete diff")
        CodeBlock(text: evidence?.diff ?? "", maxHeight: 256)
          .accessibilityLabel("Complete diff")
      }
    }
    .font(.app(13))
    .foregroundStyle(palette.foreground.color)
  }

  private func strong(_ text: String) -> some View { Text(text).font(.app(13, .semibold)) }

  private func line(_ text: String) -> some View {
    Text(text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
  }
}

/// The commands that ran in the chat on exactly the draft that is pushed.
struct PublicationChecks: View {
  let checks: [Publication.Evidence.Check]
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("Checks from this chat").font(.app(13, .semibold))
      if checks.isEmpty { Text("No chat checks for this revision.") }
      ForEach(Array(checks.enumerated()), id: \.offset) { _, check in
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text((check.cwd.flatMap { $0 == "." ? nil : $0 + " · " } ?? "") + check.command)
            .font(.mono(12))
            .textSelection(.enabled)
          Spacer(minLength: 0)
          let failed = check.failure != nil || check.exitCode != 0
          Text(check.failure ?? check.exitCode.map { "Exit \($0)" } ?? "Unknown")
            .foregroundStyle((failed ? palette.warning : palette.foreground).color)
        }
      }
      Text("Repository CI can run additional checks after you push.")
        .foregroundStyle(palette.mutedForeground.color)
    }
    .font(.app(13))
    .foregroundStyle(palette.foreground.color)
    .fixedSize(horizontal: false, vertical: true)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay(alignment: .top) { Hairline() }
    .overlay(alignment: .bottom) { Hairline() }
  }
}
