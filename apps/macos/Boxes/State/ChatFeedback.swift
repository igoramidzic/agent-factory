import AppKit
import Foundation
import Observation

/// What the person thought of a chat and its responses, and when it is time to ask. Follows the
/// web app's `hooks/use-chat-feedback.ts` and `use-check-in.ts`.
@MainActor
@Observable
final class ChatFeedback {
  enum Rating: String, CaseIterable {
    case bad, fine, good
  }

  /// More to say about a rating that has been given already.
  struct Sharing: Equatable, Identifiable {
    var chat: String
    /// The event that ended the response. Nil: the chat so far.
    var seq: Int?
    var rating: Rating

    var id: String { "\(chat):\(seq ?? 0):\(rating.rawValue)" }
  }

  private(set) var given: [Feedback]?
  private(set) var saving = false
  /// The turn after which it was asked how the chat is going. Zero once that was put away.
  private(set) var asked: Int?

  @ObservationIgnored private weak var chat: ChatModel?
  @ObservationIgnored private var loading = false
  /// One at a time, so that a rating cannot arrive after the details that followed it.
  @ObservationIgnored private var last: Task<[Feedback], Error>?

  init(chat: ChatModel) { self.chat = chat }

  func rating(_ seq: Int?) -> Rating? {
    given?.first { $0.seq == seq }.flatMap { Rating(rawValue: $0.rating) }
  }

  func load() async {
    guard given == nil, !loading, let chat, let client = chat.client else { return }
    loading = true
    defer { loading = false }
    given = try? await client.chatFeedback(chat.id)
  }

  /// Rates a response or the chat, or takes that back. It shows at once, and goes again if it
  /// fails.
  func save(_ seq: Int?, _ rating: Rating?, reasons: [String] = [], details: String = "")
    async throws
  {
    guard let chat, let client = chat.client else { return }
    let id = chat.id
    let before = given ?? []
    var next = before.filter { $0.seq != seq }
    if let rating {
      next.append(Feedback(seq: seq, rating: rating.rawValue, reasons: reasons, details: details))
    }
    given = next
    saving = true
    defer { saving = false }
    let earlier = last
    let request = Task {
      _ = await earlier?.result
      return try await client.saveFeedback(
        id, seq: seq, rating: rating?.rawValue, reasons: reasons, details: details)
    }
    last = request
    do {
      let saved = try await request.value
      // What is still on its way shows already.
      if last == request { given = saved }
    } catch {
      // Only this one is taken back.
      given = (given ?? []).filter { $0.seq != seq } + before.filter { $0.seq == seq }
      throw error
    }
  }

  // MARK: Check-in

  private static let day: Double = 24 * 60 * 60

  /// Enough back and forth to have an opinion, or fewer turns that took a while. A chat picked
  /// up again long after its last answer is not a session any more.
  private var due: Bool {
    guard let chat, let task = chat.task, asked == nil, task.isConversation, task.agent == nil,
      !chat.isSetup, task.status == "completed", let finished = Format.date(task.finishedAt),
      Date().timeIntervalSince(finished) <= 60 * 60
    else { return false }
    let turns = task.turns ?? 0
    let worked = chat.items.reduce(0.0) { total, item in
      if case .message(let message) = item.kind { return total + (message.completion?.totalMs ?? 0) }
      return total
    }
    return turns >= 5 || (turns >= 2 && worked >= 20 * 60 * 1000)
  }

  /// Now and then asks how a longer chat is going, once an answer has been seen. A chat that has
  /// any feedback already is not asked about.
  func considerAsking(quiet: CheckInQuiet) async {
    guard due, !quiet.isOn else { return }
    try? await Task.sleep(for: .milliseconds(2500))
    // Asked behind other windows, it would be missed.
    while !Task.isCancelled, !NSApp.isActive { try? await Task.sleep(for: .seconds(1)) }
    guard !Task.isCancelled, due, chat?.draft.isEmpty == true else { return }
    await load()
    guard !Task.isCancelled, due, given?.isEmpty == true, !quiet.isOn, let task = chat?.task
    else { return }
    quiet.keep(for: 3 * Self.day)
    asked = task.turns ?? 1
  }

  /// The question goes with the next message.
  var asking: Bool {
    guard let asked, asked > 0, let task = chat?.task else { return false }
    return task.status == "completed" && (task.turns ?? 1) == asked
  }

  func rate(_ rating: Rating, quiet: CheckInQuiet) async throws {
    quiet.keep(for: 7 * Self.day)
    try await save(nil, rating)
  }

  func dismiss(quiet: CheckInQuiet) {
    // Saying thanks can be put away without having to say no.
    if given?.isEmpty != false { quiet.keep(for: 14 * Self.day) }
    asked = 0
  }

  #if DEBUG
    /// Asks right away, for photographing it.
    func debugAsk() { asked = chat?.task?.turns ?? 1 }
  #endif
}

/// How long nothing asks how a chat is going, in any chat of one person on one server.
struct CheckInQuiet {
  let key: String

  init(server: String, user: String) { key = "check-in-quiet.\(server).\(user)" }

  var isOn: Bool { Storage.defaults.double(forKey: key) > Date().timeIntervalSince1970 }

  func keep(for seconds: Double) {
    Storage.defaults.set(Date().timeIntervalSince1970 + seconds, forKey: key)
  }
}
