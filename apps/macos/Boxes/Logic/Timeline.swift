import Foundation

// A task's history: its events in, one item for each thing worth a row out. Follows the web
// app's `lib/timeline.ts`. What only tasks from before chats have is in `OlderEvents.swift`.

struct ModelChange: Equatable {
  var from: String
  var to: String
}

struct EffortChange: Equatable {
  var from: String
  var to: String
}

struct MessageFiles: Equatable, Hashable {
  var taskId: String
  var seq: Int
  var count: Int
}

/// What a call that reads or searches was given, as far as it may be shown.
struct ToolDetail: Codable, Equatable {
  /// Missing for the repository the chat works in.
  var repository: String?
  var path: String?
  /// The files the service itself read in one go.
  var paths: [String]?
  var query: String?
  var startLine: Int?
  var endLine: Int?
}

/// A document as a save left it. `saved` tells apart the saves that fill in one version.
struct WrittenDocument: Equatable, Hashable, Identifiable {
  var ref: DocumentRef
  var saved: Int
  /// What the agent had read of the files it names.
  var sources: [DocumentSource] = []

  var id: String { ref.id }
}

struct ToolResult: Equatable {
  var failed: Bool
  var output: String?
  var error: String?
}

struct ToolCall: Equatable, Identifiable {
  var seq: Int
  var at: String
  var messageId: String?
  /// "author" or "reviewer". A chat only has the first.
  var role: String?
  var name: String
  var summary: String
  /// Older calls only have the summary.
  var detail: ToolDetail?
  /// Nil while the call is in flight.
  var result: ToolResult?
  /// The sub-agent a message was for.
  var agent: AgentRef?
  /// The version of a document it saved.
  var document: WrittenDocument?
  /// The skill it wrote, in older chats.
  var skillDraft: String?

  var id: Int { seq }
}

/// A command, or the edits a turn made, which run the same way.
struct CommandRun: Equatable, Identifiable {
  struct Edit: Codable, Equatable {
    var path: String
    var action: String
  }

  struct Progress: Codable, Equatable {
    var step: Int
    var total: Int
    var timeoutMs: Double?
    var registry: String?
  }

  var id: String
  var seq: Int
  var at: String
  var messageId: String?
  var command: String
  var cwd: String?
  var timeoutSeconds: Int?
  var baseline = false
  var edits: [Edit]?
  var revision: String?
  var sha: String
  var headSha: String?
  /// Whose draft and commit these are, in a chat with several repositories. Empty: of them all.
  var folder: String?
  var phase: String
  var phaseAt: String?
  /// `restoring`, `editing` or `capturing`.
  var draftStep: String?
  var progress: Progress?
  var startingServices: [String]?
  var setupMs: Double?
  var restoreMs: Double?
  var output = ""
  var result: CommandOutcome?
}

struct Checklist: Codable, Equatable {
  /// One sentence on what this turn is about to do.
  var intro: String?
  var steps: [String]
  /// How many steps are finished, counted from the top. The next one is in progress.
  var done: Int

  var isDone: Bool { done >= steps.count }
}

/// The steps of one turn as they stand, from the first time the agent listed them.
struct ChecklistItem: Equatable {
  var messageId: String
  var checklist: Checklist
  /// When its turn began.
  var since: String
}

/// One sub-agent a chat asked for: on its way, started, or turned down.
struct SpawnedAgent: Equatable, Identifiable {
  var seq: Int
  /// As the agent named it when it asked.
  var name: String
  /// The sub-agent it became, once the service has started it.
  var agent: AgentRef?
  /// No sub-agent came of it, with the reason where one was given.
  var failed = false
  var error: String?

  var id: Int { seq }
}

/// Sub-agents started one after another, kept in view as one line.
struct AgentsItem: Equatable {
  var messageId: String?
  var agents: [SpawnedAgent]
}

/// What a sub-agent sent back: its report when a turn ended, a question or a note.
struct AgentWord: Equatable {
  struct Report: Codable, Equatable {
    var outcome: String
    var turn: Int
  }

  var from: AgentRef
  var text: String
  var report: Report?
  /// It passed this on and needs no answer.
  var note = false
}

