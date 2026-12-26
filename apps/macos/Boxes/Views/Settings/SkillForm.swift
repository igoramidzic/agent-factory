import SwiftUI

/// Makes a skill, or edits the one with this ID. After the web app's `components/skill-form.tsx`.
struct SkillFormDialog: View {
  let dialog: SettingsDialog
  let id: String?
  let saved: (Skill) -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  /// The skill as it was just read, which the form starts from.
  @State private var skill: Skill?
  @State private var error: String?

  var body: some View {
    DialogFrame(
      label: title, width: 672, locked: dialog.busy, close: { model.settingsDialog = nil }
    ) { room in
      VStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: 4) {
          Text(title).font(.app(16, .medium)).accessibilityAddTraits(.isHeader)
          Text(
            id == nil
              ? "Instructions you can call up in any chat. Only you can see them."
              : "Your chats use the changes from their next message."
          )
          .foregroundStyle(palette.mutedForeground.color)
        }
        .padding(16)
        .padding(.trailing, 24)
        Hairline()
        if id == nil || skill != nil {
          SkillForm(
            dialog: dialog, skill: skill, room: room - 74,
            saved: { result in
              saved(result)
              model.settingsDialog = nil
            })
        } else if let error {
          LoadFailure(message: error) { Task { await load() } }.padding(16)
        } else {
          Text("Loading skill…").padding(16)
        }
      }
      .font(.app(13))
      .foregroundStyle(palette.foreground.color)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .task { await load() }
  }

  private var title: String { id == nil ? "New skill" : "Edit skill" }

  private func load() async {
    guard let id, skill == nil else { return }
    error = nil
    do {
      try await model.library.openSkill(id)
      skill = model.library.opened[id]
    } catch {
      if !isCancellation(error) { self.error = errorMessage(error) }
    }
  }
}

private struct SkillForm: View {
  let dialog: SettingsDialog
  let skill: Skill?
  /// How tall the form can be before it scrolls.
  let room: CGFloat
  let saved: (Skill) -> Void
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var name: String
  @State private var description: String
  @State private var instructions: String
  @State private var automatic: Bool
  /// A problem shows once its field was left or the form was sent, not while someone is typing.
  @State private var checked: Set<SkillRules.Field> = []
  /// Bumped to put the keyboard in a field that has a problem.
  @State private var focus: [SkillRules.Field: Int] = [:]
  @State private var error: String?
  @State private var height: CGFloat = 480

  init(
    dialog: SettingsDialog, skill: Skill?, room: CGFloat, saved: @escaping (Skill) -> Void
  ) {
    self.dialog = dialog
    self.skill = skill
    self.room = room
    self.saved = saved
    _name = State(initialValue: skill?.name ?? "")
    _description = State(initialValue: skill?.description ?? "")
    _instructions = State(initialValue: skill?.instructions ?? "")
    _automatic = State(initialValue: skill?.automatic ?? true)
  }

  private func text(_ field: SkillRules.Field) -> String {
    switch field {
    case .name: name
    case .description: description
    case .instructions: instructions
    }
  }

  private func problem(_ field: SkillRules.Field) -> String? {
    checked.contains(field) ? SkillRules.problem(field, text(field)) : nil
  }

  private func leave(_ field: SkillRules.Field) {
    if !text(field).isEmpty { checked.insert(field) }
  }

  var body: some View {
    let footer: CGFloat = error == nil ? 65 : 108
    VStack(alignment: .leading, spacing: 0) {
      ScrollView {
        fields
          .padding(16)
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .frame(height: max(120, min(height, room - footer)))
      Hairline()
      VStack(alignment: .leading, spacing: 12) {
        if let error { FailureText(error) }
        HStack(spacing: 8) {
          Spacer()
          Button("Cancel") { model.settingsDialog = nil }.buttonStyle(.app(.outline))
          Button(action: save) {
            BusyLabel(skill == nil ? "Create skill" : "Save changes", busy: dialog.busy)
          }
          .buttonStyle(.app(.primary))
          .keyboardShortcut(.return, modifiers: .command)
        }
        .disabled(dialog.busy)
      }
      .padding(16)
    }
  }

  private var fields: some View {
    VStack(alignment: .leading, spacing: 16) {
      field(
        .name, "Name",
        hint: Text("Type ")
          + Text("/" + (name.isEmpty ? "fix-tests" : name)).font(.mono(12.5))
          + Text(" at the start of a message to use it.")
      ) {
        PlainTextBox(
          label: "Name", placeholder: "fix-tests", text: $name,
          invalid: problem(.name) != nil, limit: SkillLimits.name, autofocus: true,
          focus: focus[.name] ?? 0, readOnly: dialog.busy, clean: SkillRules.nameAsTyped,
          onReturn: save, onLeave: { leave(.name) })
      }
      field(
        .description, "Description",
        hint: Text(
          "What it does and when to use it. The agent goes by this to tell when the skill fits.")
      ) {
        PlainTextBox(
          label: "Description",
          placeholder: "Fix failing tests in a package. Use when a test run or pipeline is red.",
          text: $description, invalid: problem(.description) != nil,
          limit: SkillLimits.description, lines: 2...6, focus: focus[.description] ?? 0,
          readOnly: dialog.busy, onLeave: { leave(.description) })
      }
      field(
        .instructions, "Instructions",
        hint: Text(
          "What the agent should know or do. It counts as your own request, also to change files or open a pull request. Keep secrets out."
        )
      ) {
        PlainTextBox(
          label: "Instructions",
          placeholder:
            "Run the package’s tests first.\nFix the cause in the code. Change a test only when it is wrong, and say why.\nFinish with the command you ran and its result.",
          text: $instructions, mono: true, invalid: problem(.instructions) != nil,
          limit: SkillLimits.instructions, lines: 10...20, focus: focus[.instructions] ?? 0,
          readOnly: dialog.busy, onLeave: { leave(.instructions) })
      }
      HStack(spacing: 24) {
        VStack(alignment: .leading, spacing: 2) {
          Text("Let the agent use it by itself").font(.app(13, .medium))
          Text("When this is off, the agent uses it only once you type its name.")
            .foregroundStyle(palette.mutedForeground.color)
        }
        Spacer(minLength: 0)
        SquareSwitch(label: "Let the agent use it by itself", isOn: automatic) { automatic = $0 }
          .disabled(dialog.busy)
      }
    }
  }

  private func field(
    _ field: SkillRules.Field, _ label: String, hint: Text, @ViewBuilder control: () -> some View
  ) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(label).font(.app(13, .medium))
      control()
      if let problem = problem(field) {
        FailureText(problem)
      } else {
        hint
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  private func save() {
    guard !dialog.busy else { return }
    checked = Set(SkillRules.Field.allCases)
    if let wrong = SkillRules.Field.allCases.first(where: { problem($0) != nil }) {
      focus[wrong, default: 0] += 1
      return
    }
    dialog.busy = true
    error = nil
    Task {
      do {
        let result = try await model.library.save(
          SkillInput(
            id: skill?.id, version: skill?.version, name: name, description: description,
            instructions: instructions, automatic: automatic))
        dialog.busy = false
        saved(result)
      } catch {
        dialog.busy = false
        self.error = errorMessage(error)
      }
    }
  }
}
