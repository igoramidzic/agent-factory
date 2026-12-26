import SwiftUI

struct SharedChatPage: View {
  let token: String
  var body: some View { PageShell(title: "Shared chat") { EmptyNote(title: "Shared chat") } }
}
