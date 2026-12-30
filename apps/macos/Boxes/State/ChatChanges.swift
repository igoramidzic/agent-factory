import Foundation
import Observation

/// What a chat changed so far in all its repositories, and whether publishing it holds the chat.
/// Follows the web app's `hooks/use-changes.ts`.
@MainActor
@Observable
final class ChatChanges {
  /// The newest that is known of one repository. A chat has a summary, which is there at once.
  /// Its diffs also ask the code host, so they wait for someone to look.
  struct Read: Equatable {
    var latest: ChangesResponse?
    /// With the diffs, once they were asked for.
    var full: ChangesResponse?
    var error: String?
  }

  struct Other: Equatable, Identifiable {
    var repository: RepoRef
    var read: Read

    var id: RepoRef { repository }
    var name: String { ChatChanges.shortName(repository.repo) }
  }

  /// The files one repository has, as the conversation lists them.
  struct Edited: Equatable, Identifiable {
    var repository: RepoRef?
    /// Several are told apart by name.
    var name: String?
    var files: [ChangedFile]

    var id: String { repository.map { $0.tla + "/" + $0.repo } ?? "" }
  }

  /// The repository the chat is recorded in: where it published last, or its first.
  private(set) var working = Read()
  /// What it changed in its other repositories.
  private(set) var others: [Other] = []
  /// The first summary has not arrived yet.
  private(set) var opening = false
  /// The repositories whose draft is being acted on: a push prepared by hand, or partial work.
  private(set) var acting: Set<RepoRef?> = []
  /// The branch that a push prepared by hand starts from. The same each time it is opened.
  let suggestedBranch = "agent-factory/" + UUID().uuidString.lowercased().prefix(12)

  @ObservationIgnored private weak var chat: ChatModel?
  @ObservationIgnored private var loading: Task<Void, Never>?
  @ObservationIgnored private var fixed = false

  init(chat: ChatModel) { self.chat = chat }

  nonisolated static func shortName(_ repo: String) -> String {
    repo.split(separator: "/").last.map(String.init) ?? repo
  }

  // MARK: Reading

  /// Reads the summary again, and the diffs too where they are looked at.
  func reload() {
    guard !fixed else { return }
    loading?.cancel()
    loading = Task { [weak self] in await self?.load() }
  }

  func load() async {
    guard !fixed, let chat, let client = chat.client, let task = chat.task else { return }
    let viewing = chat.viewsChanges
    let conversation = task.isConversation
    if conversation ? !(chat.hasSaved || viewing) : !(viewing || !task.isLive) { return }
    if working.latest == nil { opening = true }
    defer { opening = false }
    let id = chat.id
    do {
      if conversation {
        let summary = try await client.changes(id, summary: true)
        working.latest = summary
        working.error = nil
        prune()
      }
      if viewing || !conversation {
        let full = try await client.changes(id)
        working.full = full
        working.latest = full
        working.error = nil
        prune()
      }
    } catch {
      if isCancellation(error) { return }
      working.error = errorMessage(error)
      // Without a summary, what the chat shows would be out of date.
      if conversation { working.latest = nil }
    }
    for other in others {
      do {
        let summary = try await client.changes(id, repository: other.repository, summary: true)
        update(other.repository) { $0.latest = summary }
        if viewing {
          let full = try await client.changes(id, repository: other.repository)
          update(other.repository) {
            $0.full = full
            $0.latest = full
            $0.error = nil
          }
        }
      } catch {
        if isCancellation(error) { return }
        update(other.repository) { $0.error = errorMessage(error) }
      }
    }
  }

  private func update(_ repository: RepoRef, _ change: (inout Read) -> Void) {
    guard let index = others.firstIndex(where: { $0.repository == repository }) else { return }
    change(&others[index].read)
  }

  /// Keeps the other repositories in step with what the first one's changes name.
  private func prune() {
    let named = (working.latest?.repositories ?? []).filter { !$0.working && $0.files > 0 }
    others = named.map { entry in
      others.first { $0.repository == entry.ref } ?? Other(repository: entry.ref, read: Read())
    }
  }

  /// What a publication or a step of the draft answered with.
  func take(_ response: ChangesResponse, repository: RepoRef?) {
    if let repository, others.contains(where: { $0.repository == repository }) {
      update(repository) {
        $0.full = response
        $0.latest = response
      }
    } else {
      working.full = response
      working.latest = response
      prune()
    }
  }

  /// The newest that is known of one repository. Nil is the one the chat is recorded in.
  func read(_ repository: RepoRef?) -> Read {
    others.first { $0.repository == repository }?.read ?? working
  }

  // MARK: Acting on a draft

  /// Where a repository's draft stands on its way out. Nil: there is none to publish here.
  func publishState(_ repository: RepoRef? = nil) -> PublishState? {
    let other = others.first { $0.repository == repository }
    guard let draft = other == nil ? draft : other?.read.latest?.draft,
      draft.publishable == true || draft.publication != nil
    else { return nil }
    let files = (other?.read ?? working).latest?.files ?? []
    return PublishState(draft: draft, hasChanges: !files.isEmpty)
  }

  /// Takes a step of a push. Its answer is how the draft then stands.
  func publish(_ input: PublicationActionInput, repository: RepoRef?) async throws {
    try await act(repository) { client, id in
      try await client.publication(id, input, repository: repository)
    }
  }

  /// Resumes partial work, or drops it.
  func step(_ input: DraftActionInput, repository: RepoRef?) async throws {
    try await act(repository) { client, id in
      try await client.draftAction(id, input, repository: repository)
    }
  }

