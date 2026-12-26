import Foundation

// Sub-agents: chats another chat's agent started. What is said of them, and which shape each
// one wears. Follows the web app's `lib/agents.ts`.

/// The marks sub-agents wear: small patterns of two tones. The outline alone tells them apart,
/// so they all share one colour.
enum AgentShapeName: String, CaseIterable {
  case clover, lattice, compass, rings, tiles, bars, halves, burst, petals, hourglass, crescent,
    chevrons, cross, pyramid, cube, fan
}

enum AgentStage: Int, CaseIterable {
  // Those that are through come first, then those still at it.
  case finished, failed, stopped, working, started, starting

  /// Nil: nothing is known of it yet beyond that it was started.
  init(status: String?) {
    switch status {
    case nil: self = .started
    case "completed": self = .finished
    case "failed": self = .failed
    case "cancelled": self = .stopped
    default: self = .working
    }
  }

  var words: String {
    switch self {
    case .finished: "finished"
    case .failed: "failed"
    case .stopped: "stopped"
    case .working: "started working"
    case .started: "started"
    case .starting: "starting"
    }
  }
}

/// A sub-agent as the chat that started it knows it, from its details or its own events.
struct KnownAgent: Equatable, Identifiable {
  var taskId: String
  var name: String
  var ordinal: Int
  var model: String?
  var effort: String?
  /// Its chat's title, which the person can change.
  var title: String?
  var status: String?
  /// Put away: its chat can no longer be opened.
  var archived = false

  var id: String { taskId }
}

/// When a sub-agent was last heard of in the chat that started it, and what it last reported.
struct AgentNews: Equatable {
  var at: String
  var report: String?
}

enum Agents {
  /// The shape of the sub-agent a chat started as its `ordinal`th. Each chat deals the shapes in
  /// a random order of its own, drawn from its ID, so a sub-agent looks the same wherever it is
  /// shown, here and on the web. None comes twice until all have been dealt.
  static func shape(chat: String, ordinal: Int) -> AgentShapeName {
    let count = AgentShapeName.allCases.count
    return shuffled(AgentShapeName.allCases, seed: chat)[((ordinal % count) + count) % count]
  }

  private static func shuffled<T>(_ items: [T], seed: String) -> [T] {
    // FNV-1a, to make a number of the seed.
    var hash: UInt32 = 0x811c_9dc5
    for unit in seed.utf16 { hash = (hash ^ UInt32(unit)) &* 0x0100_0193 }
    var state = hash
    func next() -> Double {
      state = state &+ 0x6d2b_79f5
      var t = state
      t = (t ^ (t >> 15)) &* (t | 1)
      t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
      return Double(t ^ (t >> 14)) / 4_294_967_296
    }
    var order = items
    for last in stride(from: order.count - 1, to: 0, by: -1) {
      order.swapAt(last, Int(next() * Double(last + 1)))
    }
    return order
  }

  static func statusLabel(_ status: String) -> String {
    switch status {
    case "queued": "Waiting to start"
    case "running": "Working"
    case "completed": "Done"
    case "failed": "Failed"
    case "cancelled": "Stopped"
    default: status
    }
  }

  /// The short line under a sub-agent's name: what it is doing, or how it ended.
  static func line(_ task: TaskDto) -> String {
    // Between two tool calls it is only thinking, which "Working" already says.
    if task.status == "running", let tool = Activity(task.activity ?? []).tool {
      return ToolLabel.label(
        [ToolCall(seq: 0, at: "", role: "author", name: tool.name, summary: tool.summary)],
        active: true)
    }
    return statusLabel(task.status)
  }

  /// The sub-agents one reply started, in a single line: who is through and who is still at it,
  /// as "Session map finished, Token audit and Login tests started working".
  static func sentence(_ agents: [(name: String, stage: AgentStage)]) -> [(
    stage: AgentStage, text: String
  )] {
    AgentStage.allCases.compactMap { stage in
      let names = agents.filter { $0.stage == stage }.map(\.name)
      return names.isEmpty ? nil : (stage, listed(names) + " " + stage.words)
    }
  }

