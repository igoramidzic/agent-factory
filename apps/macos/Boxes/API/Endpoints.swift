import Foundation

// Every route the app calls, in the order of `packages/client/src/client.ts`.

/// One of the repositories a chat holds, to read or act on. Nil means the one it works in.
typealias RepositoryChoice = RepoRef

private func path(_ parts: String...) -> String {
  let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_.~"))
  return parts.map { "/" + ($0.addingPercentEncoding(withAllowedCharacters: allowed) ?? $0) }
    .joined()
}

private func query(_ repository: RepositoryChoice?) -> [(String, String?)] {
  [("tla", repository?.tla), ("repo", repository?.repo)]
}

private struct Empty: Encodable {}

extension APIClient {
  // MARK: Account

  func me() async throws -> MeResponse { try await get("/me") }

  func catalog(
    discover: Bool = false, search: String? = nil, all: Bool = false, cursor: String? = nil
  ) async throws -> CatalogResponse {
    try await get(
      "/catalog",
      query: [
        ("discover", discover ? "gitlab" : nil), ("search", search), ("scope", all ? "all" : nil),
        ("cursor", cursor),
      ])
  }

  /// Trades a GitLab access token for one of the factory's own.
  func gitlabLogin(token: String) async throws -> String {
    struct Body: Encodable { var token: String }
    let answer: LoginAnswer = try await post("/auth/gitlab", Body(token: token))
    return answer.token
  }

  func gitlabOAuthConfig() async throws -> GitLabOAuthConfig { try await get("/auth/gitlab/oauth") }

  func gitlabOAuthLogin(_ input: OAuthLoginInput) async throws -> String {
    let answer: LoginAnswer = try await post("/auth/gitlab/oauth", input)
    return answer.token
  }

  func oidcConfig() async throws -> OidcConfig { try await get("/auth/oidc") }

  func oidcLogin(_ input: OAuthLoginInput) async throws -> String {
    let answer: LoginAnswer = try await post("/auth/oidc", input)
    return answer.token
  }

  func analystConfig() async throws -> OidcConfig { try await get("/me/codebase-analyst") }

  func connectAnalyst(_ input: OAuthLoginInput) async throws {
    let _: OkAnswer = try await post("/me/codebase-analyst", input)
  }

  func logout() async {
    _ = try? await send(request("POST", "/auth/logout", body: Data("{}".utf8)))
  }

  // MARK: Memory and skills

  func memories() async throws -> Memories { try await get("/me/memories") }

  func changeMemories(_ changes: MemoryChanges) async throws -> Memories {
    try await post("/me/memories", changes)
  }

  func setMemoryEnabled(_ enabled: Bool) async throws -> Memories {
    try await put("/me/memories/settings", ["enabled": enabled])
  }

  func clearMemories() async throws -> Memories { try await delete("/me/memories") }

  func askMemory(_ message: String, turns: [MemoryTurn]) async throws -> MemoryAnswer {
    struct Body: Encodable {
      var message: String
      var turns: [MemoryTurn]
    }
    return try await post("/me/memories/ask", Body(message: message, turns: turns))
  }

  func skills() async throws -> [SkillSummary] {
    struct Answer: Decodable { var skills: [SkillSummary] }
    let answer: Answer = try await get("/me/skills")
    return answer.skills
  }

  func skill(_ id: String) async throws -> Skill { try await get(path("me", "skills", id)) }

  func saveSkill(_ skill: SkillInput) async throws -> Skill { try await post("/me/skills", skill) }

  @discardableResult
  func deleteSkill(_ id: String) async throws -> Skill {
    try await delete(path("me", "skills", id))
  }

  func skillDrafts(_ task: String) async throws -> [SkillDraft] {
    try await get(path("tasks", task, "skill-drafts"))
  }

  // MARK: Plugins and Jira

