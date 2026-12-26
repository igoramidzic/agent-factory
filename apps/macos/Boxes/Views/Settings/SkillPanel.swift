import SwiftUI

/// A skill beside the chat that used it, as it is saved now. After the web app's
/// `components/skill-panel.tsx`.
struct SkillPanel: View {
  let chat: ChatModel
  let name: String
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  /// Why the skill itself did not load.
  @State private var error: String?

  private var builtIn: Bool { name == BuiltInSkill.name }
  private var saved: SkillSummary? { model.library.skill(named: name) }
  private var skill: Skill? { saved.flatMap { model.library.opened[$0.id] } }

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Text("/" + name).lineLimit(1).truncationMode(.tail)
        Spacer(minLength: 0)
        if builtIn {
          Text("Built in").fixedSize().padding(.trailing, 4)
        } else if let skill {
          Button {
            model.settingsDialog = SettingsDialog(.skill(id: skill.id)) { [chat, name] saved in
              // Its tab goes on with the new name.
              if saved.name != name {
                chat.panel.show(.skill(saved.name), replacing: PanelTab.skill(name).id)
              }
            }
          } label: {
            Label("Edit", systemImage: "pencil").labelStyle(.compact)
          }
          .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
        }
      }
      .font(.app(13))
      .foregroundStyle(palette.mutedForeground.color)
      .padding(.leading, 12)
      .padding(.trailing, 8)
      .frame(height: 40)
      .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
      GeometryReader { geometry in
        ScrollView {
          content
            .frame(maxWidth: 672, alignment: .leading)
            .padding(.horizontal, 24)
            .padding(.top, 24)
            .padding(.bottom, geometry.size.height * 0.3)
            .frame(maxWidth: .infinity)
        }
      }
    }
    .font(.app(15))
    .foregroundStyle(palette.foreground.color)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Skill: " + name)
    .task { if !builtIn { await model.library.loadSkills() } }
    // Read again each time it was saved, here or by the agent.
    .task(id: saved.map { "\($0.id) \($0.version)" }) { await load() }
  }

  @ViewBuilder
  private var content: some View {
    if builtIn {
      text(BuiltInSkill.about)
    } else if let skill {
      VStack(alignment: .leading, spacing: 16) {
        text(skill.description).foregroundStyle(palette.mutedForeground.color)
        Hairline()
        if SkillRules.hidesText(skill.instructions) {
          text(skill.instructions)
        } else {
          MarkdownView(text: skill.instructions)
        }
      }
    } else if model.library.skills != nil && saved == nil {
      text("You no longer have a skill with this name.")
        .foregroundStyle(palette.mutedForeground.color)
    } else if let error = model.library.skillsError ?? error {
      LoadFailure(message: error) {
        Task {
          if model.library.skillsError != nil { await model.library.loadSkills() }
          await load()
        }
      }
      .font(.app(14))
    } else {
      text("Loading skill…")
    }
  }

  private func text(_ text: String) -> some View {
    Text(text)
      .lineSpacing(4.5)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func load() async {
    guard !builtIn, let saved, model.library.opened[saved.id]?.version != saved.version else {
      return
    }
    error = nil
    do {
      try await model.library.openSkill(saved.id)
    } catch {
      if !isCancellation(error) { self.error = errorMessage(error) }
    }
  }
}