  /// "a, b and c"
  static func listed(_ names: [String]) -> String {
    guard names.count > 1 else { return names.first ?? "" }
    return names.dropLast().joined(separator: ", ") + " and " + names[names.count - 1]
  }

  /// A chat's sub-agents counted by how they are doing, as "2 working, 1 done".
  static func tally(_ statuses: [String?]) -> String {
    let stages = statuses.map { AgentStage(status: $0 ?? "running") }
    let words: [(AgentStage, String)] = [
      (.working, "working"), (.finished, "done"), (.failed, "failed"), (.stopped, "stopped"),
    ]
    return words.compactMap { stage, word in
      let count = stages.filter { $0 == stage }.count
      return count > 0 ? "\(count) \(word)" : nil
    }.joined(separator: ", ")
  }

  /// What a chat's events say of each sub-agent: when it was started or last reported, and the
  /// report itself, which is all the chat keeps of a finished one's answer.
  static func news(_ items: [TimelineItem]) -> [String: AgentNews] {
    var news: [String: AgentNews] = [:]
    for item in items {
      switch item.kind {
      case .agents(let started):
        for spawned in started.agents {
          if let agent = spawned.agent { news[agent.taskId] = AgentNews(at: item.at) }
        }
      case .tool(let tool):
        if let agent = tool.agent, tool.result?.failed == false {
          news[agent.taskId] = AgentNews(at: item.at, report: news[agent.taskId]?.report)
        }
      case .agentWord(let word):
        if word.report != nil { news[word.from.taskId] = AgentNews(at: item.at, report: word.text) }
      default: break
      }
    }
    return news
  }

  /// The start of what a sub-agent wrote, as one plain line.
  static func plainLine(_ markdown: String, length: Int = 200) -> String {
    var text = markdown
    for (pattern, with) in [
      (#"```[\s\S]*?```"#, " "), (#"!?\[([^\]]*)\]\([^)]*\)"#, "$1"),
      (#"(?m)^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+"#, ""), (#"[*_`~]"#, ""), (#"\s+"#, " "),
    ] {
      text = text.replacingOccurrences(of: pattern, with: with, options: .regularExpression)
    }
    text = text.trimmingCharacters(in: .whitespaces)
    return text.count > length
      ? text.prefix(length).trimmingCharacters(in: .whitespaces) + "…" : text
  }

  /// The sub-agents a chat started, oldest first. Its details name them with how each is doing.
  /// Its events name the ones started since those details were read, and say how a turn ended
  /// where the details do not.
  static func known(_ detail: [TaskDto.Started]?, _ items: [TimelineItem]) -> [KnownAgent] {
    var known: [String: KnownAgent] = [:]
    func learn(_ agent: AgentRef, status: String?) {
      var next =
        known[agent.taskId]
        ?? KnownAgent(taskId: agent.taskId, name: agent.name, ordinal: agent.ordinal)
      next.name = agent.name
      next.ordinal = agent.ordinal
      next.model = agent.model ?? next.model
      next.effort = agent.effort ?? next.effort
      next.status = status
      known[agent.taskId] = next
    }
    for item in items {
      switch item.kind {
      case .agents(let started):
        for spawned in started.agents {
          if let agent = spawned.agent { learn(agent, status: "running") }
        }
      case .tool(let tool):
        // It was given more to do.
        if let agent = tool.agent, tool.result?.failed == false { learn(agent, status: "running") }
      case .agentWord(let word):
        learn(word.from, status: word.report?.outcome ?? known[word.from.taskId]?.status)
      default: break
      }
    }
    // The details were read from the service, so they say more than the events can.
    for agent in detail ?? [] {
      known[agent.taskId] = KnownAgent(
        taskId: agent.taskId, name: agent.name, ordinal: agent.ordinal, model: agent.model,
        effort: agent.effort, title: agent.title, status: agent.status,
        archived: agent.archived == true)
    }
    return known.values.sorted { $0.ordinal < $1.ordinal }
  }
}