  func plugins() async throws -> [PluginStatus] {
    struct Answer: Decodable { var plugins: [PluginStatus] }
    let answer: Answer = try await get("/plugins")
    return answer.plugins
  }

  func disconnectPlugin(_ id: String) async throws { try await remove(path("plugins", id)) }

  func connectGitLab(token: String) async throws {
    struct Body: Encodable { var token: String }
    let _: OkAnswer = try await post("/plugins/gitlab/connect", Body(token: token))
  }

  func connectGitLab(_ input: OAuthLoginInput) async throws {
    var input = input
    input.nonce = nil
    let _: OkAnswer = try await post("/plugins/gitlab/connect", input)
  }

  /// What a chat's agent proposed. Answers since 2026-12-26 hold the text themselves.
  func pluginActions(_ task: String) async throws -> [PluginAction] {
    try await get(path("tasks", task, "plugin-actions"))
  }

  func jiraBoard() async throws -> JiraBoard { try await get("/jira") }

  /// `change` is one of the shapes `jiraChangeSchema` takes.
  @discardableResult
  func changeJira(_ change: Payload) async throws -> Int {
    struct Answer: Decodable { var id: Int }
    let answer: Answer = try await post("/jira", change)
    return answer.id
  }

  // MARK: Projects and repositories

  func projects() async throws -> [Project] { try await get("/projects") }

  func saveProject(_ project: ProjectInput) async throws -> Project {
    try await post("/projects", project)
  }

  /// Its chats stay, without a project.
  func deleteProject(_ id: String, version: Int) async throws {
    try await remove(path("projects", id), query: [("version", String(version))])
  }

  func projectSuggestions(_ id: String) async throws -> ProjectSuggestions {
    try await get(path("projects", id, "suggestions"))
  }

  func dismissSuggestion(project: String, _ id: String) async throws {
    try await remove(path("projects", project, "suggestions", id))
  }

  func startSuggestion(project: String, _ id: String, _ input: StartSuggestionInput) async throws
    -> TaskDto
  {
    try await post(path("projects", project, "suggestions", id, "chat"), input)
  }

  func repositoryFiles(_ source: FileSource) async throws -> RepositoryFiles {
    try await get("/repository-files", query: source.query)
  }

  func setChatRepositories(_ id: String, _ input: ChatRepositoriesInput) async throws -> TaskDto {
    try await put(path("conversations", id, "repositories"), input)
  }

  func githubStatus() async throws -> GitHubStatus { try await get("/github") }

  func addGitHubRepository(_ slug: String) async throws -> RepoRef {
    try await put("/github/repos", ["slug": slug])
  }

  func gitlabStatus(search: String? = nil) async throws -> GitLabStatus {
    try await get("/gitlab", query: [("search", search)])
  }

  func setGitLabRepository(_ slug: String, added: Bool) async throws {
    struct Body: Encodable {
      var slug: String
      var added: Bool
    }
    let _: OkAnswer = try await put("/gitlab/repos", Body(slug: slug, added: added))
  }

  // MARK: Reviews

  func reviews(authored: Bool, page: Int = 1) async throws -> ReviewList {
    try await get(
      "/reviews", query: [("role", authored ? "authored" : "requested"), ("page", String(page))])
  }

  func openReview(url: String) async throws -> ReviewKey {
    try await post("/reviews/open", ["url": url])
  }

  func reviewDetail(_ key: ReviewKey, thread: String? = nil) async throws -> ReviewDetail {
    struct Body: Encodable {
      var project: Int
      var iid: Int
      var thread: String?
    }
    return try await post(
      "/reviews/detail", Body(project: key.project, iid: key.iid, thread: thread))
  }

  func reviewDiff(_ pin: ReviewPin) async throws -> ReviewDiff {
    try await post("/reviews/diff", pin)
  }

  func reviewDiscussions(_ pin: ReviewPin, page: Int) async throws -> DiscussionPage {
    struct Body: Encodable {
      var pin: ReviewPin
      var page: Int
    }
    return try await post("/reviews/discussions", Body(pin: pin, page: page))
  }

