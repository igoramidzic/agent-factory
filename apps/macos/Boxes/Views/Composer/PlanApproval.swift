import AppKit
import SwiftUI

/// Says under the message box that plan mode is on, and turns it off.
struct PlanModeButton: View {
  let off: () -> Void
  @Environment(\.palette) private var palette
  @State private var hovering = false

  var body: some View {
    Button(action: off) {
      HStack(spacing: 6) {
        Text("Plan")
        Image(systemName: "xmark").font(.system(size: 9, weight: .medium))
      }
      .font(.app(12))
      .foregroundStyle(palette.foreground.color)
      .padding(.horizontal, 8)
      .frame(height: 28)
      .background(palette.tint(hovering ? 0.1 : 0.05), ignoresSafeAreaEdges: [])
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .help("Plan mode is on: nothing changes until you accept a plan. Click to turn it off.")
    .accessibilityAddTraits(.isSelected)
  }
}

/// Stands in place of the message box while a plan waits: go ahead with it, turn it down or say
/// what should change. What was typed before it came is kept, and is where a change starts from.
/// Follows `PlanApproval` in the web app's `plan.tsx`.
struct PlanApproval<Revision: View>: View {
  let chat: ChatModel
  let plan: ProposedPlan
  /// Nothing can be said now.
  let busy: Bool
  let send: () -> Void
  /// The box to say in what should change. It is given what Escape does there, and whether an
  /// answer is on its way.
  @ViewBuilder let revision: (_ back: @escaping () -> Void, _ waits: Bool) -> Revision

  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var revising: Bool
  @State private var width: CGFloat = 600

  private enum Answer { case accept, reject, revise }

  init(
    chat: ChatModel, plan: ProposedPlan, busy: Bool, send: @escaping () -> Void,
    @ViewBuilder revision: @escaping (_ back: @escaping () -> Void, _ waits: Bool) -> Revision
  ) {
    self.chat = chat
    self.plan = plan
    self.busy = busy
    self.send = send
    self.revision = revision
    // Something is being typed in the message box as the card takes its place.
    let typing = NSApp?.keyWindow?.firstResponder is MessageTextView
    _revising = State(initialValue: typing && !chat.draft.isEmpty)
  }

  /// The answer on its way.
  private var sending: Answer? {
    chat.sending.map { $0.approvesPlan != nil ? .accept : $0.suggested ? .reject : .revise }
  }

  private var waits: Bool { busy || chat.sending != nil }

  private var ready: Bool {
    chat.canSend && (!FileReading.isBlank(chat.draft) || !chat.files.isEmpty)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      heading
      VStack(alignment: .leading, spacing: 10) {
        if revising {
          revision({ revising = false }, waits)
          row {
            answer("Back", .secondary) { revising = false }
            answer("Revise", .primary, .revise, disabled: !ready, action: send)
              .help(ready ? "" : "Say what should change.")
          }
        } else {
          row {
            answer("Reject", .secondary, .reject) { say(Plans.reject) }
            answer("Revise…", .secondary) { revising = true }
              .help("Say what should change (Esc)")
            answer("Accept", .primary, .accept, action: accept)
              .help("Turn off plan mode and start on it (⌘↵)")
              .suggestionShortcut(!waits, action: accept)
          }
        }
      }
      .padding(12)
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }
    .background(palette.card.color, ignoresSafeAreaEdges: [])
    .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("The agent proposed a plan")
    .onAppear {
      model.revisesPlan = {
        let held = NSApp.currentEvent.map { $0.type == .keyDown && $0.isARepeat } == true
        guard !revising, !waits, !held else { return false }
        revising = true
        return true
      }
    }
    .onDisappear { model.revisesPlan = nil }
  }

  private var heading: some View {
    HStack(alignment: .lastTextBaseline, spacing: 12) {
      VStack(alignment: .leading, spacing: 2) {
        Text("The agent proposed a plan")
          .font(.app(14, .medium))
          .foregroundStyle(palette.foreground.color)
          .accessibilityAddTraits(.isHeader)
        Text(plan.plan.title)
          .font(.app(14))
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Button {
        model.openPlan()
      } label: {
        Text("Open plan")
          .font(.app(14))
          .underline()
          .foregroundStyle(palette.foreground.color)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .pointerStyle(.link)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .background(palette.muted.color, ignoresSafeAreaEdges: [])
  }

  /// Side by side at the end, or under each other where the chat is narrow.
  private func row(@ViewBuilder _ buttons: () -> some View) -> some View {
    let layout =
      width < 448 ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
    return layout { buttons() }.frame(maxWidth: .infinity, alignment: .trailing)
  }

  private func answer(
    _ title: String, _ kind: ButtonKind, _ which: Answer? = nil, disabled: Bool = false,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 6) {
        if which != nil, sending == which { Spinner(size: 12) }
        Text(title)
      }
      .frame(minWidth: 72, maxWidth: width < 448 ? .infinity : nil)
    }
    .buttonStyle(.app(kind, height: 32, padding: 12, fontSize: 14))
    .disabled(waits || disabled)
  }

  private func accept() { say(Plans.approve, approves: plan.seq) }

  private func say(_ text: String, approves: Int? = nil) {
    Task {
      await chat.send(ChatModel.Outgoing(text: text, suggested: true, approvesPlan: approves))
    }
  }
}
