import SwiftUI

/// Makes a chat private, or readable by anyone signed in who has its link. Follows the web
/// app's `components/share-chat.tsx`.
struct ShareChatView: View {
  /// The chat to share.
  let id: String
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var state: ChatShare?
  @State private var loadError: String?
  @State private var error: String?
  @State private var changing = false

  var body: some View {
    DialogShell(title: "Share chat", width: 448, close: { model.sharing = nil }) {
      VStack(alignment: .leading, spacing: 16) {
        if let state {
          sharing(state)
        } else if let loadError {
          HStack(spacing: 12) {
            Text(loadError).foregroundStyle(palette.negative.color)
              .frame(maxWidth: .infinity, alignment: .leading)
            Button("Try again") { Task { await load() } }
              .buttonStyle(.app(.outline, height: 28, fontSize: 13))
          }
        } else {
          Text("Loading…").foregroundStyle(palette.mutedForeground.color)
        }
      }
      .font(.app(13))
      .frame(maxWidth: .infinity, alignment: .leading)
    } footer: {
    }
    .task { await load() }
  }

  @ViewBuilder
  private func sharing(_ state: ChatShare) -> some View {
    let shared = state.share != nil
    let unavailable = state.share == nil && state.preview == nil
    VStack(spacing: 4) {
      access(
        "Private", "Only you have access", icon: "checkmark.shield", chosen: !shared
      ) { change(nil) }
      access(
        "Public",
        unavailable
          ? "Available after the first answer" : "Anyone signed in with the link can view",
        icon: "arrow.up.right.square", chosen: shared, disabled: unavailable
      ) { if let through = state.preview?.through { change(through) } }
    }
    .disabled(changing)
    if let share = state.share {
      let link = model.serverURL + "/s/" + share.token
      HStack(alignment: .top, spacing: 12) {
        Image(systemName: "exclamationmark.triangle")
          .font(.system(size: 13))
          .foregroundStyle(palette.warning.color)
        Text(
          "Your messages and the answers so far are visible. They can include code from repositories the reader can’t open."
        )
        .foregroundStyle(palette.foreground.color)
        .fixedSize(horizontal: false, vertical: true)
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(palette.warning.color.opacity(0.1), ignoresSafeAreaEdges: [])
      HStack(spacing: 8) {
        Text(link)
          .lineLimit(1)
          .truncationMode(.tail)
          .textSelection(.enabled)
          .foregroundStyle(palette.foreground.color)
          .frame(maxWidth: .infinity, alignment: .leading)
        Button("Copy link") { model.copy(link, message: "Link copied") }
          .buttonStyle(.app(.primary, height: 26, padding: 8, fontSize: 13))
      }
      .padding(.leading, 10)
      .padding(.trailing, 5)
      .frame(height: 36)
      .background(palette.muted.color, ignoresSafeAreaEdges: [])
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Link to the shared chat")
      if share.outdated, let through = state.preview?.through {
        HStack(spacing: 12) {
          Text("The chat has changed since you shared it.")
            .foregroundStyle(palette.mutedForeground.color)
            .frame(maxWidth: .infinity, alignment: .leading)
          Button("Update shared copy") { change(through) }
            .buttonStyle(.app(.outline, height: 28, fontSize: 13))
            .disabled(changing)
        }
      }
    }
    if let error {
      Text(error)
        .foregroundStyle(palette.negative.color)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private func access(
    _ label: String, _ hint: String, icon: String, chosen: Bool, disabled: Bool = false,
    choose: @escaping () -> Void
  ) -> some View {
    Button {
      if !chosen { choose() }
    } label: {
      HStack(spacing: 12) {
        Image(systemName: icon).font(.system(size: 14)).frame(width: 16)
        VStack(alignment: .leading, spacing: 0) {
          Text(label).font(.app(14, .medium))
          Text(hint).foregroundStyle(palette.mutedForeground.color)
        }
        Spacer(minLength: 0)
        if chosen { Image(systemName: "checkmark").font(.system(size: 12, weight: .medium)) }
      }
      .foregroundStyle(palette.foreground.color)
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(chosen ? palette.accent.color : .clear, ignoresSafeAreaEdges: [])
      .rowHighlight()
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(disabled)
    .accessibilityAddTraits(chosen ? .isSelected : [])
  }

  private func load() async {
    loadError = nil
    do { state = try await model.client.chatShare(id) } catch {
      if !isCancellation(error) { loadError = errorMessage(error) }
    }
  }

  /// Shares the chat up to one of its events, or stops sharing it.
  private func change(_ through: Int?) {
    guard !changing else { return }
    changing = true
    error = nil
    Task {
      do {
        state =
          if let through { try await model.client.shareChat(id, through: through) } else {
            try await model.client.stopSharingChat(id)
          }
      } catch {
        self.error = errorMessage(error)
      }
      changing = false
    }
  }
}
