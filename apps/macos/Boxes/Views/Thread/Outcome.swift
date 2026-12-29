import SwiftUI

/// What to do next with what came of a chat so far, under its latest answer. Follows the web
/// app's `components/chat-outcome.tsx`.
struct ChatOutcome: View {
  let chat: ChatModel
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  private var settled: Bool { chat.loaded && chat.task?.isConversation == true && !chat.isLive }

  var body: some View {
    if let task = chat.task, chat.loaded {
      let offers = chat.offers
      let answer = offers.answer.map(String.init)
      VStack(alignment: .leading, spacing: 12) {
        ChatRepositoryAction(chat: chat).id(task.turns)
        if settled, task.environment == nil, let target = task.target, task.repo != nil,
          (task.chat?.scopeVersion ?? 0) > 0,
          chat.transition?.payload.truthy("revision") != true
        {
          let several = (task.chat?.repositories ?? []).map { $0.slug ?? $0.repo }
          let place = several.count > 1 ? several.joined(separator: ", ") : target
          Text("Working in \(place)" + (task.chat?.edit == true ? "" : " · Read-only"))
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
        }
        if let url = reviewed {
          Button("Review published MR") { Task { await model.openReview(url) } }
            .buttonStyle(.plain)
            .font(.app(13, .medium))
            .underline()
            .foregroundStyle(palette.foreground.color)
        }
        if let message = offers.connectGitLab, !chat.dismissed(.connection, answer) {
          GitLabSuggestion(chat: chat, message: message, required: offers.requiresGitLab) {
            chat.dismiss(.connection, answer)
          }
        }
        if let proposal = offers.proposal, !chat.dismissed(.proposal, answer),
          !chat.changes.publishing
        {
          ProposalSuggestion(
            chat: chat, offer: proposal, shortcut: chat.suggestedDraft == nil
          ) { chat.dismiss(.proposal, answer) }
        }
        PublishSuggestion(chat: chat)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .animation(.panel, value: offers)
    }
  }

  /// The merge request it published, where there is a review page for it.
  private var reviewed: String? {
    guard model.me?.reviewsAvailable == true,
      let draft = chat.changes.latest?.draft, draft.base.provider == "gitlab"
    else { return nil }
    return draft.published?.link?.url
  }
}

extension AppModel {
  /// Shows the review page of a merge request, by its address on GitLab.
  func openReview(_ url: String) async {
    do {
      route = .reviews(try await client.openReview(url: url))
    } catch {
      toast(errorMessage(error), isError: true)
    }
  }
}

/// Carries out what the agent proposed. Yes and no each say something in the chat as the person.
private struct ProposalSuggestion: View {
  let chat: ChatModel
  let offer: ProposalOffer
  /// ⌘↵ is taken by a suggestion to publish while there is one.
  let shortcut: Bool
  let dismiss: () -> Void

  var body: some View {
    let no = Offers.refusal(offer.message)
    SuggestedStep(
      declineHelp: "Says “\(no)”", declining: chat.sending?.text == no,
      dismissLabel: "Dismiss suggestion", busy: chat.busy,
      onDecline: { say(no, then: dismiss) }, onDismiss: dismiss
    ) {
      Button {
        say(offer.message)
      } label: {
        HStack(spacing: 6) {
          if chat.sending?.text == offer.message { Spinner(size: 12) }
          Text(offer.label)
        }
      }
      .buttonStyle(.app(.primary, height: 28, padding: 10, fontSize: 13))
      .disabled(chat.busy)
      .help("Says “\(offer.message)”" + (shortcut ? " (⌘↵)" : ""))
      .suggestionShortcut(shortcut && !chat.busy) { say(offer.message) }
    }
  }

  private func say(_ text: String, then: (() -> Void)? = nil) {
    Task {
      if await chat.send(ChatModel.Outgoing(text: text, suggested: true)) { then?() }
    }
  }
}
