import Foundation

// What a chat's agent is doing right now, from its events. Follows the web app's
// `lib/activity.ts`.

struct QueuedMessage: Equatable, Identifiable {
  var seq: Int
  var text: String
  var model: String?
  var effort: String?
  /// It switches plan mode.
  var planning: Bool?
  var files: MessageFiles?

  var id: Int { seq }
}

/// How full the active agent's context is.
struct AgentContext: Codable, Equatable {
  var role: String
  var limit: Int
  var used: Int
  var estimated: Bool?
  var compacting: Bool?
  var instructions: Int?
  var messages: Int?
  var agent: Int?
  var tools: Int?
}

struct ChangeCounts: Equatable {
  var files: Int
  var additions: Int
  var deletions: Int
}

/// The live summary of a chat: what it is doing now and what is waiting.
struct Activity: Equatable {
  struct Call: Equatable {
    var name: String
    var summary: String
  }

  var queuedMessages: [QueuedMessage] = []
  /// The last usage an agent reported. It outlives the run, so an idle chat still shows it.
  var context: AgentContext?
  /// The tool call in flight.
  var tool: Call?
  /// Bumps when what the chat changed may have, so whoever shows it reads it again.
  var changesSeq = 0

  init() {}

  init(_ events: [EventDto]) {
    for event in events { apply(event) }
  }

  mutating func apply(_ event: EventDto) {
    let p = event.payload
    switch event.type {
    case "message.queued":
      // What another agent wrote waits its turn too, but it is not the person's to edit.
      if let text = p["text"]?.string, !p.truthy("from") {
        let effort = p["effort"]?.string
        queuedMessages.append(
          QueuedMessage(
            seq: event.seq, text: text, model: p.str("model"),
            effort: Effort.all.contains(effort ?? "") ? effort : nil,
            planning: p["planning"]?.bool,
            files: TimelineBuilder.messageFiles(event)))
      }
    case "message.edited":
      if let text = p["text"]?.string, let seq = p.int("queuedSeq"),
        let index = queuedMessages.firstIndex(where: { $0.seq == seq })
      {
        queuedMessages[index].text = text
      }
    case "message.removed", "user.message":
      if let seq = p.int("queuedSeq"), seq != 0 { queuedMessages.removeAll { $0.seq == seq } }
      if p.truthy("queuedCount") { queuedMessages = [] }
    case "agent.tool":
      let name = p.str("tool", "name") ?? "tool"
      if p["phase"]?.string != "finished" {
        tool = Call(name: name, summary: p.str("summary", "command", "path") ?? "")
      } else if tool?.name == name {
        tool = nil
      }
    case "draft", "publication":
      changesSeq = event.seq
    case "task.log":
      switch p["kind"]?.string {
      case "agent.context":
        if let next = p.decode(AgentContext.self), next.limit > 0 { context = next }
      case "changes":
        changesSeq = event.seq
      default: break
      }
    case "task.status":
      if p["status"]?.string != "running" { context?.compacting = false }
    case "task.completed", "task.failed", "task.cancelled":
      if event.type == "task.cancelled" { queuedMessages = [] }
      // Nobody is working any more.
      context?.compacting = false
      tool = nil
      changesSeq = event.seq
    default:
      break
    }
  }
}
