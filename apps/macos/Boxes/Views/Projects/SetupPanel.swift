import SwiftUI

/// The project's settings beside its setup chat, filled in with what the agent suggests.
/// Follows `ProjectSetupPanel` in the web app's `components/project-setup.tsx`.
struct SetupPanel: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    let setup = chat.setup
    let values = setup.values(for: chat, app: model)
    VStack(spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          if let values, let task = chat.task {
            ProjectFields(
              values: values, id: "setup", disabled: setup.saving,
              onChange: { setup.edits.take($0) }, manage: { manage(values) }
            ) {
              if setup.strays(values, from: task) {
                Text(
                  "This chat did not inspect every repository here. Check the instructions before saving."
                )
                .font(.app(13))
                .foregroundStyle(palette.mutedForeground.color)
                .fixedSize(horizontal: false, vertical: true)
              }
            }
          } else if model.catalog == nil, model.catalogError != nil {
            Button("Retry loading the project") { Task { await model.loadCatalog() } }
              .buttonStyle(.app(.primary))
          } else {
            Text("Loading the project…").foregroundStyle(palette.foreground.color)
          }
          if !setup.answer(of: chat).isEmpty,
            setup.edits.profile != nil || setup.edits.instructions != nil
          {
            Button {
              setup.edits.profile = nil
              setup.edits.instructions = nil
            } label: {
              Text("Use latest suggestions").frame(maxWidth: .infinity)
            }
            .buttonStyle(.app(.outline))
            .disabled(setup.saving)
          }
          HStack(alignment: .top, spacing: 8) {
            Image(systemName: "checkmark.shield").font(.system(size: 13))
            Text(
              "When commands are enabled, setup and commands can download packages. Only use repositories you trust."
            )
            .fixedSize(horizontal: false, vertical: true)
          }
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .padding(12)
          .frame(maxWidth: .infinity, alignment: .leading)
          .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
        }
        .font(.app(14))
        .padding(20)
      }
      footer(values)
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Project settings")
  }

  private func footer(_ values: ProjectValues?) -> some View {
    let setup = chat.setup
    let ready =
      !chat.isLive && !setup.saving && values?.canSave == true
      && model.catalog?.projectsAvailable == true
    return VStack(alignment: .leading, spacing: 8) {
      if let error = setup.error {
        Text(error)
          .font(.app(13))
          .foregroundStyle(palette.negative.color)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      HStack(spacing: 8) {
        Text(
          setup.saving
            ? "Private" : chat.isLive ? "Inspecting repositories…" : "Private · Unsaved"
        )
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
        Spacer(minLength: 8)
        if let since = setup.savingSince {
          PublishingTime(since: since)
        } else {
          Button("Save project") {
            guard let values else { return }
            setup.save(values, as: model.project(chat.task?.projectId), app: model)
          }
          .buttonStyle(.app(.primary))
          .disabled(!ready)
          .help(chat.isLive ? "Wait for the current turn to finish." : "")
        }
      }
      .frame(minHeight: 32)
    }
    .padding(16)
    .overlay(alignment: .top) { Rectangle().fill(palette.input.color).frame(height: 1) }
  }

  private func manage(_ values: ProjectValues) {
    let setup = chat.setup
    model.projectEditor = ProjectEditor(
      picking: .init(initial: values.choices) { setup.edits.take(ProjectEdit(choices: $0)) })
  }
}

/// How long the project has been saving, counting up.
private struct PublishingTime: View {
  let since: Date
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) {
      Spinner(size: 12)
      Text("Publishing")
      TimelineView(.periodic(from: since, by: 1)) { context in
        let seconds = max(0, Int(context.date.timeIntervalSince(since)))
        Text(String(format: "%02d:%02d", seconds / 60, seconds % 60))
          .monospacedDigit()
          .foregroundStyle(palette.mutedForeground.color)
          .accessibilityHidden(true)
      }
    }
    .font(.app(14))
    .foregroundStyle(palette.foreground.color)
    .help("Saving your private project for new chats. This can take a moment.")
  }
}

/// Over the message box of a project's setup chat: opens the project's settings beside it, or
/// says that they are being saved. The settings open by themselves once the agent has
/// suggested them, unless the panel was opened or closed before.
struct ProjectSetupActions: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  private var suggested: Bool { !chat.setup.answer(of: chat).isEmpty }

  var body: some View {
    Group {
      if let since = chat.setup.savingSince {
        PublishingTime(since: since)
          .padding(.horizontal, 12)
          .frame(minHeight: 32)
          .background(palette.background.color, ignoresSafeAreaEdges: [])
          .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
      } else {
        Button {
          model.setPanel(chat.panel.state == .closed ? .open : .closed)
        } label: {
          Label("Edit project", systemImage: "gearshape")
            .foregroundStyle(palette.mutedForeground.color)
        }
        .buttonStyle(.app(.outline, height: 28, fontSize: 13))
        .accessibilityValue(chat.panel.state == .closed ? "Collapsed" : "Expanded")
      }
    }
    .frame(maxWidth: .infinity)
    .onChange(of: chat.panel.state) { chat.setup.chosen = true }
    .onChange(of: suggested, initial: true) {
      guard suggested, !chat.setup.chosen, model.wideWindow else { return }
      chat.setup.chosen = true
      if chat.panel.state == .closed { model.setPanel(.open) }
    }
  }
}