/// What one reply changed about what is remembered of the reader.
struct MemoryNotice: Equatable {
  var messageId: String?
  /// Nil while the change is being made.
  var update: MemoryUpdate?
}

/// The skills one reply took up by itself, by name.
struct SkillNotice: Equatable {
  var messageId: String?
  var names: [String]
}

/// Something the agent said.
struct SaidMessage: Equatable {
  struct Completion: Equatable {
    var seq: Int
    var at: String
    var id: String
    var totalMs: Double?
    var citations: [FileCitation]
    /// What an older answer proposed. Since 2026-12-26 the text is a part of the answer.
    var pluginActions: [String]
    /// The skill an older turn wrote.
    var skillDraft: String?
    /// What it said while working, before the answer.
    var narration: String?
    /// The turn it ended.
    var turn = 1
    /// What it proposes to do, from a turn in plan mode.
    var plan: Plan?
  }

  /// While it streams: where the text after its latest call or command starts, in UTF-8.
  struct Answer: Equatable {
    var id: String
    var from: Int
    var at: String
  }

  var role: String?
  var text: String
  /// Said in a chat, unlike the updates of older tasks.
  var conversation = false
  var completion: Completion?
  var answer: Answer?
  /// A sentence written before a group of calls, with the reply it belongs to.
  var note: String?
  /// An older task's summary of its work, and one that repeats what was just said.
  var submitted = false
  var submission: String?

  /// The reply this is, once it may be one.
  var replyId: String? { completion?.id ?? answer?.id }

  /// Split where the answer starts: what was said while working, and the answer.
  func split(at offset: Int) -> (before: String, after: String) {
    let bytes = text.utf8
    let index = bytes.index(bytes.startIndex, offsetBy: min(offset, bytes.count))
    return (String(decoding: bytes[..<index], as: UTF8.self), String(decoding: bytes[index...], as: UTF8.self))
  }
}

/// What the person sent.
struct SentMessage: Equatable {
  var text: String
  var steer = false
  var automatic = false
  /// Written by the agent of the chat that started this sub-agent, not by the person.
  var fromParent = false
  /// Sent for a side chat's turn.
  var sideChatId: String?
  /// It went ahead with a plan: the event that holds it.
  var approvesPlan: Int?
  var files: MessageFiles?
  var modelChange: ModelChange?
  var effortChange: EffortChange?
}

struct PublicationItem: Equatable {
  var receipt: Publication
  var startedAt: String
}

struct TimelineItem: Equatable, Identifiable {
  enum Kind: Equatable {
    case user(SentMessage)
    case message(SaidMessage)
    case tool(ToolCall)
    case execution(CommandRun)
    case checklist(ChecklistItem)
    case agents(AgentsItem)
    case agentWord(AgentWord)
    case memory(MemoryNotice)
    case skill(SkillNotice)
    case publication(PublicationItem)
    case repo(target: String, reason: String?)
    case log(text: String, timing: Bool)
    case outcome(outcome: String, text: String?)
    // Only in tasks from before chats.
    case step(step: String, detail: String?)
    case checks([CheckResult])
    case review(ReviewRound)
    case question(String)
    case answer(requestedAt: String?, text: String?, responses: [AnsweredQuestion])
    case pullRequest(updated: Bool, url: String?, number: Int?)
    case branch(updated: Bool, branch: String, url: String?)
  }

  var seq: Int
  var at: String
  var kind: Kind

  var id: Int { seq }

  /// The reply that this work belongs to.
  var messageId: String? {
    switch kind {
    case .tool(let tool): tool.messageId
    case .execution(let run): run.messageId
    case .checklist(let list): list.messageId
    case .agents(let item): item.messageId
    case .memory(let notice): notice.messageId
    case .skill(let notice): notice.messageId
    default: nil
    }
  }

  /// What a turn begins after: the end of the one before it, or the message that asks for it.
  var beginsTurn: Bool {
    switch kind {
    case .outcome: true
    case .user(let sent): !sent.steer
    default: false
    }
  }
}

func eventRole(_ payload: Payload) -> String? {
  guard let role = payload.str("role", "agent") else { return nil }
  return role == "author" || role == "reviewer" ? role : nil
}

/// Builds the timeline one event at a time, so a live chat only pays for what is new.
struct TimelineBuilder {
  private(set) var items: [TimelineItem] = []
  private(set) var lastSeq = 0

