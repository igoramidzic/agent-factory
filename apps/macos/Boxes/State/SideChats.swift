import AppKit
import Foundation
import Observation

/// Questions asked beside a chat, which its agent never sees. Each side chat has its own tab.
/// The chat owns them, so switching tabs or putting the panel away never discards a question in
/// progress. Follows `useSideChat` in the web app's `side-chat.tsx`.
@MainActor
@Observable
final class SideChats {
  private(set) var histories: [String: SideChatHistory] = [:]
  /// Why a side chat could not be read.
  private(set) var errors: [String: String] = [:]
  /// The question that is being answered. One at a time.
  private(set) var asking: SideQuestion?
  /// The turn on its way to the main chat.
  private(set) var forwarding: String?

  private var listed: [SideChatHistory.Chat]?
  private var drafts: [String: String] = [:]
  private var choices: [String: ModelSelection] = [:]
  /// The requests someone opened or put away themselves.
  private var reviews: [String: Bool] = [:]
  private var news: [String: SideNews] = [:]
  /// A question that failed out of sight. Only this app still has it to send again.
  private var failed: String?
  private var askProblem: (chat: String, text: String)?
  private var sendProblem: (chat: String, text: String)?

  /// The side chat on screen, if one is.
  @ObservationIgnored private var shown: String?
  /// The question that failed last, which keeps its ID when it is asked again.
  @ObservationIgnored private var unanswered: SideQuestion?
  @ObservationIgnored private weak var chat: ChatModel?

  init(chat: ChatModel) {
    self.chat = chat
    loadNews()
  }

  private func loadNews() {
    if let chat, let user = chat.userID { news = SideNews.of(chat.id, user: user) }
  }

  // MARK: Reading

  /// Every side chat of the task, the latest first.
  var chats: [SideChatHistory.Chat] {
    listed ?? histories.values.max { $0.chats.count < $1.chats.count }?.chats ?? []
  }

  /// To title the tabs, and to open the side chats again from a new tab.
  func loadList() async {
    guard let chat, let client = chat.client else { return }
    loadNews()
    if let answer = try? await client.sideChats(chat.id) { listed = answer.chats }
  }

  func load(_ id: String) async {
    guard let chat, let client = chat.client else { return }
    errors[id] = nil
    do {
      let answer = try await client.sideChats(chat.id, chat: id)
      // An answer can come while this is read, and it is then missing here.
      if answer.turns.count >= histories[id]?.turns.count ?? 0 { histories[id] = answer }
    } catch {
      if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
      if histories[id] == nil { errors[id] = errorMessage(error) }
    }
  }

  private func refresh() async {
    for id in histories.keys { await load(id) }
    await loadList()
  }

  func turns(_ id: String) -> [SideTurn] { histories[id]?.turns ?? [] }

  /// A side chat's name, or its first question while that is being answered.
  func title(_ id: String) -> String? {
    if let title = chats.first(where: { $0.id == id })?.title { return title }
    guard let asking, asking.chatId == id, asking.after == 0 else { return nil }
    return String(asking.question.prefix(100))
  }

  // MARK: News

  /// What a side chat's dot says, or nothing where there is nothing new.
  func state(_ id: String) -> ChatState {
    if asking?.chatId == id { return .working }
    if failed == id { return .newFailure }
    return news[id]?.state ?? .none
  }

  /// The state of the most pressing side chat, or of only those that none of the open tabs
  /// shows.
  func leadState(besides tabs: [String] = []) -> ChatState {
    var ids = Set(news.keys)
    if let asking { ids.insert(asking.chatId) }
    if let failed { ids.insert(failed) }
    return ChatState.pressing(ids.subtracting(tabs).map(state))
  }

  /// For the button that opens the panel. A first question that failed is listed nowhere once
  /// its tab is closed, so it says nothing there.
  func leadState(tabs: [String]) -> ChatState {
    let lost = failed.map { id in !tabs.contains(id) && !chats.contains { $0.id == id } } ?? false
    return leadState(besides: lost ? [failed].compactMap { $0 } : [])
  }

  /// A side chat came on screen, or nil when it left.
  func show(_ id: String?, instead old: String? = nil) {
    if id == nil, shown != old { return }
    shown = id
    look()
  }

  private func isRead(_ id: String) -> Bool { shown == id && NSApp.isActive }

  /// What is on screen has been seen, once the app is in front.
  func look() {
    guard let id = shown, isRead(id) else { return }
    if failed == id { failed = nil }
    if news[id] != nil { set(nil, for: id) }
  }

