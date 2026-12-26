import SwiftUI

struct SourcePanel: View {
  let chat: ChatModel
  let place: SourcePlace
  var body: some View { EmptyNote(title: place.citation.label) }
}