  /// The reply that streams now, by its ID and the item it is in.
  private var open: (id: String, seq: Int)?
  /// The replies that did some work.
  private var working: Set<String> = []
  // Some historical tool events have a step number to distinguish concurrent calls.
  private var openTools: [(seq: Int, role: String?, name: String, call: String?)] = []
  private var spawns: [String: (item: Int, seq: Int)] = [:]
  private var memories: [String: Int] = [:]
  private var since: String?
  private var lists: [String: Int] = [:]
  private var edits: [String: [CommandRun.Edit]] = [:]
  private var commands: [String: Int] = [:]
  private var older = OlderEvents()

  private func index(of seq: Int) -> Int? {
    items.lastIndex { $0.seq == seq }
  }

  private mutating func push(_ event: EventDto, _ kind: TimelineItem.Kind) {
    items.append(TimelineItem(seq: event.seq, at: event.createdAt, kind: kind))
  }

  /// Events that are not known, such as those of a newer server, have nothing to show.
  mutating func apply(_ event: EventDto) {
    guard event.seq > lastSeq else { return }
    lastSeq = event.seq
    if since == nil { since = event.createdAt }
    let p = event.payload
    switch event.type {
    case "user.message":
      if let kind = Self.sentMessage(event) { push(event, kind) }
      if !p.isTrue("steer") { since = event.createdAt }
    case "agent.message":
      said(event)
    case "agent.tool":
      called(event)
    case "agent.checklist":
      listed(event)
    case "draft":
      drafted(event)
    case "execution":
      ran(event)
    case "publication":
      published(event)
    case "task.status":
      if p["status"]?.string == "queued" { stopped() }
      restarted(p)
    case "step.started":
      stopped()
      older.add(event, to: &items)
    case "repo.resolved":
      // The agent's own choice, partway through a turn, is said by the call that made it.
      if p.truthy("messageId") { break }
      let target = repoTarget(
        tla: p.str("tla", "tlaKey"), repo: p.str("repo", "repoName"),
        slug: p.str("slug", "repoSlug"))
      push(event, .repo(target: target ?? "repository", reason: p.str("reason")))
    case "task.log":
      let kind = p["kind"]?.string
      if kind == "sandbox.stats" || kind == "changes" || kind == "agent.context" { break }
      if let text = p.str("message", "text") {
        push(event, .log(text: text, timing: kind == "agent.timing" || kind == "task.timing"))
      }
    case "task.completed":
      if !completed(event) { older.completed(event, to: &items) }
    case "task.failed":
      push(event, .outcome(outcome: "failed", text: p.str("error", "message", "reason")))
    case "task.cancelled":
      older.cancelled(&items)
      push(event, .outcome(outcome: "cancelled", text: p.str("reason", "message")))
    default:
      older.add(event, to: &items)
    }
  }

  // MARK: Messages

  static func messageFiles(_ event: EventDto) -> MessageFiles? {
    guard let count = event.payload.num("fileCount"), count == count.rounded(), count > 0,
      count <= Double(FileLimits.count)
    else { return nil }
    return MessageFiles(taskId: event.taskId, seq: event.seq, count: Int(count))
  }

  /// What the person sent, or another agent did in their place.
  private static func sentMessage(_ event: EventDto) -> TimelineItem.Kind? {
    let p = event.payload
    let from = p.record("from")
    let sender = from?["kind"]?.string
    if sender == "agent", let from, let id = from.str("taskId"), let text = p["text"]?.string {
      // A sub-agent wrote this, so it does not read as the person's own message.
      return .agentWord(
        AgentWord(
          from: AgentRef(
            taskId: id, name: from.str("name") ?? "Sub-agent", ordinal: from.int("ordinal") ?? 0),
          text: text,
          report: p.decode(AgentWord.Report.self, "report"),
          note: p.isTrue("note")))
    }
    let files = messageFiles(event)
    // Files can come without words.
    guard let text = p.str("text", "message") ?? (files != nil ? "" : nil) else { return nil }
    var sent = SentMessage(text: text)
    sent.steer = p.isTrue("steer")
    sent.automatic = p["source"]?.string == "automatic"
    sent.fromParent = sender == "parent"
    sent.sideChatId = p["sideChatId"]?.string
    sent.approvesPlan = p.int("approvesPlan")
    sent.files = files
    if let from = p.str("previousModel"), let to = p.str("model"), from != to {
      sent.modelChange = ModelChange(from: from, to: to)
    }
    if let from = p.str("previousEffort"), let to = p.str("effort"), from != to,
      Effort.all.contains(from), Effort.all.contains(to)
    {
      sent.effortChange = EffortChange(from: from, to: to)
    }
    return .user(sent)
  }

