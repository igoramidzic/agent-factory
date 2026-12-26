import SwiftUI

/// A plan in the conversation, which opens beside it. Follows `PlanLine` in the web app's
/// `plan.tsx`.
struct PlanLine: View {
  let plan: Plan
  let seq: Int
  @Environment(AppModel.self) private var model
  /// Missing where there is no panel to read one in, such as a shared chat.
  @Environment(ChatModel.self) private var chat: ChatModel?
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if chat != nil {
        Button {
          model.openPlan(seq)
        } label: {
          HStack(spacing: 6) {
            label
            Image(systemName: "chevron.right")
              .font(.system(size: 10, weight: .medium))
              .accessibilityHidden(true)
          }
          .foregroundStyle((hovering ? palette.foreground : palette.mutedForeground).color)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .pointerStyle(.link)
        .onHover { hovering = $0 }
        .help(plan.title)
      } else {
        label.foregroundStyle(palette.mutedForeground.color)
      }
      if chat?.waitingPlan?.seq == seq {
        HStack(spacing: 8) {
          Circle()
            .fill((palette.isDark ? palette.warning : RGB(hex: 0xf0b100)).color)
            .frame(width: 7, height: 7)
            .accessibilityHidden(true)
          Text("Needs your input")
            .font(.app(12, .medium))
            .foregroundStyle(palette.warning.color)
        }
        .padding(.vertical, 4)
      }
    }
  }

  private var label: some View {
    Text("Proposed plan “\(plan.title)”")
      .font(.app(14))
      .lineLimit(1)
      .padding(.vertical, 4)
  }
}
