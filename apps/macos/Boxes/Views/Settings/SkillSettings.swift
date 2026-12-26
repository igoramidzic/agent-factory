import AppKit
import SwiftUI

/// The instructions someone saved to call up in chat by name. After the web app's
/// `components/skill-settings.tsx`.
struct SkillSettings: View {
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    Group {
      if let skills = model.library.skills {
        content(skills)
      } else if let error = model.library.skillsError {
        LoadFailure(message: error) { Task { await model.library.loadSkills() } }
      } else {
        Text("Loading skills…")
      }
    }
    .task { await model.library.loadSkills() }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification))
    { _ in Task { await model.library.loadSkills() } }
  }

  private var about: Text {
    Text(
      "A skill is a set of instructions for work you ask for often. The agent uses one when it fits your request, or when you type "
    )
      + Text("/").font(.mono(13))
      + Text(
        " and its name at the start of a message. Only you can see and use your skills.")
  }

  private func content(_ skills: [SkillSummary]) -> some View {
    VStack(alignment: .leading, spacing: 32) {
      about
        .lineSpacing(3)
        .foregroundStyle(palette.mutedForeground.color)
        .fixedSize(horizontal: false, vertical: true)
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 12) {
          Text("Your skills").font(.app(14, .medium)).accessibilityAddTraits(.isHeader)
          Text("\(skills.count) of \(SkillLimits.total)")
            .monospacedDigit()
            .foregroundStyle(palette.mutedForeground.color)
          Spacer(minLength: 0)
          Button {
            model.newChat(startingWith: "/" + BuiltInSkill.name)
          } label: {
            Label("Write with the agent", systemImage: "plus.bubble").labelStyle(.compact)
          }
          .buttonStyle(.app(.ghost, height: 28, fontSize: 13))
          Button {
            model.settingsDialog = SettingsDialog(.skill(id: nil))
          } label: {
            Label("New skill", systemImage: "plus").labelStyle(.compact)
          }
          .buttonStyle(.app(.outline, height: 28, fontSize: 13))
          .disabled(skills.count >= SkillLimits.total)
        }
        .padding(.bottom, 12)
        Hairline()
        if skills.isEmpty {
          Text(
            "No skills yet. Start with something you keep explaining to the agent, such as how your team writes merge requests. Write it yourself, or describe it to the agent and let it draft the skill."
          )
          .lineSpacing(3)
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.vertical, 24)
        } else {
          ForEach(skills) { skill in
            SkillRow(skill: skill)
            if skill.id != skills.last?.id { Hairline() }
          }
        }
      }
    }
  }
}

private struct SkillRow: View {
  let skill: SkillSummary
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var deleting = false

  private func use(_ now: Date) -> String {
    var parts: [String] = skill.automatic ? [] : ["Only when you name it"]
    if let last = skill.lastUsedAt {
      parts.append("Used " + (skill.uses == 1 ? "once" : "\(skill.uses) times"))
      parts.append(SettingsDates.age(last, now: now))
    } else {
      parts.append("Not used yet")
    }
    return parts.joined(separator: " · ")
  }

  var body: some View {
    HStack(alignment: .top, spacing: 16) {
      VStack(alignment: .leading, spacing: 2) {
        Text("/" + skill.name).font(.app(14, .medium))
        Text(skill.description)
          .lineSpacing(3)
          .foregroundStyle(palette.mutedForeground.color)
        TimelineView(.everyMinute) { context in
          Text(use(context.date)).monospacedDigit()
        }
        .foregroundStyle(palette.mutedForeground.color)
        .padding(.top, 4)
      }
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 0)
      HStack(spacing: 4) {
        RowButton(
          icon: "plus.bubble", title: "Use in a new chat", label: "Use in a new chat: " + skill.name
        ) { model.newChat(startingWith: "/" + skill.name) }
        RowButton(icon: "pencil", title: "Edit", label: "Edit skill: " + skill.name) {
          model.settingsDialog = SettingsDialog(.skill(id: skill.id))
        }
        RowButton(icon: "trash", title: "Delete", label: "Delete skill: " + skill.name) { forget() }
          .disabled(deleting)
      }
    }
    .padding(.vertical, 16)
  }

  private func forget() {
    guard !deleting else { return }
    deleting = true
    let id = skill.id
    Task {
      do {
        let gone = try await model.library.deleteSkill(id)
        model.deleted(("skill", "skills")) { [library = model.library] in
          try await library.save(
            SkillInput(
              name: gone.name, description: gone.description, instructions: gone.instructions,
              automatic: gone.automatic))
        }
      } catch {
        model.toast(errorMessage(error), isError: true)
      }
      deleting = false
    }
  }
}
