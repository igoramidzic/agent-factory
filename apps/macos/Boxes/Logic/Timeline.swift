import Foundation

// What a task's events say happened, one item per thing worth a row. Pure: events in, items
// out. Event payloads are not part of the API contract, so every field is read defensively.
// This follows the web app's timeline so both show a chat the same way.

struct ToolResult: Equatable {
  var status: String
  var failed: Bool
  var durationMs: Double?
  var output: String?
}

struct ToolCall: Equatable, Identifiable {
  var seq: Int
  var at: String
  var role: String?
  var name: String
  var summary: String
  var result: ToolResult?

  var id: Int { seq }
}

struct CheckResult: Equatable {
  var command: String
  var passed: Bool
  var failedOnBase: Bool
  var durationMs: Double?
  var output: String?
}

struct Finding: Equatable {
  var id: String?
  var severity: String
  var title: String
  var location: String?
}

struct ReviewRound: Equatable {
  var round: Int?
  var maxRounds: Int?
  var verdict: String?
  var advisory: Bool
  var summary: String?
  var findings: [Finding]
}

struct AnsweredQuestion: Equatable {
  var question: String
  var answer: String
  var note: String?
}

struct AgentMessage: Equatable {
  var role: String?
  var text: String
  /// A chat answer, as opposed to a progress update from a box.
  var conversation = false
  var submitted = false
  var submission: String?
}

struct CommandRun: Equatable {
  var id: String
  var command: String
  var cwd: String?
  var baseline: Bool
  var sha: String
  var phase: String
  var output: String = ""
  var finished = false
  var exitCode: Int?
  var durationMs: Double?
  var failure: String?
}

struct Publication: Equatable {
  var id: String
  var phase: String
  var branch: String
  var target: String
  var repository: String
  var commit: String?
  var pushed: Bool
  var linkURL: String?
  var linkNumber: Int?
}

struct ModelChange: Equatable {
  var from: String
  var to: String
}

struct EffortChange: Equatable {
  var from: String
  var to: String
}

struct TimelineItem: Equatable, Identifiable {
  enum Kind: Equatable {
    case step(step: String, detail: String?)
    case message(AgentMessage)
    case tool(ToolCall)
    case checks([CheckResult])
    case review(ReviewRound)
    case user(
      text: String, steer: Bool, automatic: Bool, modelChange: ModelChange?,
      effortChange: EffortChange?)
    case question(String)
    case answer(requestedAt: String?, text: String?, responses: [AnsweredQuestion])
    case repo(target: String, reason: String?)
    case pullRequest(updated: Bool, url: String?, number: Int?)
    case branch(updated: Bool, branch: String, url: String?)
    case log(text: String, timing: Bool)
    case outcome(outcome: String, text: String?)
    case execution(CommandRun)
    case publication(Publication)
  }

  var seq: Int
  var at: String
  var kind: Kind

  var id: Int { seq }
}

enum Steps {
  /// What each pipeline step is called on screen.
  static let labels: [String: String] = [
    "inspect": "Inspecting files",
    "answer": "Answering",
    "publication.preparing": "Checking the draft",
    "publication.queued": "Waiting to publish",
    "publication.pushing": "Pushing the commit",
    "publication.pushed": "Checking the branch",
    "publication.creating": "Opening the draft request",
    "publication.finishing": "Finishing publication",
    "publication.reconciling": "Checking the remote",
    "draft.requested": "Requesting edits",
    "draft.restoring": "Restoring draft",
    "draft.editing": "Editing files",
    "draft.capturing": "Checking changes",
    "draft.checkpoint": "Preparing answer",
    "draft.saving": "Saving draft",
    "draft.failed": "Edit interrupted",
    "draft.partial": "Partial work available",
    "draft.conflict": "Branch changed",
    "execution.requested": "Requesting a box",
    "execution.queued": "Waiting for a free box",
    "execution.provisioning": "Preparing a box",
    "execution.checkout": "Checking out the repository",
    "execution.setup": "Preparing dependencies",
    "execution.copying": "Copying workspace",
    "execution.services": "Starting test services",
    "execution.reused": "Reusing prepared workspace",
    "execution.running": "Running command",
    "execution.completed": "Reading results",
    "execution.failed": "Reading results",
    "execution.released": "Reading results",
    "execution.continuing": "Continuing answer",
    "idle": "Idle",
    "container": "Starting a box",
    "resolve": "Checking the repository",
    "workspace": "Setting up the sandbox",
    "setup": "Installing dependencies",
    "implement": "Writing the change",
    "verify": "Running checks",
    "review": "Reviewing",
    "publish": "Opening the merge request",
  ]