  func discussionAction(_ action: DiscussionActionInput) async throws -> DiscussionReceipt {
    try await post("/reviews/discussions/action", action)
  }

  func reviewTrace(_ pin: ReviewPin, _ ref: ReviewJobRef) async throws -> ReviewTrace {
    struct Body: Encodable {
      var pin: ReviewPin
      var ref: ReviewJobRef
    }
    return try await post("/reviews/trace", Body(pin: pin, ref: ref))
  }

  func fixReview(_ input: ReviewFixInput) async throws -> String {
    struct Answer: Decodable { var taskId: String }
    let answer: Answer = try await post("/reviews/fix", input)
    return answer.taskId
  }

  func askReview(_ input: ReviewQuestionInput) async throws -> String {
    struct Answer: Decodable { var taskId: String }
    let answer: Answer = try await post("/reviews/ask", input)
    return answer.taskId
  }

  // MARK: Tasks

  /// The first page also brings older chats that are still at work.
  func tasks(
    cursor: String? = nil, before: String? = nil, archived: Bool = false, search: String? = nil,
    activity: Bool = false, limit: Int = APIClient.pageSize
  ) async throws -> TaskPage {
    let first = cursor == nil && before == nil && !archived && search == nil
    return try await get(
      "/tasks",
      query: [
        ("limit", String(limit)),
        ("includeActive", first ? "true" : nil),
        ("includeActivity", activity ? "true" : nil),
        ("archived", archived ? "true" : nil),
        ("search", search),
        ("before", before),
        ("cursor", cursor),
      ])
  }

  func task(_ id: String) async throws -> TaskDto { try await get(path("tasks", id)) }

  /// The whole history, a page at a time.
  func events(_ id: String, after: Int = 0) async throws -> [EventDto] {
    struct Page: Decodable { var events: [EventDto] }
    let limit = 500
    var all: [EventDto] = []
    var cursor = after
    while true {
      let page: Page = try await get(
        path("tasks", id, "events"),
        query: [("after", String(cursor)), ("limit", String(limit))])
      all.append(contentsOf: page.events)
      guard page.events.count >= limit, let last = page.events.last else { return all }
      cursor = last.seq
    }
  }

  func createConversation(_ input: ConversationInput) async throws -> TaskDto {
    try await post("/conversations", input)
  }

  func sendMessage(_ id: String, _ input: MessageInput) async throws -> TaskDto {
    try await post(path("tasks", id, "messages"), input)
  }

  func queueAction(_ id: String, _ input: QueueActionInput) async throws -> TaskDto {
    try await post(path("tasks", id, "messages", "queue"), input)
  }

  func cancel(_ id: String) async throws -> TaskDto {
    try await post(path("tasks", id, "cancel"), Empty())
  }

  func archive(_ id: String, archived: Bool) async throws -> TaskDto {
    try await post(path("tasks", id, "archive"), ["archived": archived])
  }

  func rename(_ id: String, title: String) async throws -> TaskDto {
    try await post(path("tasks", id, "title"), ["title": title])
  }

  func deleteTask(_ id: String) async throws { try await remove(path("tasks", id)) }

  // MARK: What a chat holds

  func messageFiles(_ id: String, seq: Int) async throws -> [ChatFile] {
    try await get(path("tasks", id, "messages", String(seq), "files"))
  }

  func uploadChatFile(_ file: ChatFile) async throws -> ChatUpload {
    try await post("/chat-uploads", file)
  }

  func discardChatUpload(_ id: String) async throws { try await remove(path("chat-uploads", id)) }

  func documents(_ id: String) async throws -> [DocumentDto] {
    try await get(path("tasks", id, "documents"))
  }

