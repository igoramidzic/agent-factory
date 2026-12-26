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

/// Lays its parts out in rows, going on to the next where one is full.
private struct WrappingRow: SwiftUI.Layout {
  private let spacing: CGFloat = 8

  func sizeThatFits(proposal: ProposedViewSize, subviews: LayoutSubviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? .infinity
    let places = places(in: width, subviews)
    return CGSize(
      width: proposal.width ?? places.map(\.maxX).max() ?? 0, height: places.map(\.maxY).max() ?? 0)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: LayoutSubviews, cache: inout ()
  ) {
    for (view, place) in zip(subviews, places(in: bounds.width, subviews)) {
      view.place(
        at: CGPoint(x: bounds.minX + place.minX, y: bounds.minY + place.minY),
        proposal: ProposedViewSize(place.size))
    }
  }

  private func places(in width: CGFloat, _ subviews: LayoutSubviews) -> [CGRect] {
    var x: CGFloat = 0
    var y: CGFloat = 0
    var row: CGFloat = 0
    return subviews.map { view in
      let ideal = view.sizeThatFits(.unspecified)
      let size = CGSize(width: min(ideal.width, width), height: ideal.height)
      if x > 0, x + size.width > width {
        x = 0
        y += row + spacing
        row = 0
      }
      defer {
        x += size.width + spacing
        row = max(row, size.height)
      }
      return CGRect(origin: CGPoint(x: x, y: y), size: size)
    }
  }
}
