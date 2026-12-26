import AppKit
import SwiftUI

/// How far a push is, as its row in the conversation says it. Once a request came of it, the
/// row leads there. Follows the web app's `publication-step.tsx`.
struct PublicationStatus: View {
  let receipt: Publication
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    if receipt.phase == "published", let link = receipt.link {
      let name = Publishing.name(link, operation: receipt.operation)
      if model.opensBeside(link) {
        Button {
          model.openRequest(link)
        } label: {
          HStack(spacing: 8) {
            Image(systemName: "arrow.triangle.pull").font(.system(size: 12))
            Text(name)
            Rectangle().fill(palette.input.color).frame(width: 1, height: 14).padding(.leading, 4)
            Text("Open in panel")
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color)
            Image(systemName: "arrow.right")
              .font(.system(size: 11))
              .foregroundStyle(palette.mutedForeground.color)
          }
        }
        .buttonStyle(.app(.outline, height: 28, padding: 10, fontSize: 13))
        .fixedSize()
        .accessibilityLabel(name + " Open in panel")
      } else {
        Button {
          model.openRequest(link)
        } label: {
          Text(name).font(.app(14, .medium)).underline()
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.foreground.color)
        .help(link.url)
      }
    } else if receipt.isWorking {
      HStack(spacing: 8) {
        Spinner(size: 14)
        Text(Publishing.activity(receipt.operation)).font(.app(14)).shimmer()
      }
      .foregroundStyle(palette.mutedForeground.color)
    } else {
      // Without a request to link to, the branch says where the work went.
      Text(
        receipt.phase == "published" && receipt.operation == "push"
          ? "Pushed to \(receipt.branch)" : Publishing.status(receipt.phase)
      )
      .font(.app(12))
      .foregroundStyle(palette.mutedForeground.color)
    }
  }
}

extension AppModel {
  /// Whether a request can be read beside the open chat, rather than only on its host.
  func opensBeside(_ link: RequestLink) -> Bool {
    guard let task = currentChat?.task, task.requestsProvider != nil, let home = task.repoUrl else {
      return false
    }
    return link.url.hasPrefix(HostLink.trimmed(home) + "/")
  }
}

/// What the person can do next, as nothing but buttons in a box. The first is the suggestion
/// itself. Yes and no each say something in the chat as the person. Follows the web app's
/// `next-step.tsx`.
struct SuggestedStep<Primary: View>: View {
  var decline = "Not now"
  var declineHelp: String?
  /// The no is on its way.
  var declining = false
  var dismissLabel = "Dismiss"
  /// Nothing can be said now. The buttons can still be put away.
  var busy = false
  var disabled = false
  /// Says no to the suggestion.
  var onDecline: (() -> Void)?
  /// Only puts the buttons away. Without it there is no way past the choice.
  var onDismiss: (() -> Void)?
  @ViewBuilder var primary: () -> Primary
  @Environment(\.palette) private var palette

