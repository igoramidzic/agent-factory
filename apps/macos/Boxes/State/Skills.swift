import Foundation

extension SkillSummary {
  init(_ skill: Skill) {
    self.init(
      id: skill.id, name: skill.name, description: skill.description, automatic: skill.automatic,
      version: skill.version, uses: skill.uses, lastUsedAt: skill.lastUsedAt,
      createdAt: skill.createdAt, updatedAt: skill.updatedAt)
  }
}

// What a person can do with their skills, after the web app's `hooks/use-skills.ts`.
extension Library {
  /// Reads one skill with its instructions, anew each time it is opened.
  func openSkill(_ id: String) async throws {
    let session = session
    let skill = try await client.skill(id)
    if session == self.session { take(skill) }
  }

  /// Without an ID a new skill, else a change of the one with it.
  @discardableResult
  func save(_ input: SkillInput) async throws -> Skill {
    let session = session
    do {
      let skill = try await client.saveSkill(input)
      if session == self.session { take(skill, saved: true) }
      return skill
    } catch {
      await loadSkills()
      throw error
    }
  }

  /// Returns what was deleted, to be able to save it again.
  func deleteSkill(_ id: String) async throws -> Skill {
    do {
      let skill = try await client.deleteSkill(id)
      drop(skill: id)
      return skill
    } catch {
      await loadSkills()
      throw error
    }
  }
}

extension AppModel {
  /// Starts a chat that calls up a skill, or a plugin as "@Jira". A message being written stays.
  func newChat(startingWith words: String) {
    newChat()
    guard !creating, draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return
    }
    draft.text = words + " "
  }
}
