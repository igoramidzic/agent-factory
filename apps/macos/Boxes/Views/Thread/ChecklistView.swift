import SwiftUI

/// The steps the agent set out to take in a turn, checked off as it goes. Follows the web app's
/// `components/checklist.tsx`.
struct ChecklistView: View {
  enum Progress {
    case working
    /// The turn goes on, but nothing moves right now.
    case paused
    /// What is open stays open.
    case over
  }

  let checklist: Checklist
  let progress: Progress
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let intro = checklist.intro {
        Text(intro).foregroundStyle(palette.foreground.color).padding(.bottom, 2)
      }
      ForEach(Array(checklist.steps.enumerated()), id: \.offset) { index, step in
        let current = progress != .over && index == checklist.done
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          mark(index, current: current)
            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
          Text(step).fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle((current ? palette.foreground : palette.mutedForeground).color)
        .accessibilityElement(children: .combine)
        .accessibilityValue(
          index < checklist.done
            ? "Done" : current ? "In progress" : progress == .over ? "Not finished" : "Not started")
      }
    }
    .font(.app(15))
    .lineSpacing(4)
    .textSelection(.enabled)
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
    .animation(.panel, value: checklist)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Checklist")
  }

  @ViewBuilder
  private func mark(_ index: Int, current: Bool) -> some View {
    if index < checklist.done {
      Image(systemName: "checkmark.circle.fill")
        .symbolRenderingMode(.palette)
        .foregroundStyle(palette.background.color, palette.mutedForeground.color)
        .font(.system(size: 14))
        .frame(width: 16, height: 16)
    } else if current && progress == .working {
      CurrentStepMark(size: 16)
    } else {
      Image(systemName: current ? "circle" : "circle.dashed")
        .font(.system(size: 14))
        .opacity(current ? 1 : 0.7)
        .frame(width: 16, height: 16)
    }
  }
}
