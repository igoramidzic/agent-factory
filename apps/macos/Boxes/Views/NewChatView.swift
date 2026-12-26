import SwiftUI

/// The strip across the top of the main pane: the page's own header, and otherwise empty
/// space to drag the window by.
struct PaneHeader<Content: View>: View {
  var divider = false
  /// Shows what is behind it.
  var clear = false
  @ViewBuilder var content: () -> Content
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) { content() }
    // Clear of the logo and the sidebar button, which `BrandBar` draws over this corner.
    .padding(.leading, model.sidebarCollapsed ? Layout.brandWidth(model.titleInset) + 12 : 16)
    .padding(.trailing, 16)
    .frame(height: Layout.headerHeight)
    .frame(maxWidth: .infinity)
    .background(palette.background.color.opacity(clear ? 0 : 1), ignoresSafeAreaEdges: [])
    .windowHandle()
    .overlay(alignment: .bottom) {
      if divider { Rectangle().fill(palette.input.color).frame(height: 1) }
    }
  }
}

/// The page a chat starts from. Follows the web app's `task-composer.tsx`.
struct NewChatView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// Where the column ends, which is how much room there is under it.
  @State private var bottom: CGFloat = 0
  /// Nil until it was turned on or off. It snows until then, unless this Mac asks for less motion.
  @AppStorage("snow") private var snow: Bool?

  private var snowing: Bool { snow ?? !reduceMotion }

  var body: some View {
    VStack(spacing: 0) {
      PaneHeader(clear: true) {
        Spacer()
        SnowButton(snowing: Binding { snowing } set: { snow = $0 })
        ChangelogButton()
      }
      GeometryReader { geometry in
        VStack(spacing: 24) {
          Text("What should we work on?")
            .font(.app(26, .medium))
            .tracking(-0.6)
            .foregroundStyle(palette.foreground.color)
            .accessibilityAddTraits(.isHeader)
          VStack(alignment: .leading, spacing: 8) {
            if model.catalog?.unisolatedCommands == true { ServiceCommandWarning() }
            if unreachable { missingWorkspace }
            composer
            notes
          }
        }
        .frame(maxWidth: Layout.column)
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("new-chat")).maxY } action: {
          bottom = $0
        }
        .overlay(alignment: .bottom) {
          NewChatSuggestions(room: geometry.size.height - bottom)
            .alignmentGuide(.bottom) { $0[.top] }
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // A little above the middle, where the eye rests.
        .padding(.bottom, geometry.size.height * 0.16)
      }
      .coordinateSpace(.named("new-chat"))
      .settled(width: model.pageWidth)
    }
    .snow(snowing)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    .fileDrop(model.draftFiles)
    .onAppear(perform: serveFiles)
    // A draft keeps its words. Its files are let go, as nothing would show that they are there.
    .onDisappear { if !model.creating { model.draftFiles.leave() } }
  }

  private func serveFiles() {
    model.draftFiles.serve(.init(model.client)) { [weak model] in
      guard let model else { return .init(accepts: false) }
      let reads = model.draftModel.map {
        model.catalog?.imageModels?.contains($0.choice.model) == true
      }
      return .init(accepts: !model.creating, images: reads == true)
    }
  }

  // MARK: The box

  private var supported: Bool { model.catalog?.projectsAvailable == true }
  /// The first catalog is still on its way.
  private var pending: Bool { model.catalog == nil && model.catalogError == nil }

  /// The files that can be named, once it is clear which repositories the chat gets.
  private var scope: FileScope? {
    guard supported, !model.checkingDraft, model.draftProblem == nil else { return nil }
    let repositories = model.draftRepositories
    let refs = repositories.compactMap(\.ref)
    return refs.count == repositories.count ? FileScope(repositories: refs) : nil
  }

  private func commands(planning: Bool) -> [SlashCommand] {
    (model.catalog?.taskModels == nil ? [] : [.model(model)])
      + [.plan(on: planning) { model.draft.planning = $0 ? true : nil }]
  }

  private var composer: some View {
    @Bindable var model = model
    let plan = model.draftPlanMode
    let settings = HStack(spacing: 4) {
      if model.catalog?.taskModels != nil {
        ModelPicker(
          read: { model.draftModel }, inChat: true, disabled: model.creating, chevron: true,
          onChange: { choice in
            model.draft.selection = ModelSelection(choice)
            model.createError = nil
          },
          isOpen: $model.modelPickerOpen)
      }
      if plan.on { PlanModeButton { model.leavePlanning() }.disabled(model.creating) }
    }
    return ComposerBox(
      text: $model.draft.text,
      placeholder: plan.planning ? "Describe what to plan" : "Describe a task or ask a question",
      focusToken: model.focusComposer,
      isEnabled: !model.creating,
      onSubmit: { Task { await model.createChat() } },
      label: "Message",
      commands: commands(planning: plan.on),
      scope: scope,
      plugins: true,
      files: model.draftFiles,
      action: ComposerAction(
        label: "Send message",
        text: model.draft.text.trimmingCharacters(in: .whitespacesAndNewlines),
        busy: model.creating,
        canSend: model.canCreate,
        // It has nothing to stop until the chat is there.
        onStop: model.creating ? { model.stopCreating() } : nil,
        stopping: model.stopAsked),
      // In place from the first moment, before the catalog arrives.
      place: pending || supported ? AnyView(ProjectPicker().disabled(model.creating)) : nil,
      settings: AnyView(settings)
    ) {
      EmptyView()
    }
  }

  // MARK: Around the box

  private var unreachable: Bool {
    !pending && !supported && (model.draft.project == nil || model.catalogError != nil)
  }

  private var missingWorkspace: some View {
    HStack(spacing: 8) {
      Image(systemName: "exclamationmark.circle").font(.system(size: 13))
      Text("Could not load the chat workspace. Your message is saved.")
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 8)
      Button("Try again") { Task { await model.loadCatalog() } }
        .buttonStyle(.app(.outline, height: 28, fontSize: 13))
    }
    .font(.app(14))
    .foregroundStyle(palette.negative.color)
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }

  /// Whether the chat could only read its repositories.
  private var readOnly: Bool {
    guard model.draft.project != nil, let catalog = model.catalog else { return false }
    let repositories = model.draftRepositories
    return !repositories.isEmpty
      && repositories.allSatisfy { chosen in
        catalog.tlas.contains { tla in
          (chosen.ref == nil || tla.key == chosen.ref?.tla)
            && tla.repos.contains {
              $0.readOnly == true && $0.slug == chosen.slug
                && (chosen.ref == nil || $0.name == chosen.ref?.repo)
            }
        }
      }
  }

  @ViewBuilder
  private var notes: some View {
    let problem = model.draftProblem
    if readOnly && problem == nil {
      note(
        model.draftRepositories.count > 1
          ? "These repositories are read-only. Choose another project to save edits."
          : "This repository is read-only. Choose another project to save edits.")
    }
    if let problem {
      HStack(spacing: 8) {
        note(problem)
        if !supported {
          Button("Clear project") { model.choose(nil) }
            .buttonStyle(.app(.outline, height: 28, fontSize: 13))
        }
      }
    }
    if let saved = model.draft.selection.model, let current = model.draftModel,
      saved != current.choice.model, model.createError == nil
    {
      note("Your saved model is unavailable. The current default will be used.")
    }
    if let error = model.createError {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Image(systemName: "exclamationmark.circle").font(.system(size: 13))
        Text(error).fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }
      .font(.app(14))
      .foregroundStyle(palette.negative.color)
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
    }
  }

  private func note(_ text: String) -> some View {
    Text(text)
      .font(.app(13))
      .foregroundStyle(palette.mutedForeground.color)
      .fixedSize(horizontal: false, vertical: true)
  }
}
