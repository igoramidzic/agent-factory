import Foundation
import Observation

/// The pull or merge requests of a chat's repository, by state and by whose they are, with the
/// ones that were opened. Kept while the chat stays loaded, and read again once they are half a
/// minute old. Follows the queries of the web app's `requests-panel.tsx`.
@MainActor
@Observable
final class RequestList {
  struct Key: Hashable {
    var scope: RequestScope
    var state: RequestState
  }

  struct Pages {
    /// Its counts, address and branch are the newest that are known.
    var first: RepositoryRequests
    var items: [RepositoryRequest]
    var next: String?
    var at: Date
  }

  struct Detail {
    var value: RepositoryRequestDetail?
    var error: String?
    var loading = false
    var at = Date.distantPast
  }

  private static let fresh: TimeInterval = 30

  /// A chat has a handful, whatever became of them. A repository is read by what is open.
  var scope = RequestScope.chat
  var states: [RequestScope: RequestState] = [.chat: .all, .repository: .open]
  /// The row a request was opened from. It fills the heading while the rest is on its way.
  var opened: RepositoryRequest?

  private(set) var pages: [Key: Pages] = [:]
  private(set) var errors: [Key: String] = [:]
  private(set) var moreErrors: [Key: String] = [:]
  private(set) var loading: Set<Key> = []
  private(set) var loadingMore: Set<Key> = []
  private(set) var details: [Int: Detail] = [:]

  @ObservationIgnored private var reads: [Key: Int] = [:]

  var key: Key { Key(scope: scope, state: states[scope] ?? .open) }

  /// The page that says the counts. Until this state's own arrives, another state's do.
  func counted(_ key: Key) -> RepositoryRequests? {
    pages[key]?.first
      ?? pages.filter { $0.key.scope == key.scope }.max { $0.value.at < $1.value.at }?.value.first
  }

  func load(_ key: Key, in chat: ChatModel, again: Bool = false) async {
    guard let client = chat.client, !loading.contains(key) else { return }
    if !again, let known = pages[key], Date().timeIntervalSince(known.at) < Self.fresh { return }
    let read = (reads[key] ?? 0) + 1
    reads[key] = read
    loading.insert(key)
    errors[key] = nil
    defer { loading.remove(key) }
    do {
      let page = try await client.requests(
        chat.id, state: key.state.rawValue, chatOnly: key.scope == .chat)
      moreErrors[key] = nil
      pages[key] = Pages(first: page, items: page.items, next: page.next, at: Date())
    } catch {
      if !Self.stopped(error) { errors[key] = errorMessage(error) }
    }
  }

  /// The next page, once the end of the list comes near.
  func more(_ key: Key, in chat: ChatModel) async {
    guard let client = chat.client, let cursor = pages[key]?.next, !loadingMore.contains(key),
      !loading.contains(key), moreErrors[key] == nil
    else { return }
    let read = reads[key]
    loadingMore.insert(key)
    defer { loadingMore.remove(key) }
    do {
      let page = try await client.requests(
        chat.id, state: key.state.rawValue, chatOnly: key.scope == .chat, cursor: cursor)
      // The list was read afresh meanwhile, so this page belongs to the one before.
      guard reads[key] == read, var known = pages[key] else { return }
      // One can move to the next page while the list is read.
      let seen = Set(known.items.map(\.number))
      known.items += page.items.filter { !seen.contains($0.number) }
      known.next = page.next
      pages[key] = known
    } catch {
      if !Self.stopped(error) { moreErrors[key] = errorMessage(error) }
    }
  }

  /// Everything read so far is old. What is shown is read again now, the rest once it is shown.
  func refresh(in chat: ChatModel) async {
    for (key, _) in pages { pages[key]?.at = .distantPast }
    details = details.mapValues {
      var detail = $0
      detail.at = .distantPast
      return detail
    }
    await load(key, in: chat, again: true)
  }

  func read(_ number: Int, in chat: ChatModel, again: Bool = false) async {
    guard let client = chat.client else { return }
    let known = details[number] ?? Detail()
    if known.loading || (!again && Date().timeIntervalSince(known.at) < Self.fresh) { return }
    details[number, default: Detail()].loading = true
    details[number]?.error = nil
    do {
      let value = try await client.request(chat.id, number: number)
      details[number] = Detail(value: value, at: Date())
    } catch {
      details[number]?.loading = false
      if !Self.stopped(error) { details[number]?.error = errorMessage(error) }
    }
  }

  private static func stopped(_ error: Error) -> Bool {
    error is CancellationError || (error as? URLError)?.code == .cancelled
  }
}
