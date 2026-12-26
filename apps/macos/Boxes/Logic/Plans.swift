import Foundation

// Plan mode: what the agent proposes to do before it changes anything. Follows
// `packages/core/src/plan-contract.ts` and the web app's `lib/plans.ts`.

struct Plan: Codable, Equatable, Sendable {
  /// What it is a plan for, in a few words. The text does not repeat it.
  var title: String
  /// Markdown.
  var text: String

  /// The plan as one document, to read or to copy.
  var markdown: String { "# \(title)\n\n\(text)" }
}

/// A plan the agent proposed, by the event it came with.
struct ProposedPlan: Equatable, Identifiable {
  var plan: Plan
  var seq: Int
  /// The turn it ended.
  var turn: Int
  /// The person went ahead with it.
  var approved: Bool

  var id: Int { seq }
}

/// Whether the next message is one for plan mode, and what it has to say of it.
struct PlanMode: Equatable {
  var planning: Bool
  /// Whether it is on without a `/plan` that is being typed, which would otherwise undo itself.
  var on: Bool
  /// What it is when nothing is chosen in the box.
  var kept: Bool
  /// What to send. Nil leaves the mode as it is.
  var change: Bool?

  /// Like the model, a choice in the box wins over the messages that wait, and those over the
  /// chat itself.
  init(chat: Bool, queued: [QueuedMessage], text: String, chosen: Bool?) {
    kept = queued.last { $0.planning != nil }?.planning ?? chat
    on = chosen ?? kept
    planning = on || Plans.request(in: text) != nil
    change = planning != chat || planning != kept ? planning : nil
  }
}

enum Plans {
  /// What a button says for the person. Each is a message like any other, so the chat shows it
  /// and the agent answers it. An approval also names the plan, which the server checks.
  static let approve = "Go ahead and implement this plan."
  static let reject = "Don’t go ahead with this plan."

  private static let command = try! NSRegularExpression(
    pattern: #"^\s*(/plan)(?!\S)"#, options: .caseInsensitive)

  /// Where the `/plan` is that a message starts with.
  static func command(in text: String) -> NSRange? {
    guard text.contains("/") else { return nil }
    let whole = NSRange(location: 0, length: (text as NSString).length)
    return command.firstMatch(in: text, range: whole)?.range(at: 1)
  }

  /// What a message that starts with `/plan` asks a plan for. Nil for any other message. The
  /// command stays in the message, so that the chat shows it as it was written.
  static func request(in text: String) -> String? {
    command(in: text).map {
      (text as NSString).substring(from: NSMaxRange($0))
        .trimmingCharacters(in: .whitespacesAndNewlines)
    }
  }

  /// The plans of a chat, in the order they were proposed.
  static func known(_ items: [TimelineItem]) -> [ProposedPlan] {
    var approved: Set<Int> = []
    var plans: [ProposedPlan] = []
    for item in items {
      switch item.kind {
      case .user(let sent): if let seq = sent.approvesPlan { approved.insert(seq) }
      case .message(let message):
        if let completion = message.completion, let plan = completion.plan {
          plans.append(
            ProposedPlan(plan: plan, seq: completion.seq, turn: completion.turn, approved: false))
        }
      default: break
      }
    }
    for index in plans.indices { plans[index].approved = approved.contains(plans[index].seq) }
    return plans
  }

  /// The plan the chat stopped with, while it waits for the person to decide.
  static func waiting(_ task: TaskDto?, _ plans: [ProposedPlan]) -> ProposedPlan? {
    // The chat's own copy can be ahead of its events, or behind them.
    guard let task, task.planReady == true, let last = plans.last, last.turn == task.turns ?? 1
    else { return nil }
    return last
  }
}