  var body: some View {
    HStack(spacing: 8) {
      primary()
      if let onDecline {
        Button(action: onDecline) {
          HStack(spacing: 6) {
            if declining { Spinner(size: 12) }
            Text(decline)
          }
        }
        .buttonStyle(.app(.secondary, height: 28, padding: 10, fontSize: 13))
        .disabled(busy || disabled)
        .help(declineHelp ?? "")
      }
      Spacer(minLength: 0)
      if let onDismiss {
        Button(action: onDismiss) {
          Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
            .foregroundStyle(palette.mutedForeground.color)
        }
        .buttonStyle(.icon(size: 28))
        .disabled(disabled)
        .help(dismissLabel)
        .accessibilityLabel(dismissLabel)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay { Rectangle().strokeBorder(palette.input.color, lineWidth: 1) }
  }
}

/// Whether the latest answer leads to publishing, and what puts that away.
extension ChatModel {
  /// What stopped a publication stays for later answers, and so does the no to trying again.
  /// An answer that offers to publish asks anew.
  private var publishAnswer: String? {
    changes.prepared && offers.publication == nil
      ? changes.publication?.id : offers.answer.map(String.init)
  }

  /// The draft to suggest publishing now.
  var suggestedDraft: Draft? {
    guard let draft = changes.draft, !changes.publishing else { return nil }
    if changes.publication?.answer != nil, isLive { return nil }
    if changes.locked { return draft }
    // Exact text prepared by hand is confirmed where it was written, in the details.
    let publishable =
      changes.prepared
      ? changes.publication?.phase == "blocked" : offers.publication != nil
    return publishable && !dismissed(.publication, publishAnswer) ? draft : nil
  }

  func dismissPublishing() { dismiss(.publication, publishAnswer) }
}

/// The next step under the latest answer, where the work is ready to be published. A push whose
/// result is not known is looked up again. Follows the web app's `PublishSuggestion`.
struct PublishSuggestion: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var error: String?

  var body: some View {
    if let draft = chat.suggestedDraft { step(draft) }
  }

  private func step(_ draft: Draft) -> some View {
    let push = draft.publication
    let unknown = push?.phase == "missing" || push?.phase == "uncertain" ? push : nil
    let blocked = push?.phase == "blocked" && push?.revision == draft.current?.id ? push : nil
    let verb = Publishing.verb(draft)
    let yes = Publishing.prompt(draft)
    let no = Publishing.refusal(draft)
    let looking = chat.changes.acting.contains(nil)
    let ready = !chat.busy && draft.current != nil && draft.publishable == true
    return VStack(alignment: .leading, spacing: 12) {
      if let stuck = unknown ?? blocked {
        VStack(alignment: .leading, spacing: 4) {
          Text(stuck.issue ?? Publishing.status(stuck.phase))
            .font(.app(14))
            .foregroundStyle(palette.warning.color)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
          if let checks = blocked?.evidence?.chatChecks { PublicationChecks(checks: checks) }
          if blocked != nil {
            Text("Nothing was pushed")
              .font(.app(12))
              .foregroundStyle(palette.mutedForeground.color)
          }
        }
      }
      SuggestedStep(
        declineHelp: "Says “\(no)”", declining: chat.sending?.text == no,
        dismissLabel: "Dismiss publication suggestion", busy: chat.busy,
        onDecline: unknown == nil ? { decline(no) } : nil,
        onDismiss: unknown == nil ? { chat.dismissPublishing() } : nil
      ) {
        if let unknown {
          if unknown.phase == "missing", unknown.approval != nil {
            Button(verb.label) { look(unknown, "finish") }
              .buttonStyle(.app(.primary, height: 28, padding: 10, fontSize: 13))
              .disabled(chat.busy || looking)
          }
          Button("Check again") { look(unknown, "reconcile") }
            .buttonStyle(.app(.secondary, height: 28, padding: 10, fontSize: 13))
            .disabled(chat.busy || looking)
        } else {
          Button {
            Task { await chat.publish(draft, yes) }
          } label: {
            HStack(spacing: 6) {
              if chat.sending?.text == yes { Spinner(size: 12) }
              Text(verb.label == "Commit" ? "Commit and push" : verb.label)
            }
          }
          .buttonStyle(.app(.primary, height: 28, padding: 10, fontSize: 13))
          .disabled(!ready)
          .help(verb.hint + " (⌘↵)")
          .suggestionShortcut(ready) { Task { await chat.publish(draft, yes) } }
        }
      }
      if let error {
        Text(error)
          .font(.app(14))
          .foregroundStyle(palette.negative.color)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Publish")
  }

  private func decline(_ text: String) {
    Task {
      if await chat.send(ChatModel.Outgoing(text: text, suggested: true)) {
        chat.dismissPublishing()
      }
    }
  }

  private func look(_ push: Publication, _ action: String) {
    error = nil
    var input = PublicationActionInput(
      action: action, requestId: UUID().uuidString.lowercased(), id: push.id)
    if action == "finish" { input.approval = push.approval }
    Task {
      do {
        try await chat.changes.publish(input, repository: nil)
      } catch {
        self.error = errorMessage(error)
      }
    }
  }
}

extension View {
  /// ⌘↵ chooses the suggestion, unless something is being typed.
  func suggestionShortcut(_ on: Bool, action: @escaping () -> Void) -> some View {
    modifier(SuggestionShortcut(on: on, action: action))
  }
}

private struct SuggestionShortcut: ViewModifier {
  let on: Bool
  let action: () -> Void
  @Environment(AppModel.self) private var model
  @State private var keys = KeyWatch()

  func body(content: Content) -> some View {
    content
      .onChange(of: on, initial: true) { watch() }
      .onDisappear { keys.stop() }
  }

  private func watch() {
    guard on else { return keys.stop() }
    keys.start { event in
      let held = event.modifierFlags.intersection([.command, .shift, .option, .control])
      guard event.keyCode == 36, held == .command || held == .control, !event.isARepeat,
        event.window?.styleMask.contains(.fullSizeContentView) == true, !model.dialogOpen,
        !model.floating.isOpen, model.palette == nil
      else { return false }
      // An empty message box is the one thing that may have the keyboard.
      if let text = event.window?.firstResponder as? NSText {
        guard let box = text as? MessageTextView, box.string.isEmpty, !box.hasMarkedText() else {
          return false
        }
      }
      action()
      return true
    }
  }
}

/// Hears the window's key presses for as long as a view needs them.
@MainActor
final class KeyWatch {
  private var monitor: Any?

  /// `handle` says whether the press was for it, and it then goes no further.
  func start(_ handle: @escaping @MainActor (NSEvent) -> Bool) {
    stop()
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      MainActor.assumeIsolated { handle(event) } ? nil : event
    }
  }

  func stop() {
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
  }
}
