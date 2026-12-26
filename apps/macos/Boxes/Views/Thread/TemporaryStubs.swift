import SwiftUI

// Replaced by the parts built elsewhere once they are merged.

struct SentFiles: View {
  let files: MessageFiles
  var body: some View { EmptyView() }
}

struct EchoFiles: View {
  let files: [ChatFile]
  var body: some View { EmptyView() }
}

struct WorkInPicker: View {
  let choose: (SelectedRepo) -> Void
  var body: some View { EmptyView() }
}

struct PublishSuggestion: View {
  let chat: ChatModel
  var body: some View { EmptyView() }
}

struct PublishButton: View {
  let chat: ChatModel
  var repository: RepoRef?
  var kind: ButtonKind = .secondary
  var body: some View { EmptyView() }
}

extension ChatModel { var suggestedDraft: Draft? { nil } }

extension View {
  func suggestionShortcut(_ on: Bool, action: @escaping () -> Void) -> some View { self }
}

struct SuggestedStep<Primary: View>: View {
  var decline = "Not now"
  var declineHelp: String?
  var declining = false
  var dismissLabel = "Dismiss"
  var busy = false
  var disabled = false
  var onDecline: (() -> Void)?
  var onDismiss: (() -> Void)?
  @ViewBuilder var primary: () -> Primary
  var body: some View { primary() }
}
