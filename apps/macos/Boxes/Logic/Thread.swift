import Foundation

// How a task's history reads: work that is over folds, and what matters stays in view. Follows
// the web app's `lib/thread.ts`.

/// Tool calls, commands and edits of one run, in the order they happened.
struct WorkRun: Equatable {
  enum Row: Equatable, Identifiable {
    case tool(ToolCall)
    case command(CommandRun)

    var id: Int {
      switch self {
      case .tool(let tool): tool.seq
      case .command(let run): run.seq
      }
    }

    var messageId: String? {
      switch self {
      case .tool(let tool): tool.messageId
      case .command(let run): run.messageId
      }
    }

    var at: String {
      switch self {
      case .tool(let tool): tool.at
      case .command(let run): run.at
      }
    }

    var finished: Bool {
      switch self {
      case .tool(let tool): tool.result != nil
      case .command(let run): run.result != nil
      }
    }
  }

  var rows: [Row]

  var tools: [ToolCall] {
    rows.compactMap { if case .tool(let tool) = $0 { tool } else { nil } }
  }

  var commands: [CommandRun] {
    rows.compactMap { if case .command(let run) = $0 { run } else { nil } }
  }

  /// Whether one more call or command belongs to this run.
  fileprivate func takes(_ row: Row) -> Bool {
    guard rows.first?.messageId == row.messageId else { return false }
    if case .tool(let tool) = row, let first = tools.first { return first.role == tool.role }
    return true
  }
}

/// A reply's work in one line, over the reply itself.
struct ChatWork: Equatable {
  var tools: [ToolCall]
  var commands: [CommandRun]
  var seconds: Int
  var citations: [FileCitation]
  var narration: String?
  var checklist: ChecklistItem?
  /// The same work as it was listed before it folded.
  var rows: [ThreadEntry]
}

struct ThreadEntry: Equatable, Identifiable {
  indirect enum Kind: Equatable {
    /// Anything but a tool call, which is always part of a run.
    case item(TimelineItem.Kind)
    case chatWork(ChatWork)
    /// A finished stretch of an older task's work: "Worked for 12s".
    case work(items: [ThreadEntry], durationMs: Double)
    case setup([TimelineItem])
    case tools(WorkRun)
    /// A boundary for timing and grouping tools across passes. Never drawn.
    case agent
    /// What a turn wrote for the reader, each at the version the turn left it at.
    case documents([WrittenDocument])
    case verification([CheckResult])
  }

  var seq: Int
  var at: String
  var kind: Kind

  /// Two rows can stem from one event: a run of calls and the document its first one wrote.
  var id: String {
    let name =
      switch kind {
      case .item: "item"
      case .chatWork: "chatWork"
      case .work: "work"
      case .setup: "setup"
      case .tools: "tools"
      case .agent: "agent"
      case .documents: "documents"
      case .verification: "verification"
      }
    return "\(name):\(seq)"
  }

  /// The event that ended the turn this entry closes.
  fileprivate var end: Int? {
    switch kind {
    case .item(.message(let message)): message.completion?.seq
    case .item(.outcome): seq
    default: nil
    }
  }

  fileprivate var isPublication: Bool {
    if case .item(.publication) = kind { true } else { false }
  }

  /// Whether an entry lists a document that this turn saved.
  fileprivate func holds(_ messageId: String) -> Bool {
    switch kind {
    case .work(let items, _): items.contains { $0.holds(messageId) }
    case .tools(let run):
      run.tools.contains { $0.document != nil && $0.messageId == messageId }
    case .chatWork(let work):
      work.tools.contains { $0.document != nil && $0.messageId == messageId }
    default: false
    }
  }
}

struct ChatThread: Equatable {
  var entries: [ThreadEntry] = []
  /// The run the agent is at. It stands in the line that says what the agent does.
  var current: WorkRun?
  /// The agent is between tool calls with nothing to show yet.
  var thinking = false
  /// Entries from this index on belong to what the agent is at.
  var liveFrom = 0
  /// The list of the turn that is still going. It stands below all of its work.
  var checklist: ChecklistItem?

