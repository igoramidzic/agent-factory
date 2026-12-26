import Foundation
import Observation

/// What a person set up for all of their chats: skills, memory and plugins. Each is read when
/// something first shows it, and again when a chat's agent changed it.
@MainActor
@Observable
final class Library {
  private(set) var skills: [SkillSummary]?
  private(set) var skillsError: String?
  /// The skills that were opened, with their instructions, by ID.
  private(set) var opened: [String: Skill] = [:]
  private(set) var memories: Memories?
  private(set) var memoriesError: String?
  private(set) var plugins: [PluginStatus]?
  private(set) var pluginsError: String?
  /// Jira's own page did not end in a connection.
  var jiraFailed = false

  /// The last things deleted, while they can still be taken back.
  @ObservationIgnored var deleted: Deleted?
  @ObservationIgnored private(set) var client: APIClient
  /// Goes up as another person signs in, so that nothing begun for one ends up with the next.
  @ObservationIgnored private(set) var session = 0
  /// How often each list was changed here. One read before a change must not arrive after it.
  @ObservationIgnored private var skillChanges = 0
  @ObservationIgnored private var memoryChanges = 0

  init(client: APIClient) { self.client = client }

  /// Forgets the person before, as another one signs in.
  func reset(client: APIClient) {
    self.client = client
    session += 1
    skillChanges += 1
    memoryChanges += 1
    deleted = nil
    skills = nil
    skillsError = nil
    opened = [:]
    memories = nil
    memoriesError = nil
    plugins = nil
    pluginsError = nil
    jiraFailed = false
  }

  func loadSkills() async {
    let changes = skillChanges
    do {
      let read = try await client.skills()
      guard changes == skillChanges else { return }
      skills = read
      skillsError = nil
    } catch {
      if changes == skillChanges, !isCancellation(error) { skillsError = errorMessage(error) }
    }
  }

  func loadMemories() async {
    let changes = memoryChanges
    do {
      let read = try await client.memories()
      guard changes == memoryChanges else { return }
      memories = read
      memoriesError = nil
    } catch {
      if changes == memoryChanges, !isCancellation(error) { memoriesError = errorMessage(error) }
    }
  }

  func loadPlugins() async {
    let session = session
    do {
      let read = try await client.plugins()
      guard session == self.session else { return }
      plugins = read
      pluginsError = nil
    } catch {
      if session == self.session, !isCancellation(error) { pluginsError = errorMessage(error) }
    }
  }

  /// What a change of the memories answered with.
  func take(_ memories: Memories) {
    memoryChanges += 1
    self.memories = memories
    memoriesError = nil
  }

  /// A skill as it was just read or saved.
  func take(_ skill: Skill, saved: Bool = false) {
    opened[skill.id] = skill
    guard saved else { return }
    skillChanges += 1
    guard let list = skills else { return }
    skills = (list.filter { $0.id != skill.id } + [SkillSummary(skill)]).sorted {
      $0.name < $1.name
    }
  }

  func drop(skill id: String) {
    skillChanges += 1
    opened[id] = nil
    skills?.removeAll { $0.id == id }
  }

  /// Something changed them elsewhere. What nobody has looked at yet is read when they do.
  func skillsChanged() async { if skills != nil { await loadSkills() } }
  func memoriesChanged() async { if memories != nil { await loadMemories() } }

  func skill(named name: String) -> SkillSummary? { skills?.first { $0.name == name } }

  /// Jira can be named in a message.
  var jiraConnected: Bool { plugins?.contains { $0.id == "jira" && $0.connected } == true }
}

/// A read that was given up on is no failure to tell anyone about.
func isCancellation(_ error: Error) -> Bool {
  error is CancellationError || (error as? URLError)?.code == .cancelled
}