  /// Any text after this work could be the answer.
  private mutating func worked(_ id: String?, at: String) {
    guard let id else { return }
    working.insert(id)
    change(open: id) { $0.answer = SaidMessage.Answer(id: id, from: $0.text.utf8.count, at: at) }
  }

  private mutating func change(open id: String, _ change: (inout SaidMessage) -> Void) {
    guard let open, open.id == id, let index = index(of: open.seq),
      case .message(var message) = items[index].kind
    else { return }
    change(&message)
    items[index].kind = .message(message)
  }

  /// A fresh lease restarts this same answer. Retire only its abandoned prefix.
  private mutating func restarted(_ p: Payload) {
    guard let open, p["messageId"]?.string == open.id else { return }
    if let index = index(of: open.seq) { items.remove(at: index) }
    self.open = nil
  }

  private mutating func said(_ event: EventDto) {
    let p = event.payload
    guard let id = p.str("messageId"), let text = p["text"]?.string else {
      // An update from an older task.
      if let text = p.str("text", "message", "content") {
        push(event, .message(SaidMessage(role: eventRole(p), text: text)))
      }
      return
    }
    var message = SaidMessage(role: "author", text: text, conversation: true)
    if p.isTrue("note") {
      // The sentence streamed as if it were the answer. It stays where it was said, and a
      // fresh lease no longer takes it away.
      working.insert(id)
      if open?.id == id {
        change(open: id) {
          $0.text = text
          $0.note = id
          $0.answer = nil
        }
        open = nil
      } else {
        message.note = id
        push(event, .message(message))
      }
    } else if open?.id == id {
      change(open: id) {
        if $0.answer?.from == $0.text.utf8.count { $0.answer?.at = event.createdAt }
        $0.text += text
      }
    } else {
      if working.contains(id) {
        message.answer = SaidMessage.Answer(id: id, from: 0, at: event.createdAt)
      }
      open = (id, event.seq)
      push(event, .message(message))
    }
  }

  /// Says whether a reply is what completed. Older tasks end with an outcome instead.
  private mutating func completed(_ event: EventDto) -> Bool {
    let p = event.payload
    let id = p.str("messageId")
    // Cross-repository reads can hold the entire answer until access is rechecked. In that
    // case the completion is the first and only message for this turn.
    if let id, let summary = p["summary"]?.string, p.num("turn") != nil, open?.id != id {
      open = (id, event.seq)
      push(event, .message(SaidMessage(role: "author", text: summary, conversation: true)))
    }
    guard let open, id == open.id else { return false }
    // A turn has one draft, however often the agent rewrote it.
    var skillDraft: String?
    for item in items.reversed() {
      if case .tool(let tool) = item.kind, tool.messageId == open.id, let draft = tool.skillDraft {
        skillDraft = draft
        break
      }
    }
    let citations = (p["citations"]?.array ?? []).compactMap { $0.decode(FileCitation.self) }
    change(open: open.id) {
      let narration = $0.split(at: $0.answer?.from ?? 0).before
        .trimmingCharacters(in: .whitespacesAndNewlines)
      $0.answer = nil
      $0.text = p.str("summary", "message", "reason") ?? $0.text
      $0.completion = SaidMessage.Completion(
        seq: event.seq, at: event.createdAt, id: open.id,
        totalMs: p.record("timing")?.num("totalMs"),
        citations: citations,
        pluginActions: p.strings("pluginActionIds"),
        skillDraft: skillDraft,
        narration: narration.isEmpty ? nil : narration,
        turn: p.int("turn") ?? 1,
        plan: p.decode(Plan.self, "plan"))
    }
    self.open = nil
    return true
  }

  // MARK: Tool calls

