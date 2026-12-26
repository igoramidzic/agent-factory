import SwiftUI

/// Someone's chat, read-only, for whoever has the link: what was asked and what was answered,
/// and nothing to act on. Follows the web app's `pages/shared-chat.tsx`.
struct SharedChatPage: View {
  let token: String
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var chat: SharedChat?
  @State private var missing = false
  @State private var error: String?

  var body: some View {
    VStack(spacing: 0) {
      PaneHeader(divider: chat != nil) {
        if let chat {
          VStack(alignment: .leading, spacing: 0) {
            Text(chat.title)
              .font(.app(15, .medium))
              .foregroundStyle(palette.foreground.color)
              .lineLimit(1)
              .help(chat.title)
            Text(
              "Shared by \(chat.chatId == nil ? chat.sharedBy : "you") · \(Format.day(chat.sharedAt)) · Read-only"
            )
            .font(.app(12))
            .foregroundStyle(palette.mutedForeground.color)
            .lineLimit(1)
          }
          Spacer(minLength: 12)
          if let id = chat.chatId {
            Button("Open your chat") { model.open(id) }
              .buttonStyle(.app(.outline, height: 28, fontSize: 13))
          }
        } else {
          Spacer()
        }
      }
      if let chat {
        ScrollView {
          VStack(alignment: .leading, spacing: 12) {
            ForEach(chat.messages) { SharedMessageRow(message: $0, sharedBy: chat.sharedBy) }
          }
          .frame(maxWidth: Layout.column, alignment: .leading)
          .padding(.horizontal, 24)
          .padding(.top, 16)
          .padding(.bottom, 32)
          .frame(maxWidth: .infinity)
        }
        .settled(width: model.pageWidth)
      } else if missing {
        EmptyNote(
          title: "This chat isn’t shared",
          detail:
            "Sharing was turned off, or the link is incomplete. Ask whoever sent it for a new one.",
          icon: "link"
        )
        .frame(maxHeight: .infinity)
      } else {
        VStack(alignment: .leading, spacing: 12) {
          if let error {
            Text(error).foregroundStyle(palette.negative.color)
            Button("Try again") { Task { await load() } }
              .buttonStyle(.app(.outline, height: 28, fontSize: 13))
          } else {
            Text("Loading chat…").foregroundStyle(palette.mutedForeground.color)
          }
        }
        .font(.app(13))
        .frame(maxWidth: Layout.column, maxHeight: .infinity, alignment: .topLeading)
        .padding(24)
      }
    }
    .background(palette.background.color, ignoresSafeAreaEdges: [])
    // It can be turned off at any time, so it is read anew each time it is opened.
    .task { await load() }
  }

  private func load() async {
    error = nil
    do {
      chat = try await model.client.sharedChat(token)
    } catch {
      if (error as? APIError)?.status == 404 {
        missing = true
      } else if !isCancellation(error) {
        self.error = errorMessage(error)
      }
    }
  }
}

private struct SharedMessageRow: View {
  let message: SharedMessage
  let sharedBy: String
  @Environment(\.palette) private var palette

  var body: some View {
    switch message.role {
    case "requester":
      let text = message.text ?? ""
      MessageBubble(name: sharedBy, at: message.at, copy: text.isEmpty ? nil : text) {
        VStack(alignment: .leading, spacing: 6) {
          if !text.isEmpty { RequestText(text: text) }
          if let files = message.files, files > 0 {
            Text(Format.count(files, "file") + " not shared")
              .font(.app(13))
              .foregroundStyle(palette.mutedForeground.color)
          }
        }
      }
    case "assistant":
      MarkdownView(text: message.text ?? "").equatable()
    default:
      Text("This ended without a finished answer.")
        .font(.app(13))
        .foregroundStyle(palette.mutedForeground.color)
    }
  }
}
