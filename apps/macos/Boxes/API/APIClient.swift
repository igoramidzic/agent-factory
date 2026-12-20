import Foundation

struct APIError: LocalizedError, Equatable {
  var status: Int
  var code: String?
  var message: String

  var errorDescription: String? { message }
  var isUnauthorized: Bool { status == 401 }
  /// A refusal that trying again will not change.
  var isFatal: Bool { (400..<500).contains(status) && status != 408 && status != 429 }
}

/// What to show for any failure.
func errorMessage(_ error: Error) -> String {
  if let api = error as? APIError { return api.message }
  if let url = error as? URLError {
    switch url.code {
    case .cannotConnectToHost, .cannotFindHost, .networkConnectionLost, .notConnectedToInternet,
      .timedOut:
      return "Could not reach the server."
    default:
      return url.localizedDescription
    }
  }
  return error.localizedDescription
}

/// The factory's HTTP API. A value type: make a new one when the server or token changes.
struct APIClient: Sendable {
  let baseURL: URL
  let token: String?

  static let pageSize = 50
  private static let eventPage = 500

  private static let session: URLSession = {
    let configuration = URLSessionConfiguration.default
    configuration.timeoutIntervalForRequest = 30
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.urlCache = nil
    return URLSession(configuration: configuration)
  }()

  /// Streams are quiet between pings, so the idle limit is the only timeout.
  static let streamSession: URLSession = {
    let configuration = URLSessionConfiguration.default
    configuration.timeoutIntervalForRequest = 45
    configuration.timeoutIntervalForResource = .infinity
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.urlCache = nil
    return URLSession(configuration: configuration)
  }()

  // MARK: Requests

  func request(
    _ method: String, _ path: String, query: [(String, String?)] = [], body: Data? = nil
  ) -> URLRequest {
    var components = URLComponents(
      url: baseURL.appendingPathComponent("v1" + path), resolvingAgainstBaseURL: false)!
    let items = query.compactMap { name, value in
      value.map { URLQueryItem(name: name, value: $0) }
    }
    if !items.isEmpty { components.queryItems = items }
    var request = URLRequest(url: components.url!)
    request.httpMethod = method
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if let token, !token.isEmpty {
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }
    if let body {
      request.httpBody = body
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    return request
  }

  static func failure(status: Int, data: Data) -> APIError {
    struct Envelope: Decodable {
      struct Body: Decodable {
        var code: String?
        var message: String?
      }
      var error: Body
    }
    if let body = try? JSONDecoder().decode(Envelope.self, from: data).error {
      return APIError(
        status: status, code: body.code,
        message: body.message ?? "The server answered \(status).")
    }
    return APIError(status: status, code: nil, message: "The server answered \(status).")
  }

  private func send(_ request: URLRequest) async throws -> Data {
    let (data, response) = try await Self.session.data(for: request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else { throw Self.failure(status: status, data: data) }
    return data
  }

  private func get<T: Decodable>(_ path: String, query: [(String, String?)] = []) async throws -> T
  {
    let data = try await send(request("GET", path, query: query))
    return try JSONDecoder().decode(T.self, from: data)
  }

  private func post<T: Decodable>(_ path: String, _ body: some Encodable) async throws -> T {
    let data = try await send(request("POST", path, body: try JSONEncoder().encode(body)))
    return try JSONDecoder().decode(T.self, from: data)
  }

  private struct EventsPage: Decodable {
    var events: [EventDto]
  }

  // MARK: Account

  func me() async throws -> MeResponse { try await get("/me") }

  func catalog() async throws -> CatalogResponse { try await get("/catalog") }

  func environments() async throws -> [WorkspaceEnvironment] { try await get("/environments") }

  /// Trades a GitLab access token for one of the factory's own.
  func gitlabLogin(token: String) async throws -> String {
    struct Body: Encodable { var token: String }
    struct Answer: Decodable { var token: String }
    let answer: Answer = try await post("/auth/gitlab", Body(token: token))
    return answer.token
  }

  func logout() async {
    _ = try? await send(request("POST", "/auth/logout", body: Data("{}".utf8)))
  }

  // MARK: Tasks

  func tasks(before: String? = nil) async throws -> TaskPage {
    try await get(
      "/tasks",
      query: [
        ("scope", "mine"),
        ("limit", String(Self.pageSize)),
        ("includeActive", before == nil ? "true" : nil),
        ("before", before),
      ])
  }

  func task(_ id: String) async throws -> TaskDto { try await get("/tasks/\(id)") }

  /// The whole history, a page at a time.
  func events(_ id: String, after: Int = 0) async throws -> [EventDto] {
    var all: [EventDto] = []
    var cursor = after
    while true {
      let page: EventsPage = try await get(
        "/tasks/\(id)/events",
        query: [("after", String(cursor)), ("limit", String(Self.eventPage))])
      all.append(contentsOf: page.events)
      guard page.events.count >= Self.eventPage, let last = page.events.last else { return all }
      cursor = last.seq
    }
  }

  func createConversation(_ input: ConversationInput) async throws -> TaskDto {
    try await post("/conversations", input)
  }

  func createTask(_ input: TaskInput) async throws -> TaskDto { try await post("/tasks", input) }

  func sendMessage(_ id: String, _ input: MessageInput) async throws {
    _ = try await send(
      request("POST", "/tasks/\(id)/messages", body: try JSONEncoder().encode(input)))
  }

  func queueAction(_ id: String, _ input: QueueActionInput) async throws {
    _ = try await send(
      request("POST", "/tasks/\(id)/messages/queue", body: try JSONEncoder().encode(input)))
  }

  func reply(_ id: String, _ input: ReplyInput) async throws {
    _ = try await send(
      request("POST", "/tasks/\(id)/reply", body: try JSONEncoder().encode(input)))
  }

  func cancel(_ id: String) async throws {
    _ = try await send(request("POST", "/tasks/\(id)/cancel", body: Data("{}".utf8)))
  }

  func archive(_ id: String, archived: Bool) async throws -> TaskDto {
    struct Body: Encodable { var archived: Bool }
    return try await post("/tasks/\(id)/archive", Body(archived: archived))
  }

  func delete(_ id: String) async throws {
    _ = try await send(request("DELETE", "/tasks/\(id)"))
  }

  func changes(_ id: String) async throws -> ChangesResponse {
    try await get("/tasks/\(id)/changes")
  }

  // MARK: Streams

  func taskUpdatesRequest() -> URLRequest {
    var request = request("GET", "/tasks/stream")
    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
    return request
  }

  func eventStreamRequest(_ id: String, after: Int) -> URLRequest {
    var request = request("GET", "/tasks/\(id)/events/stream", query: [("after", String(after))])
    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
    return request
  }
}