  /// The agent starts over or is gone, so what was open will never finish.
  private mutating func stopped() {
    openTools.removeAll()
    spawns.removeAll()
  }

  private static func written(_ event: EventDto) -> WrittenDocument? {
    event.payload.decode(DocumentRef.self, "document").map {
      WrittenDocument(
        ref: $0, saved: event.seq,
        sources: event.payload.decode([DocumentSource].self, "sources") ?? [])
    }
  }

  private mutating func called(_ event: EventDto) {
    let p = event.payload
    let name = p.str("tool", "name") ?? "tool"
    let call = p.str("toolCallId") ?? p.int("stepIndex").map { "step:\($0)" }
    let finished = p["phase"]?.string == "finished"
    let messageId = p.str("messageId")
    if !finished { worked(messageId, at: event.createdAt) }
    switch name {
    case "spawn_agent":
      spawn(event, call: call ?? "", finished: finished)
      return
    case "update_memory":
      remember(event, call: call ?? "", finished: finished)
      return
    case "use_skill":
      if finished, let used = p.str("summary"), !p.isTrue("isError") {
        push(event, .skill(SkillNotice(messageId: messageId, names: [used])))
      }
      return
    default: break
    }
    let role = eventRole(p)
    if finished {
      guard
        let known = openTools.firstIndex(where: {
          $0.role == role && $0.name == name && $0.call == call
        })
      else { return }
      let seq = openTools.remove(at: known).seq
      if let index = index(of: seq), case .tool(var tool) = items[index].kind {
        finish(&tool, event)
        items[index].kind = .tool(tool)
      }
      return
    }
    openTools.append((event.seq, role, name, call))
    push(
      event,
      .tool(
        ToolCall(
          seq: event.seq, at: event.createdAt, messageId: messageId, role: role, name: name,
          summary: p.str("summary", "command", "path") ?? "",
          detail: p.decode(ToolDetail.self, "detail"),
          // A new document opens as soon as it has a title, while the rest is being written.
          document: Self.written(event))))
  }

  private func finish(_ tool: inout ToolCall, _ event: EventDto) {
    let p = event.payload
    let failed = p.isTrue("isError") || p.isTrue("timedOut") || (p.int("exitCode") ?? 0) != 0
    tool.result = ToolResult(
      failed: failed, output: p.str("output", "outputTail"), error: failed ? p.str("error") : nil)
    if let agent = p.decode(AgentRef.self, "agent") { tool.agent = agent }
    if failed { return }
    if let document = Self.written(event) { tool.document = document }
    if let draft = p.record("skillDraft")?.str("id") { tool.skillDraft = draft }
  }

  /// Never folded away with the other calls: these are chats to go and look at.
  private mutating func spawn(_ event: EventDto, call: String, finished: Bool) {
    let p = event.payload
    guard finished else {
      let messageId = p.str("messageId")
      var name = p.str("summary") ?? "Sub-agent"
      if name.hasPrefix("Start sub-agent ") { name.removeFirst("Start sub-agent ".count) }
      let spawned = SpawnedAgent(seq: event.seq, name: name)
      if let last = items.last, case .agents(var item) = last.kind, item.messageId == messageId {
        item.agents.append(spawned)
        items[items.count - 1].kind = .agents(item)
        spawns[call] = (last.seq, event.seq)
      } else {
        push(event, .agents(AgentsItem(messageId: messageId, agents: [spawned])))
        spawns[call] = (event.seq, event.seq)
      }
      return
    }
    guard let known = spawns.removeValue(forKey: call), let index = index(of: known.item),
      case .agents(var item) = items[index].kind,
      let place = item.agents.firstIndex(where: { $0.seq == known.seq })
    else { return }
    if !p.isTrue("isError"), let agent = p.decode(AgentRef.self, "agent") {
      item.agents[place].agent = agent
    } else {
      item.agents[place].failed = true
      item.agents[place].error = p.str("error")
    }
    items[index].kind = .agents(item)
  }

