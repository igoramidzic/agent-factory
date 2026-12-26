import SwiftUI

/// The list that picks a repository for a chat that has none yet. Open it in a popover, and
/// give what comes back to `chat.attach`:
///
///     .floating(isPresented: $open, id: "chat-repository", placement: .above(.leading)) {
///       ChatRepositoriesPicker { repo in
///         open = false
///         Task { await chat.attach(repo, discovery: nil, start: false) }
///       }
///     }
///
/// `ChatRepositoryAction` does all of that, with what the agent suggested beside it.
struct ChatRepositoriesPicker: View {
  let choose: (SelectedRepo) -> Void

  var body: some View { RepositoryPicker(choose: choose) }
}

/// Offers to give a chat without a repository one to work in, once the agent's answer says that
/// the request needs it. It takes no room otherwise, so it can stand under any chat's latest
/// answer. Follows the web app's `components/chat-repository-action.tsx`, and `ChatOutcome` for
/// when it shows.
struct ChatRepositoryAction: View {
  let chat: ChatModel
  /// The chat is being archived, or something else has to be over first.
  var disabled = false
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var open = false
  /// Picked by hand, in place of the agent's suggestions.
  @State private var selected: SelectedRepo?

  private var suggested: [RepositoryTarget]? {
    guard let task = chat.task, task.isConversation, chat.loaded, !chat.isLive, !chat.isSetup,
      task.agent == nil, task.repo == nil, task.chat?.repositories?.isEmpty == true,
      task.chat?.scopeVersion != nil, chat.activity.queuedMessages.isEmpty,
      task.status == "completed"
    else { return nil }
    return RepositoryTarget.suggested(by: chat.transition, turn: task.turns ?? 1)
  }

  var body: some View {
    if let suggested {
      let targets = selected.map { [RepositoryTarget(repo: $0)] } ?? suggested
      let busy = disabled || chat.sending != nil || chat.changes.locked || chat.attaching
      VStack(alignment: .leading, spacing: 8) {
        WrappingRow {
          ForEach(targets) { target in
            Button {
              Task {
                await chat.attach(
                  target.repo, discovery: target.discovery, start: target.start)
              }
            } label: {
              Label(title(target, among: targets), systemImage: "arrow.triangle.branch")
            }
            .buttonStyle(
              .app(target.start || selected != nil ? .primary : .outline, height: 30, fontSize: 13)
            )
            .disabled(busy)
          }
          Button {
            if !model.floating.closedByThisPress("chat-repository") { open.toggle() }
          } label: {
            HStack(spacing: 6) {
              if chat.attaching {
                Spinner(size: 12)
              } else {
                Image(systemName: "arrow.triangle.branch").font(.system(size: 12))
              }
              Text("Choose repository")
            }
          }
          .buttonStyle(.app(.outline, height: 30, fontSize: 13))
          .disabled(busy)
          .floating(isPresented: $open, id: "chat-repository", placement: .above(.leading)) {
            ChatRepositoriesPicker { repo in
              selected = repo
              chat.sendError = nil
              open = false
            }
          }
        }
        if !targets.isEmpty {
          Text("The working repository stays fixed for this chat.")
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .onChange(of: chat.task?.turns) { selected = nil }
    }
  }

  private func title(_ target: RepositoryTarget, among all: [RepositoryTarget]) -> String {
    let twin = all.contains { $0.id != target.id && $0.name == target.name }
    return "Work in " + target.name
      + (twin ? " (" + (target.discovery?.provider ?? "") + ")" : "")
      + (target.start ? " and continue" : "")
  }
}
