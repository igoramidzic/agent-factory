import Foundation
import Observation

/// What a repository list offers while it is open: the catalog, the repositories of recent
/// chats, and what the person's code hosts know. Follows the web app's
/// `components/repository-search.tsx`.
@MainActor
@Observable
final class RepositorySearch {
  /// What is typed. GitLab is asked once the typing pauses, everything else is searched here.
  var typed = "" { didSet { if typed != oldValue { typedChanged() } } }

  /// For a chat or a project. Without it, the list is a ticket's, which GitHub is no part of.
  let chat: Bool

  private var gitlab: GitLabStatus?
  private var gitlabError: String?
  private var readingGitLab = false
  /// The search that GitLab's list answers. Nil until there is one.
  private var answered: String?
  private var github: GitHubStatus?
  private var githubError: String?
  private var readingGitHub = false

  @ObservationIgnored private let app: AppModel
  @ObservationIgnored private var asking: Task<Void, Never>?
  /// This server has no GitLab to ask.
  @ObservationIgnored private var noGitLab = false

  /// GitHub's list, kept for a minute, so opening the list again shows it at once.
  private static var kept: (account: String, at: Date, status: GitHubStatus)?

  init(app: AppModel, chat: Bool = true) {
    self.app = app
    self.chat = chat
  }

  private var search: String { typed.trimmingCharacters(in: .whitespacesAndNewlines) }

  /// Whether GitLab's repositories can be listed here.
  private var discovers: Bool {
    guard app.me?.gitlabAvailable != false else { return false }
    return !chat || (app.catalog.map { $0.chatGitLabDiscovery != false } ?? false)
  }

  private var searching: Bool {
    discovers && !noGitLab && gitlabError == nil && answered != search
  }

  func groups(selected: [SelectedRepo]? = nil) -> [RepoGroup] {
    // The chats of the list's first page, as the web app counts "recent".
    let recent = app.list.chats.sorted { $0.createdAt > $1.createdAt }.prefix(APIClient.pageSize)
    return RepoGroups.of(
      chats: Array(recent), catalog: app.catalog,
      gitlab: discovers && !searching ? gitlab : nil, github: chat ? github : nil,
      search: typed, selected: selected, chat: chat)
  }

  var loading: Bool {
    searching || readingGitLab || (chat && readingGitHub)
      || (app.catalog == nil && app.catalogError == nil)
  }

  /// Why the list may be missing something.
  var problem: String? {
    if app.catalog == nil, let error = app.catalogError { return error }
    if discovers, let gitlabError { return gitlabError }
    if chat, let githubError { return githubError }
    return discovers ? gitlab?.problem : nil
  }

  /// GitLab is a plugin here, and its projects are missing until the person connects it.
  var connectsGitLab: Bool { discovers && gitlab?.connectable == true }

  /// Asks the code hosts for what they have. Only the catalog says which can be asked, so this
  /// is called again once it is there.
  func start() {
    askGitLab(after: .zero)
    askGitHub()
  }

  func stop() { asking?.cancel() }

  private func typedChanged() {
    // Also when this goes back to the search that was answered: the one on its way is not it.
    asking?.cancel()
    guard answered != search else { return }
    gitlabError = nil
    askGitLab(after: .milliseconds(300))
  }

  private func askGitLab(after delay: Duration) {
    asking?.cancel()
    guard !noGitLab else { return }
    asking = Task {
      if delay > .zero { try? await Task.sleep(for: delay) }
      guard !Task.isCancelled, discovers else { return }
      let search = search
      readingGitLab = true
      defer { readingGitLab = false }
      do {
        let status = try await app.client.gitlabStatus(search: search.isEmpty ? nil : search)
        guard !Task.isCancelled else { return }
        gitlab = status
        gitlabError = nil
        answered = search
      } catch {
        guard !Task.isCancelled, !isCancellation(error) else { return }
        gitlab = nil
        answered = nil
        // The route answers 404 where the server has no GitLab page.
        if (error as? APIError)?.status == 404 {
          noGitLab = true
        } else {
          gitlabError = errorMessage(error)
        }
      }
    }
  }

  private func askGitHub() {
    guard chat, app.catalog?.githubAvailable == true, !readingGitHub else { return }
    let account = app.serverURL + " " + (app.user?.id ?? "")
    if let kept = Self.kept, kept.account == account {
      github = kept.status
      if Date().timeIntervalSince(kept.at) < 60 { return }
    }
    readingGitHub = true
    Task {
      defer { readingGitHub = false }
      do {
        let status = try await app.client.githubStatus()
        github = status
        githubError = nil
        Self.kept = (account, Date(), status)
      } catch {
        if !isCancellation(error) { githubError = errorMessage(error) }
      }
    }
  }
}
