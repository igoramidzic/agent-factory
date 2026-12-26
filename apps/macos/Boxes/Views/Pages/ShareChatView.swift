import SwiftUI

struct ShareChatView: View {
  /// The chat to share.
  let id: String
  @Environment(AppModel.self) private var model
  var body: some View {
    DialogShell(title: "Share chat", close: { model.sharing = nil }) {
    } footer: {
    }
  }
}
