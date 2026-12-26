import SwiftUI

struct SideChatPanel: View {
  let chat: ChatModel
  /// The side chat's ID, also before its first question.
  let id: String
  var body: some View { EmptyNote(title: "Side chat") }
}
