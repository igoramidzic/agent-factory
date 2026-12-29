import Foundation

// What a chat's latest answer offers to do next. Follows the web app's `lib/offers.ts`.

/// The button under a proposal. Choosing it sends the message, as if the requester typed it.
struct ProposalOffer: Codable, Equatable {
  var label: String
  var message: String
}

/// Text the agent drafted when it judged a saved draft ready to publish, bound to that draft.
struct PublicationOffer: Codable, Equatable {
  struct Request: Codable, Equatable {
    var title: String
    var body: String
  }

  var revision: String
  var digest: String
  var message: String
  var request: Request
}

struct ChatOffers: Equatable {
  /// The answer, by the event it came with: putting an offer away holds for just that one.
  var answer: Int?
  /// What to ask next, for the empty message box.
  var prompt: String?
  /// To publish the saved draft of one repository.
  var publication: PublicationOffer?
  /// The draft it is about.
  var draft: Draft?
  /// To carry out what the agent proposed in it.
  var proposal: ProposalOffer?
  /// What to say for the person once they connected the GitLab account that the request needs.
  var connectGitLab: String?
  /// The chat's own repositories could not be opened, so it cannot go on without that account.
  var requiresGitLab = false
  /// The request needs a working repository and the agent could not settle on one.
  var chooseRepository = false
  /// The repository it suggests working in, and the request to go on with there.
  var workIn: DiscoveryRepository?
  var continueRequest: String?
}

extension Draft {
  /// The agent's offer to publish, while it still describes the saved draft exactly.
  func current(_ offer: PublicationOffer?) -> PublicationOffer? {
    guard let offer, partial == nil, current?.id == offer.revision, current?.digest == offer.digest
    else { return nil }
    return offer
  }
}

enum Offers {
  /// Editable text for the message box. Never a slash command or invisible instructions.
  private static func suggestion(_ payload: Payload) -> String? {
    guard let text = payload["promptSuggestion"]?.string?
      .trimmingCharacters(in: .whitespacesAndNewlines),
      !text.isEmpty, text.count <= 96, !text.hasPrefix("/"),
      text.range(of: #"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]"#, options: .regularExpression) == nil
    else { return nil }
    return text
  }

  /// The offers stand only until the chat goes on. The answer's turn has to match, so a delayed
  /// snapshot or a queued follow-up cannot revive an older one.
  ///
  /// - Parameters:
  ///   - answer: The last `task.completed` event.
  ///   - transition: The last event that moved the task on.
  ///   - lastMessage: Where the last message was sent.
  static func of(
    _ task: TaskDto, answer: EventDto?, transition: Int, lastMessage: Int, drafts: [Draft],
    queued: Bool
  ) -> ChatOffers {
    guard let answer else { return ChatOffers() }
    var offers = ChatOffers(answer: answer.seq)
    let p = answer.payload
    guard p.int("turn") == task.turns ?? 1, !queued, task.isConversation,
      task.setupEnvironment != true
    else { return offers }
    let completed = task.status == "completed"
    // The final event can arrive before the task's own snapshot, which then still runs.
    let settled =
      transition == answer.seq && task.status != "failed" && task.status != "cancelled"
    if settled { offers.prompt = suggestion(p) }
    if completed {
      let publication = p.decode(PublicationOffer.self, "publicationOffer")
      offers.draft = drafts.first { $0.publishable == true && $0.current(publication) != nil }
      if offers.draft != nil { offers.publication = publication }
      // A sub-agent takes word only from the chat that started it.
      if task.agent == nil, lastMessage < answer.seq {
        offers.proposal = p.decode(ProposalOffer.self, "proposalOffer")
        if p.str("connect") == "gitlab" {
          offers.connectGitLab = resumption(p.str("continueRequest"))
          offers.requiresGitLab = task.repo != nil && !p.truthy("revision")
        }
      }
      offers.chooseRepository = p.isTrue("chooseRepository")
      offers.workIn = p.decode(DiscoveryRepository.self, "workIn")
      offers.continueRequest = p.str("continueRequest")
    }
    return offers
  }

  /// The person's own words choose a repository and allow an edit, so they are said again where
  /// they fit.
  static func resumption(_ request: String?) -> String {
    let connected = "GitLab is connected now."
    // A skill only counts at the start of a message.
    if let request, request.hasPrefix("/") { return request }
    let text = connected + "\n\n" + (request ?? "")
    return request != nil && text.utf16.count <= 20_000
      ? text : connected + " Go ahead with my request."
  }

  /// What "Not now" sends in place of a proposal: "Don’t send the reply yet."
  static func refusal(_ message: String) -> String {
    let text = message.hasSuffix(".") ? String(message.dropLast()) : message
    return "Don’t " + text.prefix(1).lowercased() + text.dropFirst() + " yet."
  }
}
