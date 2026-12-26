import Foundation

// Reading a setup chat's suggestions for its project. Follows `components/project-setup.tsx`.

/// What of a project was changed by hand. The rest follows the project and the latest
/// suggestions.
struct ProjectEdit: Equatable {
  var name: String?
  var instructions: String?
  var choices: [SelectedRepo]?
  var target: Int?
  var profile: String?

  /// Adds a later change to this one.
  mutating func take(_ later: ProjectEdit) {
    name = later.name ?? name
    instructions = later.instructions ?? instructions
    choices = later.choices ?? choices
    target = later.target ?? target
    profile = later.profile ?? profile
  }
}

extension ProjectValues {
  func with(_ edit: ProjectEdit) -> ProjectValues {
    var next = self
    next.name = edit.name ?? name
    next.instructions = edit.instructions ?? instructions
    next.choices = edit.choices ?? choices
    next.target = edit.target ?? target
    next.profile = edit.profile ?? profile
    return next
  }

  /// The change that gives the project these repositories. It keeps the one to work in: taking
  /// that one out never silently makes another the default.
  func replacing(_ next: [SelectedRepo]) -> ProjectEdit {
    guard !choices.isEmpty else { return ProjectEdit(choices: next, target: 0) }
    let working = choices.indices.contains(target) ? choices[target] : nil
    let place = next.firstIndex { repo in working.map { repo.isSame(as: $0) } ?? false }
    return ProjectEdit(choices: next, target: place ?? -1)
  }
}

extension SelectedRepo {
  /// The choices can be made anew while a copy of them is edited, so only their names count.
  func isSame(as other: SelectedRepo) -> Bool {
    if let ref, let other = other.ref { return ref == other }
    return slug == other.slug
  }
}

/// The tools and instructions an answer suggests for the project.
struct SetupSuggestion: Equatable {
  var profile: String
  var instructions: String

  /// Recommendations are untrusted text. Only exact, allowed profile names can preselect a
  /// toolchain. Notes are never run as commands.
  init?(_ answer: String) {
    // Models often leave a blank line between the two fields, so skip blank lines.
    let lines = answer.split(whereSeparator: \.isNewline)
      .map { $0.trimmingCharacters(in: .whitespaces) }
      .filter { !$0.isEmpty }
    guard let last = lines.last,
      let profile = Profile.all.first(where: {
        last == "Recommended profile: " + Profile.label($0)
      })
    else { return nil }
    self.profile = profile
    let prefix = "Setup notes: "
    let note = lines.count > 1 ? lines[lines.count - 2] : ""
    instructions =
      note.hasPrefix(prefix)
      ? String(note.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces).prefix(1200)) : ""
  }

  /// The project's own instructions stay. The suggestion goes after them, once.
  static func adding(_ suggested: String, to own: String) -> String {
    if own.isEmpty || suggested.isEmpty || own.contains(suggested) {
      return own.isEmpty ? suggested : own
    }
    let joined = own + "\n\n" + suggested
    return joined.count > ProjectValues.instructionsLimit ? own : joined
  }
}