  /// Steps that get a task ready to work, before the author starts writing.
  static let setup: Set<String> = ["container", "resolve", "workspace", "setup"]

  static let agent: [String: String] = ["implement": "author", "review": "reviewer"]

  /// The one thing a queued or running task is doing now, in words.
  static func nowDoing(_ task: TaskDto, step: String?) -> String {
    if task.isConversation {
      if let step,
        step == "inspect" || step.hasPrefix("execution.") || step.hasPrefix("draft.")
          || step.hasPrefix("publication."),
        let label = labels[step]
      {
        return label
      }
      return task.status == "queued" ? "Waiting to answer" : "Answering"
    }
    if task.status == "queued" {
      return step == "container" ? "Starting a box" : "Waiting for a free box"
    }
    guard let step, step != "container" else { return "Starting" }
    return labels[step] ?? step
  }
}

private func role(of payload: Payload) -> String? {
  guard let role = payload.str("role", "agent") else { return nil }
  return role == "author" || role == "reviewer" ? role : nil
}

private func toolResult(_ p: Payload) -> ToolResult {
  let exitCode = p.int("exitCode")
  let timedOut = p.isTrue("timedOut")
  let isError = p.isTrue("isError")
  return ToolResult(
    status: timedOut ? "timed out" : exitCode.map { "exit \($0)" } ?? (isError ? "error" : "ok"),
    failed: timedOut || isError || (exitCode ?? 0) != 0,
    durationMs: p.num("durationMs"),
    output: p.str("outputTail")
  )
}

private func checkResult(_ p: Payload) -> CheckResult {
  CheckResult(
    command: p.str("command") ?? "check",
    passed: p.isTrue("passed"),
    failedOnBase: p.isTrue("failedOnBase"),
    durationMs: p.num("durationMs"),
    output: p.str("output")
  )
}

private func reviewRound(_ p: Payload) -> ReviewRound {
  ReviewRound(
    round: p.int("round"),
    maxRounds: p.int("maxRounds"),
    verdict: p.str("verdict"),
    advisory: p.isTrue("advisory"),
    summary: p.str("summary"),
    findings: p.records("findings").map { finding in
      let file = finding.str("file")
      let line = finding.int("line")
      return Finding(
        id: finding.str("id", "findingId"),
        severity: finding.str("severity") ?? "?",
        title: finding.str("title") ?? "(untitled)",
        location: file.map { $0 + (line.map { ":\($0)" } ?? "") }
      )
    }
  )
}

private func stepDetail(_ p: Payload) -> String? {
  var parts: [String] = []
  if let round = p.int("round") {
    parts.append("round \(round)" + (p.int("maxRounds").map { " of \($0)" } ?? ""))
  }
  if p.isTrue("advisory") { parts.append("advisory") }
  if let pass = p.int("pass"), pass > 1 { parts.append("pass \(pass)") }
  if let repo = p.str("repo") { parts.append(repo) }
  return parts.isEmpty ? nil : parts.joined(separator: ", ")
}

