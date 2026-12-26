import Foundation
import Observation

/// Questions asked beside a chat, which its agent never sees. Each side chat has its own tab.
@MainActor
@Observable
final class SideChats {
  private(set) var chats: [SideChatHistory.Chat] = []

  @ObservationIgnored private weak var chat: ChatModel?

  init(chat: ChatModel) { self.chat = chat }

  func title(_ id: String) -> String? { chats.first { $0.id == id }?.title }

  func state(_ id: String) -> ChatState { .none }

  /// The state of the most pressing side chat that none of the open tabs shows.
  func leadState(besides tabs: [String]) -> ChatState {
    ChatState.pressing(chats.filter { !tabs.contains($0.id) }.map { state($0.id) })
  }
}