  /// Always in view, like sub-agents: people should notice what is remembered of them.
  private mutating func remember(_ event: EventDto, call: String, finished: Bool) {
    let p = event.payload
    guard finished else {
      memories[call] = event.seq
      push(event, .memory(MemoryNotice(messageId: p.str("messageId"))))
      return
    }
    guard let seq = memories.removeValue(forKey: call), let index = index(of: seq),
      case .memory(var notice) = items[index].kind
    else { return }
    // Nothing was changed. If they asked for it, the answer says why.
    if !p.isTrue("isError"), let update = p.decode(MemoryUpdate.self, "memory") {
      notice.update = update
      items[index].kind = .memory(notice)
    } else {
      items.remove(at: index)
    }
  }

  // MARK: Checklist

  /// The steps the agent sets out to take. Each event holds the whole list of its turn.
  private mutating func listed(_ event: EventDto) {
    guard let checklist = event.payload.decode(Checklist.self), !checklist.steps.isEmpty,
      let messageId = event.payload.str("messageId")
    else { return }
    // The last step is checked off with the answer, so that ends nothing the agent says.
    if !checklist.isDone { worked(messageId, at: event.createdAt) }
    if let seq = lists[messageId], let index = index(of: seq),
      case .checklist(var item) = items[index].kind
    {
      item.checklist = checklist
      items[index].kind = .checklist(item)
      return
    }
    lists[messageId] = event.seq
    push(
      event,
      .checklist(
        ChecklistItem(
          messageId: messageId, checklist: checklist, since: since ?? event.createdAt)))
  }

  // MARK: Commands and edits

  private mutating func change(command id: String, _ change: (inout CommandRun) -> Void) {
    guard let seq = commands[id], let index = index(of: seq),
      case .execution(var run) = items[index].kind, run.result == nil
    else { return }
    change(&run)
    items[index].kind = .execution(run)
  }

  private mutating func drafted(_ event: EventDto) {
    let p = event.payload
    guard let id = p.str("executionId"), let phase = p.str("phase") else { return }
    if let files = p.decode([CommandRun.Edit].self, "files") { edits[id] = files }
    if phase == "restoring" || phase == "editing" || phase == "capturing" {
      change(command: id) {
        $0.draftStep = phase
        $0.phaseAt = event.createdAt
      }
    }
  }

  private mutating func ran(_ event: EventDto) {
    let p = event.payload
    guard let id = p.str("executionId"), let phase = p.str("phase") else { return }
    if phase == "requested" {
      let messageId = p.str("messageId")
      worked(messageId, at: event.createdAt)
      let operation = p.record("operation") ?? [:]
      commands[id] = event.seq
      push(
        event,
        .execution(
          CommandRun(
            id: id, seq: event.seq, at: event.createdAt, messageId: messageId,
            command: operation.str("command") ?? "command", cwd: operation.str("cwd"),
            timeoutSeconds: operation.int("timeoutSeconds"),
            baseline: p.isTrue("baseline"), edits: edits[id], revision: p.str("draftRevision"),
            sha: p.record("revision")?.str("sha") ?? "", headSha: p.str("headSha"),
            folder: p["folder"]?.string, phase: phase)))
      return
    }
    change(command: id) {
      if phase == "output" {
        $0.output += p["text"]?.string ?? ""
        return
      }
      $0.phase = phase
      $0.startingServices = phase == "services" ? p.strings("services") : nil
      if let result = p.decode(CommandOutcome.self, "result") {
        $0.result = result
        return
      }
      $0.phaseAt = event.createdAt
      $0.draftStep = nil
      $0.progress = phase == "setup" ? p.decode(CommandRun.Progress.self, "progress") : nil
      if phase == "copying" {
        $0.setupMs = p.num("setupMs")
        $0.restoreMs = p.num("restoreMs")
      }
    }
  }

  // MARK: Publication

  /// The steps of one publication are one item, which says how far it is.
  private mutating func published(_ event: EventDto) {
    guard let receipt = event.payload.decode(Publication.self) else { return }
    let known = items.lastIndex {
      if case .publication(let item) = $0.kind { item.receipt.id == receipt.id } else { false }
    }
    // One that is part of an answer can have messages and work after its first step.
    if let known, receipt.answer != nil || known == items.count - 1,
      case .publication(var item) = items[known].kind
    {
      item.receipt = receipt
      items[known].kind = .publication(item)
      items[known].at = event.createdAt
    } else {
      push(
        event, .publication(PublicationItem(receipt: receipt, startedAt: event.createdAt)))
    }
  }
}