  private func act(
    _ repository: RepoRef?,
    _ send: (APIClient, String) async throws -> ChangesResponse
  ) async throws {
    guard let chat, let client = chat.client, !acting.contains(repository) else { return }
    acting.insert(repository)
    defer {
      acting.remove(repository)
      reload()
    }
    take(try await send(client, chat.id), repository: repository)
  }

  // MARK: What it comes to

  private var conversation: Bool { chat?.task?.isConversation == true }

  /// Once it stops, the conversation ends with the files it changed.
  private var ended: Bool { chat?.loaded == true && chat?.task != nil && chat?.isLive == false }

  var latest: ChangesResponse? { working.latest }

  /// Each repository the chat changed. One without changes is only named while no other has any.
  var repositories: [ChangesResponse.Repository] {
    let changed = (latest?.repositories ?? []).filter { $0.files > 0 }
    return changed.isEmpty ? workingRepository.map { [$0] } ?? [] : changed
  }

  var workingRepository: ChangesResponse.Repository? {
    latest?.repositories?.first(where: \.working)
  }

  /// Without a choice, the first that has any changes.
  var shownOther: Other? {
    if let chosen = chat?.panel.repository { return others.first { $0.repository == chosen } }
    guard let place = workingRepository, place.files == 0 else { return nil }
    return others.first
  }

  /// What the panel shows: the diffs of one repository.
  var shown: Read { shownOther?.read ?? working }

  /// A sub-agent's work is taken over by the chat that started it.
  private var own: Bool { conversation && chat?.task?.agent == nil }

  /// The draft of the repository it is recorded in, where this chat can publish it.
  var draft: Draft? { own ? latest?.draft : nil }

  /// The drafts of all its repositories.
  var drafts: [(repository: RepoRef?, draft: Draft?)] {
    // The repository it is recorded in can have none while another one does.
    guard own else { return [] }
    return [(workingRepository?.ref, draft)]
      + others.map { ($0.repository, $0.read.latest?.draft) }
  }

  var publication: Publication? { latest?.draft?.publication }

  /// A push within a turn is a step of its work, and messages still reach the agent.
  var publishing: Bool { publication.map { $0.isWorking && $0.answer == nil } ?? false }

  /// Its result is open, and one publication at a time holds the whole chat.
  var locked: Bool {
    publishing || publication?.phase == "uncertain" || publication?.phase == "missing"
  }

  /// Exact text prepared by hand waits for the saved draft to be published.
  var prepared: Bool {
    guard let publication, let draft, draft.partial == nil,
      publication.revision == draft.current?.id
    else { return false }
    return publication.phase == "ready" || publication.phase == "blocked"
  }

  var counts: ChangeCounts? {
    latest.map { Diff.counts($0.draft?.allChanges ?? $0.files) }
  }

  /// There is something to show for the chat.
  var changed: Bool {
    latest?.draft?.published?.link != nil || chat?.hasSaved == true || (counts?.files ?? 0) > 0
  }

  /// What the repository it is recorded in is called, in a chat with several.
  var name: String? { (workingRepository?.repo).map(Self.shortName) }

  /// What a draft's repository is called, in a chat with several.
  func name(of draft: Draft) -> String? {
    others.first { $0.read.latest?.draft == draft }?.name ?? name
  }

  /// The files the conversation lists, by repository.
  var edited: [Edited] {
    guard ended || chat?.lastEdited != nil else { return [] }
    let own = Edited(
      repository: workingRepository?.ref, name: name, files: changed ? latest?.files ?? [] : [])
    let rest = others.map {
      Edited(repository: $0.repository, name: $0.name, files: $0.read.latest?.files ?? [])
    }
    return ([own] + rest).filter { !$0.files.isEmpty }
  }

  /// The requests it opened or pushed to. Those its drafts were published to are known before
  /// the list says so, and where no host is asked at all.
  func requests(listed: [ChatRequest]) -> [ChatRequest] {
    let listed = own ? listed : []
    let missing = drafts.compactMap { entry -> ChatRequest? in
      guard let draft = entry.draft, let published = draft.published, let link = published.link,
        !listed.contains(where: { $0.url == link.url })
      else { return nil }
      var title = published.request?.title
      if let text = title, text.hasPrefix("Draft: ") { title = String(text.dropFirst(7)) }
      return ChatRequest(
        chatId: draft.id, provider: draft.base.provider == "gitlab" ? "gitlab" : "github",
        repository: published.repository, number: link.number, title: title, url: link.url,
        state: nil, draft: false, checks: nil, additions: nil, deletions: nil, checkCounts: nil)
    }
    return missing + ChatRequest.byState(listed)
  }

  #if DEBUG
    /// Shows made-up changes, for photographing them without a chat that has any.
    func debugShow(_ sample: ChangesResponse) {
      fixed = true
      working = Read(latest: sample, full: sample)
    }
  #endif
}

extension ChatRequest {
  /// What still needs someone comes first. Within a state, the newest push does.
  static func byState(_ requests: [ChatRequest]) -> [ChatRequest] {
    let order = ["open", "merged", "closed"]
    func rank(_ request: ChatRequest) -> Int {
      request.state.flatMap(order.firstIndex) ?? order.count
    }
    return requests.enumerated().sorted {
      (rank($0.element), $0.offset) < (rank($1.element), $1.offset)
    }.map(\.element)
  }

  var isGitLab: Bool { provider == "gitlab" }
  /// "#12" or "!12".
  var name: String { (isGitLab ? "!" : "#") + String(number) }
  /// Its checks are still going, so it is worth asking again soon.
  var isChecking: Bool { state == "open" && (checks == "running" || checks == "pending") }
}
