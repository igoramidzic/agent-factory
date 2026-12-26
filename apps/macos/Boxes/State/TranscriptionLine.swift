import Foundation

/// The connection that turns speech into text as it is said. Follows the web app's
/// `packages/client/src/transcription.ts`.
@MainActor
final class TranscriptionLine: NSObject {
  /// `limit`: it had reached its longest. `late`: the last words did not come back in time.
  enum Cut: String, Decodable {
    case limit
    case late
  }

  struct Handlers {
    /// Everything dictated so far, replacing what came before.
    var onText: (String) -> Void
    /// The final text. The cut says why some of what was said may be missing from it.
    var onDone: (String, Cut?) -> Void
    /// Dictation cannot go on. The last text is all there will be.
    var onError: (String) -> Void
  }

  private struct Event: Decodable {
    var type: String
    var text: String?
    var cut: Cut?
    var message: String?
  }

  static let lost = "The connection for dictation was lost. Try again."
  /// Longer than the server's own limit for the last words.
  private static let finish = Duration.seconds(12)

  private var handlers: Handlers?
  private var socket: URLSessionWebSocketTask?
  private var session: URLSession?
  private var timer: Task<Void, Never>?
  private var stopped = false

  init(_ client: APIClient, sources: [(source: FileSource, prefix: String)], handlers: Handlers) {
    self.handlers = handlers
    super.init()
    guard let url = client.request("GET", "/transcription").url,
      var address = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return }
    address.scheme = address.scheme == "https" ? "wss" : "ws"
    guard let target = address.url else { return }
    // A socket cannot send the usual header, so the token goes along as a protocol.
    var protocols = ["af.transcription.v1"]
    if let token = client.token, !token.isEmpty { protocols.append("af.token." + token) }
    let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)
    let socket = session.webSocketTask(with: target, protocols: protocols)
    self.session = session
    self.socket = socket
    wait(.seconds(10), "Could not connect for dictation. Try again.")
    socket.resume()
    listen(socket)
    if !sources.isEmpty {
      let files = sources.map { source, prefix in
        JSONValue.object(["query": .object(source.json), "prefix": .string(prefix)])
      }
      command(["type": .string("files"), "sources": .array(files)])
    }
  }

  /// Mono PCM16 at the catalog's rate. The system keeps it until the connection opens.
  func send(_ audio: Data) {
    if !stopped, handlers != nil { socket?.send(.data(audio)) { _ in } }
  }

  /// No more audio. The final text follows.
  func stop() {
    guard !stopped, handlers != nil else { return }
    stopped = true
    command(["type": .string("stop")])
    wait(Self.finish, Self.lost)
  }

  /// Hangs up. No handler is called again.
  func cancel() {
    handlers = nil
    timer?.cancel()
    socket?.cancel(with: .normalClosure, reason: nil)
    session?.finishTasksAndInvalidate()
    socket = nil
    session = nil
  }

  private func command(_ value: [String: JSONValue]) {
    guard let data = try? JSONEncoder().encode(value) else { return }
    socket?.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
  }

  private func wait(_ time: Duration, _ message: String) {
    timer?.cancel()
    timer = Task { [weak self] in
      try? await Task.sleep(for: time)
      if !Task.isCancelled { self?.fail(message) }
    }
  }

  private func fail(_ message: String) {
    guard let handlers else { return }
    cancel()
    handlers.onError(message)
  }

  private func listen(_ socket: URLSessionWebSocketTask) {
    Task { [weak self] in
      while let self, self.socket === socket {
        guard let message = try? await socket.receive() else {
          return self.socket === socket ? self.fail(Self.lost) : ()
        }
        guard self.socket === socket else { return }
        self.take(message)
      }
    }
  }

  private func take(_ message: URLSessionWebSocketTask.Message) {
    let data: Data =
      switch message {
      case .data(let data): data
      case .string(let text): Data(text.utf8)
      @unknown default: Data()
      }
    guard let event = try? JSONDecoder().decode(Event.self, from: data), let handlers else {
      return fail(Self.lost)
    }
    switch event.type {
    case "text": handlers.onText(event.text ?? "")
    case "done":
      cancel()
      handlers.onDone(event.text ?? "", event.cut)
    case "error": fail(event.message ?? Self.lost)
    default: fail(Self.lost)
    }
  }
}

extension TranscriptionLine: URLSessionWebSocketDelegate {
  nonisolated func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    MainActor.assumeIsolated { if !stopped { timer?.cancel() } }
  }
}
