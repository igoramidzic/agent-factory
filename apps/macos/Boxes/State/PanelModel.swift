import Foundation
import Observation

/// What the panel beside a chat can show. Raw values are the web app's.
enum PanelTool: String, Codable, CaseIterable {
  case changes
  case plan
  case requests
  case sideChat = "side-chat"
  case agents = "sub-agents"
  case document
  case skill

  /// These have one tab each. A side chat's tab is that chat, a document's that document and a
  /// skill's that skill.
  var isSingle: Bool {
    self == .changes || self == .plan || self == .requests || self == .agents
  }
}

/// A tab with no tool yet is a new tab, which lists what it can become.
struct PanelTab: Codable, Equatable, Identifiable {
  var id: String
  var tool: PanelTool?

  init(id: String, tool: PanelTool?) {
    self.id = id
    self.tool = tool
  }

  init(_ tool: PanelTool, _ id: String? = nil) {
    self.id = tool.isSingle ? tool.rawValue : id ?? UUID().uuidString.lowercased()
    self.tool = tool
  }

  static let blank = PanelTab(id: "new", tool: nil)

  /// A skill's name could be a tool's too, so its tab says that it is one.
  static func skill(_ name: String) -> PanelTab { PanelTab(.skill, "skill:" + name) }

  /// The skill this tab shows.
  var skillName: String { id.hasPrefix("skill:") ? String(id.dropFirst(6)) : id }
}

/// Lines of a file an answer rests on, opened from the conversation.
struct SourcePlace: Equatable, Hashable {
  /// The event the answer came with, and which of its citations this is.
  var seq: Int
  var index: Int
  var citation: FileCitation
  /// The file as a whole was meant, so no lines of it are marked.
  var whole = false
}

/// The panel beside one chat: whether it is open, its tabs, and what each of them shows. Kept
/// while the chat stays loaded.
@MainActor
@Observable
final class PanelModel {
  enum State: Equatable {
    case closed
    /// Beside the conversation.
    case open
    /// Over all of it.
    case full
  }

  /// Change it with `AppModel.setPanel`, which slides it.
  var state = State.closed
  private(set) var tabs: [PanelTab] = []
  private(set) var activeID: String?
  /// It covers the tabs until it is closed.
  var source: SourcePlace?
  /// The pull or merge request opened from the conversation or the details.
  var request: RequestLink?
  /// The requests that were read, and how they are listed.
  let requests = RequestList()
  /// The earlier plan that was opened, by its event. Without one, the latest is shown.
  var plan: Int?
  /// The sub-agent shown. Nil lists them all.
  var agent: String?
  /// The version of each document to show. Without one, its latest.
  var versions: [String: Int] = [:]
  /// The documents that were read.
  let documents = DocumentShelf()
  /// Whose changes to show. Without one, they follow the chat's work.
  var repository: RepoRef?
  /// The file to scroll to, bumped each time one is asked for.
  private(set) var target: (path: String, ask: Int)?
  @ObservationIgnored private var asks = 0

  /// With nothing open, the panel is a new tab of its own.
  func shownTabs(_ available: (PanelTab) -> Bool) -> [PanelTab] {
    let kept = tabs.filter { $0.tool == nil || available($0) }
    return kept.isEmpty ? [.blank] : kept
  }

  func active(_ available: (PanelTab) -> Bool) -> PanelTab {
    let shown = shownTabs(available)
    return shown.first { $0.id == activeID } ?? shown[shown.count - 1]
  }

  func select(_ id: String) {
    source = nil
    activeID = id
  }

  /// Shows a tab, opening it after the current one, or in place of a new tab.
  func show(_ tab: PanelTab, replacing: String? = nil) {
    source = nil
    if tabs.contains(where: { $0.id == tab.id }) {
      tabs.removeAll { $0.id == replacing }
    } else if let at = tabs.firstIndex(where: { $0.id == replacing }) {
      tabs[at] = tab
    } else if let at = tabs.firstIndex(where: { $0.id == activeID }) {
      tabs.insert(tab, at: at + 1)
    } else {
      tabs.append(tab)
    }
    activeID = tab.id
  }

  /// Opens a new tab, or shows the one already open.
  func add() {
    if let blank = tabs.first(where: { $0.tool == nil }) {
      select(blank.id)
    } else {
      show(PanelTab(id: UUID().uuidString.lowercased(), tool: nil))
    }
  }

  /// Closes a tab. Says whether any are left: with none, the panel closes.
  func close(_ id: String) -> Bool {
    if id == PanelTool.requests.rawValue {
      request = nil
      requests.opened = nil
    }
    guard let at = tabs.firstIndex(where: { $0.id == id }) else { return !tabs.isEmpty }
    tabs.remove(at: at)
    if activeID == id { activeID = tabs.isEmpty ? nil : tabs[min(at, tabs.count - 1)].id }
    return !tabs.isEmpty
  }

  /// The diffs from one file on.
  func aim(at path: String?) {
    asks += 1
    target = path.map { ($0, asks) }
  }
}

extension AppModel {
  /// Where a repository is on its code host. Nil is the one the chat works in.
  func home(of repository: RepoRef?, in chat: ChatModel) -> String? {
    guard let repository, repository != chat.task?.repository else {
      return chat.task?.repositoryURL?.absoluteString
    }
    return catalog?.tlas.first { $0.key == repository.tla }?
      .repos.first { $0.name == repository.repo }?.repoUrl
  }
}
