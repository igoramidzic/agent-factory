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
        if settled, !chat.isSetup, task.agent == nil, task.repo == nil,
          task.chat?.repositories?.isEmpty == true, task.chat?.scopeVersion != nil,
          chat.activity.queuedMessages.isEmpty
        {
          RepositoryAction(chat: chat).id(task.turns)
        }
        if settled, task.environment == nil, let target = task.target, task.repo != nil,
          (task.chat?.scopeVersion ?? 0) > 0,
          chat.transition?.payload.truthy("revision") != true
        {
          Text("Working in \(target)" + (task.chat?.edit == true ? "" : " · Read-only"))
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

/// Gives a chat without one a repository to work in, where its agent says the request needs it.
/// Follows the web app's `components/chat-repository-action.tsx`.
private struct RepositoryAction: View {
  struct Target: Identifiable {
    var repository: SelectedRepo
    var discovery: DiscoveryRepository?
    /// The agent proposed this for a requested change, so attaching also starts the work.
    var start = false

    var id: String { (discovery?.provider ?? "") + "/" + repository.slug }
    var name: String {
      repoTarget(tla: repository.ref?.tla, repo: repository.ref?.repo, slug: repository.slug)
        ?? repository.slug
    }
  }

  let chat: ChatModel
  @Environment(\.palette) private var palette
  @State private var open = false
  @State private var selected: SelectedRepo?

  /// Nil unless the agent's reply says the request needs a working repository.
  private var suggested: [Target]? {
    let offers = chat.offers
    guard chat.task?.status == "completed", offers.workIn != nil || offers.chooseRepository
    else { return nil }
    var choices: [Target] = []
    func add(_ found: DiscoveryRepository, start: Bool = false) {
      let target = Target(
        repository: SelectedRepo(
          slug: found.slug, provider: found.provider == "github" ? "github" : nil, ref: found.ref),
        discovery: found, start: start)
      if found.readOnly == true || (found.provider == "git" && found.ref == nil)
        || choices.contains(where: { $0.id == target.id })
      {
        return
      }
      choices.append(target)
    }
    if let workIn = offers.workIn { add(workIn, start: offers.continueRequest != nil) }
    for citation in chat.answer?.payload.decode([FileCitation].self, "citations") ?? [] {
      guard var found = citation.discovery else { continue }
      found.sha = citation.sha
      add(found)
    }
    return choices
  }

  var body: some View {
    if let suggested {
      let choices = selected.map { [Target(repository: $0)] } ?? suggested
      let busy = chat.sending != nil || chat.changes.locked || chat.attaching
      VStack(alignment: .leading, spacing: 8) {
        WrappingRow(spacing: 8) {
          ForEach(choices) { target in
            let twin = choices.contains { $0.id != target.id && $0.name == target.name }
            Button {
              Task {
                await chat.attach(
                  target.repository, discovery: target.discovery, start: target.start)
              }
            } label: {
              Label(
                "Work in \(target.name)" + (twin ? " (\(target.discovery?.provider ?? ""))" : "")
                  + (target.start ? " and continue" : ""),
                systemImage: "arrow.triangle.branch")
            }
            .buttonStyle(
              .app(
                target.start || selected != nil ? .primary : .outline, height: 28, padding: 10,
                fontSize: 13))
          }
          Button {
            if !open { open = true }
          } label: {
            HStack(spacing: 6) {
              if chat.attaching {
                Spinner(size: 12)
              } else {
                Image(systemName: "arrow.triangle.branch")
              }
              Text("Choose repository")
            }
          }
          .buttonStyle(.app(.outline, height: 28, padding: 10, fontSize: 13))
          .floating(
            isPresented: $open, id: "work-in-\(chat.id)", placement: .above(.leading)
          ) {
            WorkInPicker {
              selected = $0
              open = false
            }
          }
        }
        .disabled(busy)
        if !choices.isEmpty {
          Text("The working repository stays fixed for this chat.")
            .font(.app(13))
            .foregroundStyle(palette.mutedForeground.color)
        }
      }
    }
  }
}
