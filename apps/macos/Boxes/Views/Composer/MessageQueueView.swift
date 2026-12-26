import SwiftUI

/// Messages waiting for the current turn to end, on top of the message box. Follows the web app's
/// `message-queue.tsx`.
struct MessageQueueView: View {
  let messages: [QueuedMessage]
  /// Whether plan mode is on now. A message that switches it waits for the next turn.
  var planning = false
  /// Nothing can be done with them right now.
  let busy: Bool
  let steer: (Int) -> Void
  let remove: (Int) -> Void
  /// Without it, there is no menu.
  var edit: ((QueuedMessage) -> Void)?
  @Environment(\.palette) private var palette
  @State private var height: CGFloat = 32

  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        ForEach(messages) { message in row(message) }
      }
      .padding(.vertical, 4)
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
    }
    .frame(height: min(height, 128))
    .background(
      (palette.isDark ? palette.muted.mix(RGB(0, 0, 0), 0.12) : palette.card.mix(RGB(0, 0, 0), 0.03))
        .color, ignoresSafeAreaEdges: []
    )
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Queued messages")
  }

  private func row(_ message: QueuedMessage) -> some View {
    HStack(spacing: 8) {
      Image(systemName: "text.append")
        .font(.system(size: 12))
        .foregroundStyle(palette.mutedForeground.color)
        .accessibilityHidden(true)
      Text(message.text.replacingOccurrences(of: "\n", with: " "))
        .font(.app(14))
        .foregroundStyle(palette.foreground.color)
        .lineLimit(1)
        .truncationMode(.tail)
        .frame(maxWidth: .infinity, alignment: .leading)
        .help(message.text)
      HStack(spacing: 0) {
        if (message.planning ?? planning) == planning {
          Button {
            steer(message.seq)
          } label: {
            HStack(spacing: 5) {
              Image(systemName: "arrow.turn.down.right").font(.system(size: 11))
              Text("Steer")
            }
          }
          .buttonStyle(.app(.ghost, height: 26, padding: 8, fontSize: 13))
          .help("Send now")
          .accessibilityLabel("Steer with \(message.text)")
        }
        Button {
          remove(message.seq)
        } label: {
          Image(systemName: "xmark").font(.system(size: 10, weight: .medium))
        }
        .buttonStyle(.icon(size: 26))
        .help("Remove from queue")
        .accessibilityLabel("Remove from queue: \(message.text)")
        if let edit {
          MenuButton(id: "queued:\(message.seq)", placement: .above(.trailing)) {
            [.item("Edit message", icon: "pencil") { edit(message) }]
          } label: { _ in
            Image(systemName: "ellipsis").font(.system(size: 12, weight: .medium))
          }
          .buttonStyle(.icon(size: 26))
          .help("Message options")
          .accessibilityLabel("Message options: \(message.text)")
        }
      }
      .disabled(busy)
    }
    .padding(.leading, 12)
    .padding(.trailing, 6)
    .frame(height: 28)
  }
}