/// Multi-question clarifications are saved as Markdown prompts and a numbered reply.
private func clarificationResponses(prompt: String, text: String) -> [AnsweredQuestion]? {
  let pieces = prompt.components(separatedBy: "\n\n**")
  guard pieces.count >= 2 else { return nil }
  var questions: [String] = []
  for (index, piece) in pieces.enumerated() {
    let block = index == 0 ? piece : "**" + piece
    let heading = block.components(separatedBy: "\n\n- ")[0]
    guard heading.hasPrefix("**"), heading.hasSuffix("**"), heading.count >= 4 else { return nil }
    questions.append(String(heading.dropFirst(2).dropLast(2)))
  }
  var answers: [String] = []
  for line in text.components(separatedBy: "\n") {
    if line.range(of: #"^\d+\. "#, options: .regularExpression) != nil || answers.isEmpty {
      answers.append(line)
    } else {
      answers[answers.count - 1] += "\n" + line
    }
  }
  let numbered =
    answers.count == questions.count
    && answers.enumerated().allSatisfy { $1.hasPrefix("\($0 + 1). ") }
  guard numbered else {
    return [AnsweredQuestion(question: questions.joined(separator: "\n\n"), answer: text)]
  }
  return zip(questions, answers).map { question, answer in
    AnsweredQuestion(
      question: question,
      answer: answer.replacingOccurrences(of: #"^\d+\. "#, with: "", options: .regularExpression)
    )
  }
}

/// Builds the timeline one event at a time, so a live chat only pays for what is new.
struct TimelineBuilder {
  private(set) var items: [TimelineItem] = []
  private(set) var lastSeq = 0

  private var titles: [String: String] = [:]
  private var pending: (id: String, payload: Payload, seq: Int)?
  private var commands: [String: Int] = [:]
  private var submission: Int?
  private var answer: (id: String, seq: Int)?
  // Some historical tool events have a step number to distinguish concurrent calls.
  private var openTools: [(seq: Int, role: String?, name: String, key: String?)] = []

  private func index(of seq: Int) -> Int? {
    items.lastIndex { $0.seq == seq }
  }

  private mutating func push(_ event: EventDto, _ kind: TimelineItem.Kind) {
    items.append(TimelineItem(seq: event.seq, at: event.createdAt, kind: kind))
  }

  mutating func apply(_ event: EventDto) {
    guard event.seq > lastSeq else { return }
    lastSeq = event.seq
    let p = event.payload
    if event.type == "step.started"
      || (event.type == "task.status" && p["status"]?.string == "queued")
    {
      openTools.removeAll()
    }

    switch event.type {
    case "publication":
      guard let id = p.str("id"), let phase = p.str("phase") else { break }
      let link = p.record("link")
      if case .publication(let prior)? = items.last?.kind, prior.id == id { items.removeLast() }
      push(
        event,
        .publication(
          Publication(
            id: id,
            phase: phase,
            branch: p.str("branch") ?? "",
            target: p.str("target") ?? "",
            repository: p.str("repository") ?? "",
            commit: p.str("commit"),
            pushed: p.isTrue("pushed"),
            linkURL: link?.str("url"),
            linkNumber: link?.int("number")
          )))

    case "execution":
      guard let id = p.str("executionId"), let phase = p.str("phase") else { break }
      if phase == "requested" {
        let operation = p.record("operation") ?? [:]
        commands[id] = event.seq
        push(
          event,
          .execution(
            CommandRun(
              id: id,
              command: operation.str("command") ?? "command",
              cwd: operation.str("cwd"),
              baseline: p.isTrue("baseline"),
              sha: p.record("revision")?.str("sha") ?? "",
              phase: phase
            )))
      } else if let seq = commands[id], let index = index(of: seq),
        case .execution(var run) = items[index].kind, !run.finished
      {
        if phase == "output" {
          run.output += p["text"]?.string ?? ""
        } else if let result = p.record("result") {
          run.phase = phase
          run.finished = true
          run.exitCode = result.int("exitCode")
          run.durationMs = result.num("durationMs")
          run.failure = result.str("failure")
          if run.output.isEmpty {
            run.output = [result.str("stdout"), result.str("stderr")]
              .compactMap { $0 }
              .joined(separator: "\n")
          }
        } else {
          run.phase = phase
        }
        items[index].kind = .execution(run)
      }

    case "step.started":
      push(event, .step(step: p.str("step", "name") ?? "step", detail: stepDetail(p)))

    case "step.finished":
      // Some agents submit without any progress messages. Show their work during review.
      if p["step"]?.string == "implement", let text = p.str("summary") {
        submission = event.seq
        push(event, .message(AgentMessage(role: "author", text: text, submitted: true)))
      }

    case "task.status":
      // A fresh lease restarts this same answer. Retire only its abandoned prefix.
      if let current = answer, p["messageId"]?.string == current.id {
        if let index = index(of: current.seq) { items.remove(at: index) }
        answer = nil
      }

    case "agent.message":
      if let id = p.str("messageId"), let delta = p["text"]?.string {
        if let current = answer, current.id == id, let index = index(of: current.seq),
          case .message(var message) = items[index].kind
        {
          message.text += delta
          items[index].kind = .message(message)
        } else {
          answer = (id, event.seq)
          push(event, .message(AgentMessage(role: "author", text: delta, conversation: true)))
        }
      } else if let text = p.str("text", "message", "content") {
        push(event, .message(AgentMessage(role: role(of: p), text: text)))
      }

    case "agent.tool":
      let toolRole = role(of: p)
      let name = p.str("tool", "name") ?? "tool"
      let key = p.str("toolCallId") ?? p.int("stepIndex").map { "step:\($0)" }
      if p["phase"]?.string == "finished" {
        guard
          let open = openTools.firstIndex(where: {
            $0.role == toolRole && $0.name == name && $0.key == key
          })
        else { break }
        let seq = openTools.remove(at: open).seq
        if let index = index(of: seq), case .tool(var tool) = items[index].kind {
          tool.result = toolResult(p)
          items[index].kind = .tool(tool)
        }
      } else {
        openTools.append((event.seq, toolRole, name, key))
        push(
          event,
          .tool(
            ToolCall(
              seq: event.seq,
              at: event.createdAt,
              role: toolRole,
              name: name,
              summary: p.str("summary", "command", "path") ?? ""
            )))
      }

    case "verify.result":
      if case .checks(var checks)? = items.last?.kind {
        checks.append(checkResult(p))
        items[items.count - 1].kind = .checks(checks)
      } else {
        push(event, .checks([checkResult(p)]))
      }

    case "review.round":
      let review = reviewRound(p)
      for finding in review.findings {
        if let id = finding.id { titles[id] = finding.title }
      }
      push(event, .review(review))

    case "user.message":
      guard let text = p.str("text", "message") else { break }
      let steer = p.isTrue("steer")
      var change: ModelChange?
      if let from = p.str("previousModel"), let to = p.str("model"), from != to {
        change = ModelChange(from: from, to: to)
      }
      var effort: EffortChange?
      if let from = p.str("previousEffort"), let to = p.str("effort"), from != to,
        Effort.all.contains(from), Effort.all.contains(to)
      {
        effort = EffortChange(from: from, to: to)
      }
      push(
        event,
        .user(
          text: text,
          steer: steer,
          automatic: p["source"]?.string == "automatic",
          modelChange: change,
          effortChange: effort
        ))

    case "input.requested":
      pending = p.str("inputId").map { ($0, p, event.seq) }
      push(event, .question(p.str("question") ?? "Waiting for input"))

    case "input.answered":
      let id = p.str("inputId")
      let request = pending?.id == id ? pending : nil
      let reply = p.record("answer") ?? p
      let responses = answeredQuestions(reply, request: request?.payload)
      var requestedAt: String?
      if !responses.isEmpty, let request, let index = index(of: request.seq) {
        requestedAt = items.remove(at: index).at
      }
      if request != nil { pending = nil }
      let decided = reply["decisions"]?.array != nil
      push(
        event,
        .answer(
          requestedAt: requestedAt,
          text: !responses.isEmpty && !decided ? nil : reply.str("text", "choice", "answer"),
          responses: responses
        ))

    case "repo.resolved":
      if p.truthy("messageId") { break }
      let target = repoTarget(
        tla: p.str("tla", "tlaKey"),
        repo: p.str("repo", "repoName"),
        slug: p.str("slug", "repoSlug")
      )
      push(event, .repo(target: target ?? "repository", reason: p.str("reason")))

    case "pr.opened", "pr.updated":
      push(
        event,
        .pullRequest(
          updated: event.type == "pr.updated", url: p.str("url"), number: p.int("number")))

    case "branch.pushed":
      push(
        event,
        .branch(
          updated: p.isTrue("updated"), branch: p.str("branch") ?? "branch", url: p.str("url")))

    case "task.log":
      let kind = p["kind"]?.string
      if kind == "sandbox.stats" || kind == "changes" || kind == "agent.context" { break }
      if let text = p.str("message", "text") {
        push(event, .log(text: text, timing: kind == "agent.timing" || kind == "task.timing"))
      }

    case "task.completed":
      let summary = p.str("summary", "message", "reason")
      if let current = answer, p["messageId"]?.string == current.id {
        if let summary, let index = index(of: current.seq),
          case .message(var message) = items[index].kind
        {
          message.text = summary
          items[index].kind = .message(message)
        }
        answer = nil
        break
      }
      // Move the last submission to the final reply when the pipeline repeats it.
      if let seq = submission, let index = index(of: seq),
        case .message(let reply) = items[index].kind, reply.text == summary
      {
        items.remove(at: index)
      }
      submission = nil
      // A no-changes reason often repeats the reply. A patch reason can explain why it
      // wasn't published.
      let reason = p.record("result")?.str("reason")
      var text = summary ?? reason
      if let summary, let reason,
        summary.trimmingCharacters(in: .whitespacesAndNewlines)
          != reason.trimmingCharacters(in: .whitespacesAndNewlines)
      {
        text = summary + "\n\n" + reason
      }
      push(event, .outcome(outcome: "completed", text: text))

    case "task.failed":
      push(event, .outcome(outcome: "failed", text: p.str("error", "message", "reason")))

    case "task.cancelled":
      // A recovered clarification used to end in a completion event.
      if let last = items.last, case .outcome("completed", let text) = last.kind {
        items[items.count - 1].kind = .message(AgentMessage(role: "author", text: text ?? ""))
      }
      push(event, .outcome(outcome: "cancelled", text: p.str("reason", "message")))

    default:
      // task.created and types from a newer server: nothing to show.
      break
    }
  }

  private func answeredQuestions(_ answer: Payload, request: Payload?) -> [AnsweredQuestion] {
    let question = request?.str("question")
    if answer["decisions"]?.array != nil {
      return answer.records("decisions").compactMap { decision in
        guard let id = decision.str("findingId"), let choice = decision.str("decision"),
          choice == "fix" || choice == "accept"
        else { return nil }
        let note = decision.str("note")
        return AnsweredQuestion(
          question: titles[id] ?? id,
          answer: choice == "accept" ? "Keep as is" : (note ?? "Fix it"),
          note: choice == "accept" ? note : nil
        )
      }
    }
    let choice = answer.str("choice")
    let option = request?.records("options").first { $0["id"]?.string == choice }
    let label = option?.str("label") ?? choice
    let text = answer.str("text", "answer")
    if request?["kind"]?.string == "clarification", let question, let text, label == nil,
      let responses = clarificationResponses(prompt: question, text: text)
    {
      return responses
    }
    guard let question, let value = label ?? text else { return [] }
    return [AnsweredQuestion(question: question, answer: value, note: label != nil ? text : nil)]
  }
}

// MARK: - Activity

struct QueuedMessage: Equatable, Identifiable {
  var seq: Int
  var text: String
  var model: String?
  var effort: String?

  var id: Int { seq }
}

/// How full the active agent's context is.
struct AgentContext: Equatable {
  var role: String
  var limit: Int
  var used: Int
}

struct ChangeCounts: Equatable {
  var files: Int
  var additions: Int
  var deletions: Int
}

/// The live summary of a chat: what it is doing now and what is waiting.
struct Activity: Equatable {
  var queuedMessages: [QueuedMessage] = []
  var context: AgentContext?
  /// The step in progress, as the pipeline names it.
  var step: String?
  var stepStartedAt: String?
  var agent: String?
  var changes: ChangeCounts?

  mutating func apply(_ event: EventDto) {
    let p = event.payload
    switch event.type {
    case "message.queued":
      if let text = p["text"]?.string {
        let effort = p["effort"]?.string
        queuedMessages.append(
          QueuedMessage(
            seq: event.seq,
            text: text,
            model: p.str("model"),
            effort: Effort.all.contains(effort ?? "") ? effort : nil
          ))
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
    case "publication":
      if let phase = p.str("phase") { step = "publication." + phase }
    case "draft":
      if let phase = p.str("phase") {
        step = "draft." + phase
        stepStartedAt = event.createdAt
      }
    case "execution":
      if let phase = p.str("phase"), phase != "output" {
        step = "execution." + phase
        stepStartedAt = event.createdAt
      }
    case "step.started":
      let name = p.str("step", "name") ?? "step"
      context = nil
      step = name
      stepStartedAt = event.createdAt
      agent = Steps.agent[name]
    case "agent.message":
      if let role = role(of: p) { agent = role }
    case "agent.tool":
      if let role = role(of: p) { agent = role }
      if p.truthy("messageId") {
        step = p["phase"]?.string == "finished" ? "answer" : "inspect"
      }
    case "step.finished":
      context = nil
    case "task.status":
      if p["status"]?.string != "running" { context = nil }
    case "task.log":
      switch p["kind"]?.string {
      case "agent.context":
        if let role = p.str("role"), let limit = p.int("limit"), let used = p.int("used"),
          limit > 0, role == agent || agent == nil
        {
          context = AgentContext(role: role, limit: limit, used: used)
        }
      case "agent.timing":
        context = nil
      case "changes":
        changes = ChangeCounts(
          files: p.int("files") ?? 0,
          additions: p.int("additions") ?? 0,
          deletions: p.int("deletions") ?? 0
        )
      default:
        break
      }
    case "input.requested", "task.completed", "task.failed", "task.cancelled":
      if event.type == "task.cancelled" { queuedMessages = [] }
      // Nobody is working any more.
      context = nil
      step = nil
      agent = nil
    default:
      break
    }
  }
}
