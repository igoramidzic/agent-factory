import Foundation
import Observation

/// Which of the latest changes this person has seen, and the window that lists them. Follows
/// the web app's `hooks/use-changelog.ts`.
@MainActor
@Observable
final class Changelog {
  private(set) var unseen: [String] = []
  /// New when the window was opened, and not read since.
  private(set) var fresh: Set<String> = []
  private(set) var selected: String?
  /// The list and one change side by side.
  var expanded = false

  @ObservationIgnored private var key = ""

  /// Every one is kept, not only the latest: they can land out of order. Someone who has not
  /// used the app before has nothing to catch up on.
  func load(user: String) {
    key = "changelog.\(user)"
    let all = ChangelogEntry.all.map(\.id)
    if let seen = Storage.defaults.stringArray(forKey: key) {
      unseen = all.filter { !seen.contains($0) }
    } else {
      Storage.defaults.set(all, forKey: key)
      unseen = []
    }
  }

  /// A single new change opens straight to it.
  func opened() {
    fresh.formUnion(unseen)
    expanded = false
    select(unseen.count == 1 ? unseen[0] : nil)
    guard !unseen.isEmpty else { return }
    let seen = Storage.defaults.stringArray(forKey: key) ?? []
    Storage.defaults.set(seen + unseen, forKey: key)
    unseen = []
  }

  func select(_ id: String?) {
    selected = id
    if let id { fresh.remove(id) }
  }

  #if DEBUG
    /// For photographing the count, which a new profile never has.
    func debugUnseen(_ count: Int) { unseen = ChangelogEntry.all.prefix(count).map(\.id) }
  #endif
}

extension AppModel {
  func showChangelog() {
    changelog.opened()
    changelogOpen = true
  }

  /// Goes where a change can be seen.
  func follow(_ action: ChangelogEntry.Action) {
    changelogOpen = false
    switch action.target {
    case "palette": palette = .commands
    case "/jira": route = .jira
    case "/reviews": route = .reviews(nil)
    case "/?projects=new":
      newChat()
      projectEditor = ProjectEditor(chooses: true)
    default:
      if action.target.hasPrefix("/settings") {
        openSettings(
          SettingsSection(rawValue: String(action.target.split(separator: "/").last ?? ""))
            ?? .general)
      } else {
        newChat()
      }
    }
  }

  /// Whether there is anywhere to go on this server.
  func leads(_ action: ChangelogEntry.Action) -> Bool {
    switch action.target {
    case "/jira": me?.jiraDemo == true
    case "/reviews": me?.reviewsAvailable == true
    default: true
    }
  }
}
