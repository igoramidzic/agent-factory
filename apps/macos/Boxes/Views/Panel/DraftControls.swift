import SwiftUI

/// What needs a decision before the draft can go on: a branch it cannot be pushed to, or
/// interrupted work. Follows the web app's `draft-controls.tsx`.
struct DraftControls: View {
  let chat: ChatModel
  let draft: Draft
  /// Whose draft it is. Nil is the repository the chat works in.
  let repository: RepoRef?
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var error: String?

  var body: some View {
    if draft.partial != nil || draft.branchIssue != nil || error != nil {
      VStack(alignment: .leading, spacing: 8) {
        if draft.branchIssue != nil {
          let moved = draft.headSha.map { "Branch moved to \($0.prefix(8))" }
          line(
            (moved ?? "Branch unavailable")
              + ". This draft stays on \(draft.base.sha.prefix(8)). Start a new chat to work on the latest head."
          )
        }
        if let partial = draft.partial {
          line(
            "Interrupted · These changes include partial work from turn \(partial.revision.turn). Resume keeps those edits."
          )
          if draft.editable != false {
            HStack(spacing: 4) {
              action("Resume partial work", "resume")
              action("Discard partial work", "drop")
            }
          }
        }
        if let error { line(error).foregroundStyle(palette.negative.color) }
      }
      .foregroundStyle(palette.foreground.color)
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
      .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
    }
  }

  private func line(_ text: String) -> some View {
    Text(text).font(.app(13)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
  }

  private func action(_ label: String, _ action: String) -> some View {
    Button(label) {
      model.panelDialog = .partial(PartialStep(label: label) { take(action) })
    }
    .buttonStyle(.app(.outline, height: 28, padding: 10, fontSize: 13))
    .disabled(
      chat.isLive || chat.changes.locked || chat.changes.acting.contains(repository))
  }

  private func take(_ action: String) {
    error = nil
    let input = DraftActionInput(
      requestId: UUID().uuidString.lowercased(), expectedRevision: draft.current?.id,
      expectedPartial: draft.partial?.revision.id, action: action)
    Task {
      do {
        try await chat.changes.step(input, repository: repository)
      } catch {
        self.error = errorMessage(error)
      }
    }
  }
}
