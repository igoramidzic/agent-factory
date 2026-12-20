import Foundation

/// A long-lived server-sent event stream that reconnects on its own.
enum EventStream {
  /// Follows a stream until the task is cancelled or the server refuses it.
  ///
  /// - Parameters:
  ///   - request: Built again before every attempt, so a reconnect can resume from the last
  ///     event seen.
  ///   - decode: Runs off the main actor, once per `data:` line.
  ///   - onOpen: Called each time the stream connects.
  ///   - onMessage: Called on the main actor for each decoded message.
  static func follow<Message: Sendable>(
    request: @escaping @MainActor () -> URLRequest,
    decode: @escaping @Sendable (Data) -> Message?,
    onOpen: @escaping @MainActor () -> Void = {},
    onMessage: @escaping @MainActor (Message) -> Void
  ) async throws {
    var delay: UInt64 = 500
    while !Task.isCancelled {
      do {
        let (bytes, response) = try await APIClient.streamSession.bytes(for: await request())
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
          var body = Data()
          for try await byte in bytes {
            body.append(byte)
            if body.count > 16_384 { break }
          }
          throw APIClient.failure(status: status, data: body)
        }
        await onOpen()
        delay = 500
        // Every message is one line of JSON, so a `data:` line is a whole event. Comments
        // keep the connection warm and reset the idle timeout by arriving at all.
        for try await line in bytes.lines {
          guard line.hasPrefix("data:") else { continue }
          let text = line.dropFirst(5).drop { $0 == " " }
          if let message = decode(Data(text.utf8)) { await onMessage(message) }
        }
      } catch let error as APIError where error.isFatal {
        throw error
      } catch is CancellationError {
        return
      } catch {
        if Task.isCancelled { return }
      }
      try? await Task.sleep(nanoseconds: delay * 1_000_000)
      delay = min(delay * 2, 10_000)
    }
  }
}