  /// Where the files saved at `seq` are listed: after everything the turn that saved them came
  /// to. Files that changed after a turn, or without a known time, are listed after the last.
  func filesIndex(seq: Int?, live: Bool) -> Int {
    let ended = seq.flatMap { seq in entries.firstIndex { ($0.end ?? 0) > seq } }
    if ended == nil && !live { return entries.count }
    var at = (ended ?? entries.lastIndex { $0.end != nil } ?? -1) + 1
    // The link to what the turn pushed is part of its answer.
    while at < entries.count, entries[at].isPublication { at += 1 }
    return at
  }
}

enum ThreadBuilder {
  /// Agents sometimes say a line between tool calls. Text after a tool call is taken for the
  /// answer once it is longer than this, or once the turn completes.
  private static let narrationMost = 160
  /// The same while steps of its checklist are open. What it says then is rarely the answer yet.
  private static let narrationMostWorking = 600

  /// Keep brief updates intact. A report usually opens with the result, then lists details.
  static func preview(_ text: String) -> String? {
    let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if body.count <= 320 && body.components(separatedBy: "\n").count <= 5 { return nil }
    var lead = body
    if let range = body.range(of: #"\n\s*\n|\n(?=\s*(?:[-*+] |\d+\. ))"#, options: .regularExpression)
    {
      lead = String(body[..<range.lowerBound])
    }
    if lead.count <= 240 { return lead }
    if let range = lead.range(of: #"^.{1,239}[.!?](?=\s)"#, options: .regularExpression) {
      return String(lead[range])
    }
    return lead
  }

  // MARK: Replies that are over

  /// What a reply that is over did for it.
  private struct Reply {
    var work: [Int] = []
    var checklist: ChecklistItem?
    var checklistAt: String?
    /// The sub-agents it started, wherever in the reply it did.
    var agents: [TimelineItem] = []
    /// One of them wrote back before the reply was given.
    var heardBack = false
    /// What it pushed on the way.
    var pushes: [TimelineItem] = []
  }

  /// The replies that are over, by ID. A streamed message can start before its last tool calls,
  /// so their work is gathered here, and the log itself keeps the order things happened in.
  private static func finishedReplies(_ items: [TimelineItem]) -> [String: Reply] {
    // The last step ends with the answer, so that one alone says nothing.
    var working: Set<String> = []
    for case .checklist(let item) in items.lazy.map(\.kind)
    where item.checklist.steps.count - item.checklist.done > 1 {
      working.insert(item.messageId)
    }
    var replies: [String: Reply] = [:]
    for case .message(let message) in items.lazy.map(\.kind) {
      if let completion = message.completion {
        replies[completion.id] = Reply()
      } else if let answer = message.answer {
        // The work is over when the answer starts, a few seconds before the turn completes.
        let most = working.contains(answer.id) ? narrationMostWorking : narrationMost
        let said = message.split(at: answer.from).after
          .trimmingCharacters(in: .whitespacesAndNewlines)
        if said.utf16.count > most { replies[answer.id] = Reply() }
      }
    }
    guard !replies.isEmpty else { return replies }
    var given: Set<String> = []
    /// By the sub-agent it started.
    var startedBy: [String: String] = [:]
    for (index, item) in items.enumerated() {
      switch item.kind {
      case .message(let message):
        if let note = message.note, replies[note] != nil { replies[note]?.work.append(index) }
        if let id = message.replyId, replies[id] != nil {
          given.insert(id)
          replies[id]?.work.append(index)
        }
      case .checklist(let list):
        replies[list.messageId]?.checklist = list
        replies[list.messageId]?.checklistAt = item.at
      case .publication(let push):
        if let answer = push.receipt.answer { replies[answer]?.pushes.append(item) }
      case .agentWord(let word):
        if let id = startedBy[word.from.taskId], !given.contains(id) {
          replies[id]?.heardBack = true
        }
      case .tool, .execution:
        if let id = item.messageId { replies[id]?.work.append(index) }
      case .agents(let started):
        guard let id = started.messageId, replies[id] != nil else { break }
        replies[id]?.agents.append(item)
        for spawned in started.agents {
          if let agent = spawned.agent { startedBy[agent.taskId] = id }
        }
      default: break
      }
    }
    return replies
  }

  private static func row(_ item: TimelineItem) -> WorkRun.Row? {
    switch item.kind {
    case .tool(let tool): .tool(tool)
    case .execution(let run): .command(run)
    default: nil
    }
  }

  /// One more call or command for the run that the last entry sums up, or the start of a new one.
  private static func gather(_ item: TimelineItem, _ row: WorkRun.Row, into rows: inout [ThreadEntry])
  {
    if case .tools(var run)? = rows.last?.kind, run.takes(row) {
      run.rows.append(row)
      rows[rows.count - 1].kind = .tools(run)
    } else {
      rows.append(ThreadEntry(seq: item.seq, at: item.at, kind: .tools(WorkRun(rows: [row]))))
    }
  }

  /// A turn's work, listed the way it was while the agent was still at it.
  private static func workRows(_ items: [TimelineItem], _ reply: Reply, id: String, narration: String?)
    -> [ThreadEntry]
  {
    var rows: [ThreadEntry] = []
    for index in reply.work {
      let item = items[index]
      if case .message(let message) = item.kind {
        if message.note == id {
          rows.append(ThreadEntry(seq: item.seq, at: item.at, kind: .item(item.kind)))
        } else if let narration {
          rows.append(
            ThreadEntry(
              seq: item.seq, at: item.at,
              kind: .item(
                .message(SaidMessage(role: "author", text: narration, conversation: true)))))
        }
      } else if let row = row(item) {
        gather(item, row, into: &rows)
      }
    }
    return rows
  }

  /// What a reply shows, once it is over: its work in one line, and what it said.
  private static func replied(
    _ items: [TimelineItem], _ item: TimelineItem, _ message: SaidMessage, id: String, _ reply: Reply
  ) -> [ThreadEntry] {
    var entries: [ThreadEntry] = []
    let completion = message.completion
    let seq = completion?.seq ?? item.seq
    let at = completion?.at ?? message.answer?.at ?? item.at
    let citations = completion?.citations ?? []
    let parts = message.split(at: message.answer?.from ?? 0)
    var narration = completion?.narration
    if completion == nil {
      let said = parts.before.trimmingCharacters(in: .whitespacesAndNewlines)
      narration = said.isEmpty ? nil : said
    }
    let work = reply.work.compactMap { row(items[$0]) }
    let run = WorkRun(rows: work)
    let tools = run.tools
    let commands = run.commands
    // With nothing but sub-agents started, what it said first still belongs to the work.
    if !work.isEmpty || !citations.isEmpty || reply.checklist != nil
      || (narration != nil && !reply.agents.isEmpty)
    {
      let began = [tools.first?.at, commands.first?.at, reply.checklistAt]
        .compactMap { Format.millis($0) }.min()
      let elapsed =
        completion?.totalMs
        ?? (Format.millis(at) ?? 0) - (began ?? Format.millis(item.at) ?? 0)
      entries.append(
        ThreadEntry(
          seq: seq, at: at,
          kind: .chatWork(
            ChatWork(
              tools: tools, commands: commands, seconds: max(1, Int((elapsed / 1000).rounded())),
              citations: citations, narration: narration, checklist: reply.checklist,
              rows: workRows(items, reply, id: id, narration: narration)))))
    }
    // The sub-agents it started stay in view, between its work and what it said, unless they
    // are already above something one of them sent.
    if !reply.heardBack, let first = reply.agents.first {
      let all = reply.agents.flatMap { item -> [SpawnedAgent] in
        if case .agents(let started) = item.kind { started.agents } else { [] }
      }
      entries.append(
        ThreadEntry(
          seq: first.seq, at: first.at,
          kind: .item(.agents(AgentsItem(messageId: first.messageId, agents: all)))))
    }
    var said = message
    if completion == nil {
      said.text = String(parts.after.drop(while: \.isWhitespace))
    }
    entries.append(ThreadEntry(seq: item.seq, at: item.at, kind: .item(.message(said))))
    entries += reply.pushes.map { ThreadEntry(seq: $0.seq, at: $0.at, kind: .item($0.kind)) }
    return entries
  }

  // MARK: Rows in order

  /// What ends the work before it, in a turn that is over.
  private static func isSaid(_ kind: TimelineItem.Kind) -> Bool {
    switch kind {
    case .message(let message): message.conversation
    case .outcome, .user, .agentWord, .answer, .question, .pullRequest, .branch: true
    default: false
    }
  }

  /// The rows in the order things happened, with the work that is over folded.
  private struct Rows {
    var entries: [ThreadEntry] = []
    /// Where what the agent is at begins, while it is at something.
    var agentStart: Int?
    /// Where the work since the last thing said begins.
    var workStart = 0

    /// What follows is new work.
    mutating func settle() {
      workStart = entries.count
      agentStart = nil
    }

    mutating func startAgent() {
      if agentStart == nil { agentStart = entries.count }
    }

    mutating func push(_ item: TimelineItem, _ kind: ThreadEntry.Kind? = nil) {
      entries.append(ThreadEntry(seq: item.seq, at: item.at, kind: kind ?? .item(item.kind)))
    }

    /// Sums up everything since the last thing said as one line of finished work.
    mutating func closeWork(_ end: String) {
      guard workStart < entries.count else { return }
      let first = entries[workStart]
      let folded = Array(entries[workStart...])
      entries.removeSubrange(workStart...)
      entries.append(
        ThreadEntry(
          seq: first.seq, at: first.at,
          kind: .work(
            items: folded,
            durationMs: (Format.millis(end) ?? 0) - (Format.millis(first.at) ?? 0))))
    }

    /// Older publication turns included a model-written preview before publication started. Keep
    /// the tool calls, but let the actual receipt answer the request.
    mutating func dropPreview(_ item: TimelineItem, _ push: PublicationItem) {
      guard case .item(.message(let reply))? = entries.last?.kind, reply.completion != nil else {
        return
      }
      var work: ChatWork?
      if entries.count >= 2, case .chatWork(let found) = entries[entries.count - 2].kind {
        work = found
      }
      let asked = entries.count - (work == nil ? 2 : 3)
      guard asked >= 0, case .item(.user(let request)) = entries[asked].kind,
        PublicationPrompts.requests.contains(request.text)
      else { return }
      entries.removeLast()
      if var work {
        let waited = (Format.millis(item.at) ?? 0) - (Format.millis(push.startedAt) ?? 0)
        work.seconds += max(0, Int((waited / 1000).rounded()))
        entries[entries.count - 1].kind = .chatWork(work)
      }
    }

    /// The sub-agents a chat started stay in view. The work before them folds as it would at
    /// anything else said, and the agent is still at work after them.
    mutating func list(_ item: TimelineItem, _ started: AgentsItem, over: Bool) {
      if !over { startAgent() }
      if case .item(.agents(var last))? = entries.last?.kind, last.messageId == started.messageId {
        // Started in the same breath, they are one line.
        last.agents += started.agents
        entries[entries.count - 1].kind = .item(.agents(last))
      } else {
        if over { closeWork(item.at) }
        push(item)
      }
      if over { settle() }
    }

    /// Anything else is a row of its own, or one more of what the last row sums up.
    mutating func add(_ item: TimelineItem, live: Bool) {
      let last = entries.last
      if case .log(_, true) = item.kind {
        agentStart = nil
        return
      }
      var inSetup = false
      if case .setup? = last?.kind { inSetup = true }
      var isSetup = false
      switch item.kind {
      case .repo: isSetup = true
      case .step(let step, _): isSetup = Steps.setup.contains(step)
      case .log: isSetup = inSetup
      default: break
      }
      if isSetup {
        agentStart = nil
        if case .setup(var grouped)? = last?.kind {
          grouped.append(item)
          entries[entries.count - 1].kind = .setup(grouped)
        } else {
          push(item, .setup([item]))
        }
        return
      }
      // The author's closing report and the submitted summary often describe the same pass.
      if case .message(let message) = item.kind, message.submitted,
        case .item(.message(var prior))? = last?.kind, prior.role == "author", !prior.submitted
      {
        let duplicate =
          message.text.trimmingCharacters(in: .whitespacesAndNewlines)
          == prior.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if duplicate || ThreadBuilder.preview(prior.text) != nil {
          prior.submitted = true
          if !duplicate { prior.submission = message.text }
          entries[entries.count - 1].kind = .item(.message(prior))
          agentStart = nil
          return
        }
      }
      if case .step(let step, _) = item.kind {
        let working = Steps.agents.contains(step)
        agentStart = working ? entries.count : nil
        push(item, working ? .agent : step == "verify" ? .verification([]) : nil)
        return
      }
      if let row = ThreadBuilder.row(item) {
        if case .command(let run) = row, run.messageId == nil {
          agentStart = nil
          push(item, .tools(WorkRun(rows: [row])))
          return
        }
        // A chat's reads, edits and commands between two things it said are one line.
        startAgent()
        ThreadBuilder.gather(item, row, into: &entries)
        return
      }
      if case .checks(let checks) = item.kind, case .verification(let known)? = last?.kind {
        entries[entries.count - 1].kind = .verification(known + checks)
        return
      }
      switch item.kind {
      case .message(let message) where !message.submitted: startAgent()
      case .agentWord where agentStart != nil: agentStart = entries.count
      // Guidance, and word from a sub-agent, reach an agent at work without stopping it.
      case .user(let sent) where sent.steer && agentStart != nil: agentStart = entries.count
      case .log: break
      default: agentStart = nil
      }
      push(item)
      // The agent is at it from here, though it may take a while to have anything to show.
      if live, case .user(let sent) = item.kind, !sent.steer { agentStart = entries.count }
    }
  }

  private static func listRows(
    _ items: [TimelineItem], _ replies: [String: Reply], lastOutcome: Int, live: Bool
  ) -> Rows {
    var rows = Rows()
    let lastTurnEnd =
      items.lastIndex { item in
        switch item.kind {
        case .question, .answer: true
        default: item.beginsTurn
        }
      } ?? -1

    for (index, item) in items.enumerated() {
      let over = index <= lastOutcome
      let reply = item.messageId.flatMap { replies[$0] }
      switch item.kind {
      case .memory, .skill, .checklist:
        // Placed once the rest is in order. Until then it only says that the agent is at work.
        if !over { rows.startAgent() }
        continue
      case .agents(let started):
        // A finished reply lists the sub-agents it started. Not once one of those wrote back
        // before the answer: the line that introduces a sub-agent stays above what it sent.
        if let reply, !reply.heardBack { continue }
        rows.list(item, started, over: over)
        continue
      case .publication(let push):
        if let answer = push.receipt.answer {
          // Its link belongs under the answer. Until then the push is one step of the work.
          if replies[answer] != nil { continue }
          if live && index > lastTurnEnd {
            rows.startAgent()
            continue
          }
        }
        rows.dropPreview(item, push)
        rows.push(item)
        rows.settle()
        continue
      case .message(let message):
        // What it said along the way is listed with the work, under the line that sums it up.
        if let note = message.note, replies[note] != nil { continue }
        if let id = message.replyId, let finished = replies[id] {
          rows.entries += replied(items, item, message, id: id, finished)
          rows.settle()
          continue
        }
      default:
        if reply != nil { continue }
      }
      if over && isSaid(item.kind) {
        var end = item.at
        if case .answer(let requestedAt, _, _) = item.kind, let requestedAt { end = requestedAt }
        rows.closeWork(end)
        // A turn that broke off or was stopped still shows how far it came.
        if case .outcome = item.kind, let left = openChecklist(items[..<index], replies) {
          rows.entries.append(left)
        }
        rows.push(item)
        rows.settle()
        continue
      }
      if case .message(var message) = item.kind, let answer = message.answer, live,
        index > lastTurnEnd
      {
        // Text that may yet prove to be the answer is held back until that is known.
        rows.startAgent()
        message.text = message.split(at: answer.from).before
        if !message.text.allSatisfy(\.isWhitespace) { rows.push(item, .item(.message(message))) }
        continue
      }
      rows.add(item, live: live)
    }
    return rows
  }

  /// The checklist of the last turn, while that has neither ended nor been answered.
  private static func openChecklist(_ items: ArraySlice<TimelineItem>, _ replies: [String: Reply])
    -> ThreadEntry?
  {
    for item in items.reversed() {
      if item.beginsTurn { return nil }
      if case .checklist(let list) = item.kind {
        return replies[list.messageId] == nil
          ? ThreadEntry(seq: item.seq, at: item.at, kind: .item(item.kind)) : nil
      }
    }
    return nil
  }

  // MARK: Notices

  /// One notice for each reply that used skills. A turn that started again used the same ones.
  private static func usedSkills(_ items: [TimelineItem]) -> [(TimelineItem, SkillNotice)] {
    var notices: [(TimelineItem, SkillNotice)] = []
    for item in items {
      guard case .skill(let notice) = item.kind else { continue }
      if let id = notice.messageId, let known = notices.firstIndex(where: { $0.1.messageId == id }) {
        for name in notice.names where !notices[known].1.names.contains(name) {
          notices[known].1.names.append(name)
        }
      } else {
        notices.append((item, notice))
      }
    }
    return notices
  }

  /// One notice for each reply that changed memory, however many calls that took. A call that
  /// never finished is still at it only after `ended`, where the last turn that is over ends.
  private static func memoryNotices(_ items: [TimelineItem], ended: Int) -> [(
    TimelineItem, MemoryNotice
  )] {
    var notices: [(TimelineItem, MemoryNotice)] = []
    for (index, item) in items.enumerated() {
      guard case .memory(let notice) = item.kind, notice.update != nil || index > ended else {
        continue
      }
      guard let id = notice.messageId,
        let known = notices.firstIndex(where: { $0.1.messageId == id })
      else {
        notices.append((item, notice))
        continue
      }
      guard let update = notice.update else { continue }
      if var before = notices[known].1.update {
        for id in update.saved where !before.saved.contains(id) { before.saved.append(id) }
        before.forgotten += update.forgotten
        notices[known].1.update = before
      } else {
        notices[known].1.update = update
      }
    }
    return notices
  }

  /// The documents each turn saved, under the tool call that saved its first.
  private static func writtenDocuments(_ items: [TimelineItem]) -> [(
    messageId: String, item: TimelineItem, documents: [WrittenDocument]
  )] {
    var turns: [(messageId: String, item: TimelineItem, documents: [WrittenDocument])] = []
    for item in items {
      guard case .tool(let tool) = item.kind, let document = tool.document,
        let messageId = tool.messageId
      else { continue }
      guard let turn = turns.firstIndex(where: { $0.messageId == messageId }) else {
        turns.append((messageId, item, [document]))
        continue
      }
      if let known = turns[turn].documents.firstIndex(where: { $0.id == document.id }) {
        turns[turn].documents[known] = document
      } else {
        turns[turn].documents.append(document)
      }
    }
    return turns
  }

  /// What a finished reply lists above what it says.
  private static func isReplyWork(_ kind: ThreadEntry.Kind) -> Bool {
    switch kind {
    case .chatWork, .item(.agents): true
    default: false
    }
  }

  // MARK: Build

  /// Folds routine activity. While `live`, text that may yet prove to be the answer is held
  /// back until that is known.
  static func build(_ items: [TimelineItem], live: Bool) -> ChatThread {
    let replies = finishedReplies(items)
    // A follow-up can be live while earlier turns are already finished.
    let lastOutcome =
      items.lastIndex { if case .outcome = $0.kind { true } else { false } } ?? -1
    let rows = listRows(items, replies, lastOutcome: lastOutcome, live: live)
    var entries = rows.entries

    var thinking = items.isEmpty
    if let start = rows.agentStart {
      thinking = !entries[min(start, entries.count)...].contains { entry in
        switch entry.kind {
        case .item(.agents(let started)):
          started.agents.contains { $0.agent == nil && !$0.failed }
        case .tools(let run): run.rows.contains { !$0.finished }
        default: false
        }
      }
    }

    var liveFrom = rows.agentStart ?? items.count
    /// Puts something among the rows, before what the agent is at if it is settled.
    func insert(_ index: Int, _ entry: ThreadEntry, settled: Bool) {
      entries.insert(entry, at: index)
      if settled { liveFrom += 1 }
    }
    /// Where a reply says something, or where it will: after whatever came before.
    func place(_ messageId: String?, seq: Int) -> (answered: Bool, index: Int) {
      let answered = messageId.map { replies[$0] != nil } ?? false
      let at = entries.firstIndex { entry in
        guard answered else { return entry.seq > seq }
        if case .item(.message(let message)) = entry.kind { return message.replyId == messageId }
        return false
      }
      return (answered && at != nil, at ?? entries.count)
    }
    // The skills a reply used stand above the work it did by them.
    for (item, notice) in usedSkills(items) {
      let place = place(notice.messageId, seq: item.seq)
      var index = place.index
      if place.answered {
        while index > 0, isReplyWork(entries[index - 1].kind) { index -= 1 }
      }
      insert(
        index, ThreadEntry(seq: item.seq, at: item.at, kind: .item(.skill(notice))),
        settled: index < liveFrom)
    }
    // What a reply changed in memory stands between its work and what it says.
    var updating = false
    for (item, notice) in memoryNotices(items, ended: live ? lastOutcome : items.count) {
      if notice.update == nil { updating = true }
      let index = place(notice.messageId, seq: item.seq).index
      insert(
        index, ThreadEntry(seq: item.seq, at: item.at, kind: .item(.memory(notice))),
        settled: index < liveFrom)
    }
    // What a turn wrote stays in view right after its work, above what the turn says of it.
    for (messageId, item, documents) in writtenDocuments(items) {
      if let at = entries.lastIndex(where: { $0.holds(messageId) }) {
        insert(
          at + 1, ThreadEntry(seq: item.seq, at: item.at, kind: .documents(documents)),
          settled: at < liveFrom)
      }
    }
    let current = live ? takeCurrent(&entries, liveFrom: liveFrom) : nil
    var checklist: ChecklistItem?
    if case .item(.checklist(let list))? = openChecklist(items[...], replies)?.kind {
      checklist = list
    }
    return ChatThread(
      entries: entries, current: current, thinking: thinking && !updating, liveFrom: liveFrom,
      checklist: checklist)
  }

  /// Takes the run of calls that nothing was said after out of the rows. It would otherwise come
  /// and go above what stands below it as each call starts and ends. It settles once something
  /// follows.
  private static func takeCurrent(_ entries: inout [ThreadEntry], liveFrom: Int) -> WorkRun? {
    // What it wrote or remembered on the way is in view by itself.
    let at = entries.lastIndex { entry in
      switch entry.kind {
      case .documents, .item(.memory): false
      default: true
      }
    }
    guard let at, at >= liveFrom, case .tools(let run) = entries[at].kind else { return nil }
    entries.remove(at: at)
    return run
  }
}

/// What each publish button says to the agent for the person, and what "Not now" says instead.
enum PublicationPrompts {
  static let commit = "Commit these changes with a clear message and push them."
  static let git = "Push these changes to a new branch with a clear commit message."
  static let github = "Open a pull request with these changes."
  static let gitlab = "Open a merge request with these changes."

  static func refusal(_ prompt: String) -> String {
    switch prompt {
    case commit: "Don’t commit and push these changes yet."
    case git: "Don’t push these changes yet."
    case github: "Don’t open a pull request yet."
    default: "Don’t open a merge request yet."
    }
  }

  /// With what the buttons used to say, for the chats that have it.
  static let requests: Set<String> = [
    commit, git, github, gitlab,
    "Commit and push the current changes to the existing branch.",
    "Push the current changes to a new branch.",
    "Create a pull request for the current changes.",
    "Create a merge request for the current changes.",
  ]
}
