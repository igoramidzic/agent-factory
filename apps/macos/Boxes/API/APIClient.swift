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

/// A read that was given up on is no failure to tell anyone about.
func isCancellation(_ error: Error) -> Bool {
  error is CancellationError || (error as? URLError)?.code == .cancelled
}

/// An ID for something made here, written as the server writes its own.
func newID() -> String { UUID().uuidString.lowercased() }

/// The factory's HTTP API. A value type: make a new one when the server or token changes.
struct APIClient: Sendable {
  let baseURL: URL
  let token: String?

  static let pageSize = 50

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

  /// `path` is already percent-encoded.
  func request(
    _ method: String, _ path: String, query: [(String, String?)] = [], body: Data? = nil
  ) -> URLRequest {
    var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
    var root = components.percentEncodedPath
    while root.hasSuffix("/") { root.removeLast() }
    components.percentEncodedPath = root + "/v1" + path
    let items = query.compactMap { name, value in
      value.map { URLQueryItem(name: name, value: $0) }
    }
    if !items.isEmpty {
      components.queryItems = items
      // A plus sign stands for a space in a query, and cursors can hold one.
      components.percentEncodedQuery = components.percentEncodedQuery?
        .replacingOccurrences(of: "+", with: "%2B")
    }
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

  @discardableResult
  func send(_ request: URLRequest) async throws -> Data {
    let (data, response) = try await Self.session.data(for: request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else { throw Self.failure(status: status, data: data) }
    return data
  }

  func get<T: Decodable>(_ path: String, query: [(String, String?)] = []) async throws -> T {
    try Self.decode(try await send(request("GET", path, query: query)))
  }

  /// POST, PUT and PATCH send a JSON body and answer with one. `patience` is for a call that an
  /// agent works on before it answers.
  func call<T: Decodable>(
    _ method: String, _ path: String, query: [(String, String?)] = [], _ body: some Encodable,
    patience: TimeInterval? = nil
  ) async throws -> T {
    var request = request(method, path, query: query, body: try JSONEncoder().encode(body))
    if let patience { request.timeoutInterval = patience }
    return try Self.decode(try await send(request))
  }

  func post<T: Decodable>(_ path: String, _ body: some Encodable) async throws -> T {
    try await call("POST", path, body)
  }

  func put<T: Decodable>(_ path: String, _ body: some Encodable) async throws -> T {
    try await call("PUT", path, body)
  }

  func delete<T: Decodable>(_ path: String, query: [(String, String?)] = []) async throws -> T {
    try Self.decode(try await send(request("DELETE", path, query: query)))
  }

  /// For a call whose answer says nothing beyond that it worked.
  func remove(_ path: String, query: [(String, String?)] = []) async throws {
    try await send(request("DELETE", path, query: query))
  }

  private static func decode<T: Decodable>(_ data: Data) throws -> T {
    do {
      return try JSONDecoder().decode(T.self, from: data)
    } catch {
      throw APIError(
        status: 200, code: "invalid_response",
        message: "The server sent an answer this version of the app cannot read.")
    }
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
