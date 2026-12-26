import Foundation

/// An answer nobody has looked at yet, or a request that waits to be confirmed. Kept on this
/// Mac, so an answer that comes after leaving the chat is still news. Follows the web app's
/// `lib/side-news.ts`.
enum SideNews: String, Codable {
  case newResult = "new-result"
  case needsYou = "needs-you"

  var state: ChatState { self == .newResult ? .newResult : .needsYou }

  private struct Entry: Codable {
    var taskId: String
    var chatId: String
    var news: SideNews
  }

  private static let kept = 200
  private static func key(_ user: String) -> String { "side-news.\(user)" }

  private static func read(_ user: String) -> [Entry] {
    Storage.load([Entry].self, key(user)) ?? []
  }

  /// What is new in each of a chat's side chats, by the side chat's ID.
  static func of(_ task: String, user: String) -> [String: SideNews] {
    Dictionary(
      read(user).filter { $0.taskId == task }.map { ($0.chatId, $0.news) },
      uniquingKeysWith: { first, _ in first })
  }

  /// Without `news`, it has been looked at.
  static func set(_ news: SideNews?, task: String, chat: String, user: String) {
    var entries = read(user).filter { $0.chatId != chat }
    if let news { entries.insert(Entry(taskId: task, chatId: chat, news: news), at: 0) }
    Storage.save(Array(entries.prefix(kept)), key(user))
  }
}
