import SwiftUI

/// A plan beside the chat, as a page to read. Follows `PlanPanel` in the web app's `plan.tsx`.
struct PlanPanel: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    // Its tab is only there while the chat has one.
    if let latest = chat.plans.last {
      let shown = chat.plans.first { $0.seq == chat.panel.plan } ?? latest
      let text = shown.plan.markdown
      VStack(spacing: 0) {
        HStack(spacing: 8) {
          Text(state(of: shown, latest: latest))
            .font(.app(12))
            .foregroundStyle(palette.mutedForeground.color)
            .lineLimit(1)
          if shown != latest {
            Button("Show latest") { chat.panel.plan = nil }
              .buttonStyle(.app(.ghost, height: 28, padding: 8, fontSize: 13))
          }
          Spacer(minLength: 0)
          Button {
            CopiedMarkdown.copy(text)
            model.toast("Plan copied")
          } label: {
            Image(systemName: "doc.on.doc")
              .font(.system(size: 12, weight: .medium))
              .foregroundStyle(palette.mutedForeground.color)
          }
          .buttonStyle(.icon(size: 28))
          .help("Copy plan")
          .accessibilityLabel("Copy plan")
        }
        .padding(.leading, 12)
        .padding(.trailing, 8)
        .frame(height: 40)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.input.color).frame(height: 1) }
        DocumentPage(content: text).id(shown.seq)
      }
      .accessibilityElement(children: .contain)
      .accessibilityLabel(shown.plan.title)
    }
  }

  private func state(of plan: ProposedPlan, latest: ProposedPlan) -> String {
    if plan.seq == chat.waitingPlan?.seq { return "Ready for review" }
    if plan.approved { return "Accepted" }
    return plan == latest ? "Not accepted" : "Earlier plan"
  }
}
