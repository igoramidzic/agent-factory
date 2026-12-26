import Foundation
import Observation

/// What a person set up for all of their chats: skills, memory and plugins. Each is read when
/// something first shows it, and again when a chat's agent changed it.
@MainActor
@Observable
final class Library {
  private(set) var skills: [SkillSummary]?
  private(set) var skillsError: String?
  private(set) var memories: Memories?
  private(set) var memoriesError: String?
  private(set) var plugins: [PluginStatus]?
  private(set) var pluginsError: String?

  @ObservationIgnored private var client: APIClient

  init(client: APIClient) { self.client = client }

  /// Forgets the person before, as another one signs in.
  func reset(client: APIClient) {
    self.client = client
    skills = nil
    skillsError = nil
    memories = nil
    memoriesError = nil
    plugins = nil
    pluginsError = nil
  }

  func loadSkills() async {
    do {
      skills = try await client.skills()
      skillsError = nil
    } catch {
      if !isCancellation(error) { skillsError = errorMessage(error) }
    }
  }

  func loadMemories() async {
    do {
      memories = try await client.memories()
      memoriesError = nil
    } catch {
      if !isCancellation(error) { memoriesError = errorMessage(error) }
    }
  }

  func loadPlugins() async {
    do {
      plugins = try await client.plugins()
      pluginsError = nil
    } catch {
      if !isCancellation(error) { pluginsError = errorMessage(error) }
    }
  }

  /// What a change of the memories answered with.
  func take(_ memories: Memories) { self.memories = memories }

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