  func document(_ id: String, _ document: String, version: Int? = nil) async throws
    -> DocumentContent
  {
    try await get(
      path("tasks", id, "documents", document), query: [("version", version.map(String.init))])
  }

  func changes(_ id: String, repository: RepositoryChoice? = nil, summary: Bool = false)
    async throws -> ChangesResponse
  {
    try await get(
      path("tasks", id, "changes"),
      query: query(repository) + [("summary", summary ? "true" : nil)])
  }

  /// The chat then works in the repository it publishes.
  func publication(
    _ id: String, _ action: PublicationActionInput, repository: RepositoryChoice? = nil
  ) async throws -> ChangesResponse {
    try await call(
      "POST", path("tasks", id, "publication"), query: query(repository), action, patience: 600)
  }

  func draftAction(_ id: String, _ action: DraftActionInput, repository: RepositoryChoice? = nil)
    async throws -> ChangesResponse
  {
    try await call(
      "POST", path("tasks", id, "draft"), query: query(repository), action, patience: 600)
  }

  /// The lines an answer cites, by the event it came with.
  func source(_ id: String, seq: Int, index: Int) async throws -> [String] {
    struct Answer: Decodable { var lines: [String] }
    let answer: Answer = try await get(
      path("tasks", id, "source"), query: [("seq", String(seq)), ("index", String(index))])
    return answer.lines
  }

  /// The pull and merge requests the caller's chats opened or pushed to, newest push first.
  func chatRequests() async throws -> [ChatRequest] {
    struct Answer: Decodable { var requests: [ChatRequest] }
    let answer: Answer = try await get("/chat-requests")
    return answer.requests
  }

  func requests(_ id: String, state: String, chatOnly: Bool, cursor: String? = nil) async throws
    -> RepositoryRequests
  {
    try await get(
      path("tasks", id, "requests"),
      query: [("state", state), ("scope", chatOnly ? "chat" : "repository"), ("cursor", cursor)])
  }

  func request(_ id: String, number: Int) async throws -> RepositoryRequestDetail {
    try await get(path("tasks", id, "requests", String(number)))
  }

  func sideChats(_ id: String, chat: String? = nil) async throws -> SideChatHistory {
    try await get(path("tasks", id, "side-chats"), query: [("chatId", chat)])
  }

  func askSideChat(_ id: String, _ question: SideQuestion) async throws -> SideTurn {
    try await call("POST", path("tasks", id, "side-chats"), question, patience: 600)
  }

  // MARK: Sharing and feedback

  func chatShare(_ id: String) async throws -> ChatShare {
    try await get(path("tasks", id, "share"))
  }

  func shareChat(_ id: String, through: Int) async throws -> ChatShare {
    try await put(path("tasks", id, "share"), ["through": through])
  }

  func stopSharingChat(_ id: String) async throws -> ChatShare {
    try await delete(path("tasks", id, "share"))
  }

  func sharedChat(_ token: String) async throws -> SharedChat {
    try await get(path("shared-chats", token))
  }

  func chatFeedback(_ id: String) async throws -> [Feedback] {
    let answer: FeedbackAnswer = try await get(path("tasks", id, "feedback"))
    return answer.feedback
  }

  /// Without a rating, what was said about the same thing before is removed.
  func saveFeedback(
    _ id: String, seq: Int?, rating: String?, reasons: [String] = [], details: String = ""
  ) async throws -> [Feedback] {
    let body: Payload = [
      "seq": seq.map { .number(Double($0)) } ?? .null,
      "rating": rating.map { .string($0) } ?? .null,
      "reasons": .array(reasons.map { .string($0) }),
      "details": .string(details),
    ]
    let answer: FeedbackAnswer = try await put(path("tasks", id, "feedback"), body)
    return answer.feedback
  }
}

private struct FeedbackAnswer: Decodable { var feedback: [Feedback] }
struct OkAnswer: Decodable { var ok: Bool }
private struct LoginAnswer: Decodable { var token: String }