  private func set(_ value: SideNews?, for id: String) {
    news[id] = value
    if let chat, let user = chat.userID {
      SideNews.set(value, task: chat.id, chat: id, user: user)
    }
  }

  // MARK: Asking

  /// One thing at a time.
  var busy: Bool { asking != nil || forwarding != nil }

  func draft(_ id: String) -> String { drafts[id] ?? "" }
  func write(_ text: String, in id: String) { drafts[id] = text }

  func problem(_ id: String) -> String? {
    if let askProblem, askProblem.chat == id { return askProblem.text }
    if let sendProblem, sendProblem.chat == id { return sendProblem.text }
    return nil
  }

  /// The model the side chat runs with: what it was last asked with, or the main chat's.
  func model(_ id: String) -> String? {
    turns(id).last?.model ?? chat?.task?.model ?? histories[id]?.mainModel
  }

  func choice(_ id: String) -> ModelLadder.ChatChoice? {
    guard let models = histories[id]?.models else { return nil }
    return ModelLadder.chat(
      models, task: (model(id), turns(id).last?.effort ?? chat?.task?.effort), queued: [],
      draft: choices[id] ?? ModelSelection())
  }

  func choose(_ choice: ModelChoice, in id: String) {
    askProblem = nil
    unanswered = nil
    choices[id] = ModelSelection(choice)
  }

  func ask(_ id: String) {
    let question = draft(id).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !question.isEmpty, !busy, let history = histories[id], let chat, let client = chat.client
    else { return }
    let after = history.turns.count
    let again = unanswered.flatMap {
      $0.chatId == id && $0.question == question && $0.after == after ? $0.id : nil
    }
    let selection = choice(id)
    let input = SideQuestion(
      chatId: id, id: again ?? UUID().uuidString.lowercased(), after: after, question: question,
      model: selection?.model, effort: selection?.effort)
    askProblem = nil
    sendProblem = nil
    unanswered = nil
    if failed == id { failed = nil }
    asking = input
    // It goes on while the panel is closed, or another chat is read.
    Task {
      do {
        let turn = try await client.askSideChat(chat.id, input)
        asking = nil
        answered(turn, to: input)
      } catch {
        asking = nil
        unanswered = input
        askProblem = (id, errorMessage(error))
        if !isRead(id) { failed = id }
        await conflicted(error)
      }
    }
  }

  private func answered(_ turn: SideTurn, to input: SideQuestion) {
    let id = input.chatId
    if !isRead(id) { set(turn.kind == "request" ? .needsYou : .newResult, for: id) }
    drafts[id] = nil
    choices[id] = choices[id].map { ModelSelection(pinned: $0.pinned) }
    let entry =
      chats.first { $0.id == id }
      ?? SideChatHistory.Chat(id: id, title: String(input.question.prefix(100)))
    if var known = histories[id], known.turns.count == input.after {
      known.turns.append(turn)
      known.chats = [entry] + known.chats.filter { $0.id != id }
      histories[id] = known
    }
    if let known = listed, !known.contains(where: { $0.id == id }) { listed = [entry] + known }
    // A new chat's clearer name is ready with its first answer.
    if input.after == 0 { Task { await loadList() } }
  }

  /// Someone else asked or sent meanwhile, so what is here is old.
  private func conflicted(_ error: Error) async {
    if (error as? APIError)?.status == 409 { await refresh() }
  }

  // MARK: Asking the main chat

  /// The exact text that would be sent.
  nonisolated static func text(_ turn: SideTurn) -> String {
    turn.kind == "request" ? turn.text : turn.question
  }

  /// Whether a turn shows what it would ask of the main chat. The latest request does by itself.
  func reviewing(_ turn: SideTurn, in id: String) -> Bool {
    reviews[turn.id]
      ?? (turn.kind == "request" && turn.id == turns(id).last?.id
        && chat?.dismissed(.message, turn.id) == false)
  }

  func review(_ turn: SideTurn, _ show: Bool) {
    sendProblem = nil
    reviews[turn.id] = show
    if !show { chat?.dismiss(.message, turn.id) }
  }

  func forward(_ turn: SideTurn, in id: String) {
    guard !busy, let chat else { return }
    sendProblem = nil
    askProblem = nil
    forwarding = turn.id
    Task {
      do {
        try await chat.forward(id, requestId: turn.id, text: Self.text(turn))
        for key in histories.keys {
          if let at = histories[key]?.turns.firstIndex(where: { $0.id == turn.id }) {
            histories[key]?.turns[at].sent = true
          }
        }
        forwarding = nil
      } catch {
        forwarding = nil
        sendProblem = (id, errorMessage(error))
        await conflicted(error)
      }
    }
  }
}
