import Foundation

// What only the history of a task from before chats has. Such a task ran in steps, where a
// second agent reviewed the work, could ask the requester, and opened its request by itself.
// Follows the web app's `lib/older-events.ts`.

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

enum Steps {
  /// What the steps of a task from before chats are called on screen.
  static let labels: [String: String] = [
    "container": "Starting a box",
    "resolve": "Checking the repository",
    "workspace": "Setting up the sandbox",
    "setup": "Installing dependencies",
    "implement": "Writing the change",
    "verify": "Running checks",
    "review": "Reviewing",
    "publish": "Opening the merge request",
  ]

  /// Steps that got a task ready to work, before the author started writing.
  static let setup: Set<String> = ["container", "resolve", "workspace", "setup"]

  /// The steps in which an agent worked.
  static let agents: Set<String> = ["implement", "review"]
}

struct OlderEvents {
  /// A choice between two reviews of the same point, as it was put to the requester.
  private struct DecisionPrompt {
    var question: String
    var accept: String
    var fix: String
  }

  private var titles: [String: String] = [:]
  private var prompts: [String: DecisionPrompt] = [:]
  private var asked: (id: String, payload: Payload, seq: Int)?
  private var submission: Int?

  mutating func add(_ event: EventDto, to items: inout [TimelineItem]) {
    let p = event.payload
    func push(_ kind: TimelineItem.Kind) {
      items.append(TimelineItem(seq: event.seq, at: event.createdAt, kind: kind))
    }
    switch event.type {
    case "step.started":
      push(.step(step: p.str("step", "name") ?? "step", detail: Self.stepDetail(p)))
    case "step.finished":
      // Some agents submit without any progress messages. Show their work during review.
      guard p["step"]?.string == "implement", let text = p.str("summary") else { break }
      submission = event.seq
      push(.message(SaidMessage(role: "author", text: text, submitted: true)))
    case "verify.result":
      if case .checks(var checks)? = items.last?.kind {
        checks.append(Self.checkResult(p))
        items[items.count - 1].kind = .checks(checks)
      } else {
        push(.checks([Self.checkResult(p)]))
      }
    case "review.round":
      let review = Self.reviewRound(p)
      for finding in review.findings {
        if let id = finding.id { titles[id] = finding.title }
      }
      for entry in p.records("decisionPrompts") {
        if let id = entry.str("findingId"), let question = entry.str("question"),
          let accept = entry.str("accept"), let fix = entry.str("fix")
        {
          prompts[id] = DecisionPrompt(question: question, accept: accept, fix: fix)
        }
      }
      push(.review(review))
    case "draft.confirmed":
      if let text = p.str("text") { push(.user(SentMessage(text: text))) }
    case "input.requested":
      asked = p.str("inputId").map { ($0, p, event.seq) }
      push(.question(p.str("question") ?? "Waiting for input"))
    case "input.answered":
      let id = p.str("inputId")
      let request = asked?.id == id ? asked : nil
      let reply = p.record("answer") ?? p
      let responses = answeredQuestions(reply, request: request?.payload)
      // The question is a part of its answer, unless nothing in the answer refers to it.
      var requestedAt: String?
      if !responses.isEmpty, let request,
        let index = items.lastIndex(where: { $0.seq == request.seq })
      {
        requestedAt = items.remove(at: index).at
      }
      if request != nil { asked = nil }
      let decided = reply["decisions"]?.array != nil
      push(
        .answer(
          requestedAt: requestedAt,
          text: !responses.isEmpty && !decided ? nil : reply.str("text", "choice", "answer"),
          responses: responses))
    case "pr.opened", "pr.updated":
      push(
        .pullRequest(
          updated: event.type == "pr.updated", url: p.str("url"), number: p.int("number")))
    case "branch.pushed":
      push(
        .branch(
          updated: p.isTrue("updated"), branch: p.str("branch") ?? "branch", url: p.str("url")))
    default:
      break
    }
  }

  mutating func completed(_ event: EventDto, to items: inout [TimelineItem]) {
    let p = event.payload
    let summary = p.str("summary", "message", "reason")
    // Move the last submission to the final reply when the pipeline repeats it.
    if let seq = submission, let index = items.lastIndex(where: { $0.seq == seq }),
      case .message(let reply) = items[index].kind, reply.text == summary
    {
      items.remove(at: index)
    }
    submission = nil
    // A no-changes reason often repeats the reply. A patch reason can explain why it wasn't
    // published.
    let reason = p.record("result")?.str("reason")
    var text = summary ?? reason
    if let summary, let reason,
      summary.trimmingCharacters(in: .whitespacesAndNewlines)
        != reason.trimmingCharacters(in: .whitespacesAndNewlines)
    {
      text = summary + "\n\n" + reason
    }
    items.append(
      TimelineItem(
        seq: event.seq, at: event.createdAt, kind: .outcome(outcome: "completed", text: text)))
  }

  /// A task that asked something ended with that first. Cancelled then, it has one end.
  func cancelled(_ items: inout [TimelineItem]) {
    guard let last = items.last, case .outcome("completed", let text) = last.kind else { return }
    items[items.count - 1].kind = .message(SaidMessage(role: "author", text: text ?? ""))
  }

  // MARK: Parts

  private static func checkResult(_ p: Payload) -> CheckResult {
    CheckResult(
      command: p.str("command") ?? "check",
      passed: p.isTrue("passed"),
      failedOnBase: p.isTrue("failedOnBase"),
      durationMs: p.num("durationMs"),
      output: p.str("output"))
  }

  private static func reviewRound(_ p: Payload) -> ReviewRound {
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
          location: file.map { $0 + (line.map { ":\($0)" } ?? "") })
      })
  }

  private static func stepDetail(_ p: Payload) -> String? {
    var parts: [String] = []
    if let round = p.int("round") {
      parts.append("round \(round)" + (p.int("maxRounds").map { " of \($0)" } ?? ""))
    }
    if p.isTrue("advisory") { parts.append("advisory") }
    if let pass = p.int("pass"), pass > 1 { parts.append("pass \(pass)") }
    if let repo = p.str("repo") { parts.append(repo) }
    return parts.isEmpty ? nil : parts.joined(separator: ", ")
  }

  /// Multi-question clarifications are saved as Markdown prompts and a numbered reply. Older
  /// clients also allowed a single free-form answer to the whole set.
  private static func clarification(prompt: String, text: String) -> [AnsweredQuestion]? {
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
        answer: answer.replacingOccurrences(
          of: #"^\d+\. "#, with: "", options: .regularExpression))
    }
  }

  private func answeredQuestions(_ answer: Payload, request: Payload?) -> [AnsweredQuestion] {
    let question = request?.str("question")
    if answer["decisions"]?.array != nil {
      // Check failures may only appear in the saved escalation, not in a review round.
      let lines = question?.components(separatedBy: "\n") ?? []
      return answer.records("decisions").compactMap { decision in
        guard let id = decision.str("findingId"), let choice = decision.str("decision"),
          choice == "fix" || choice == "accept"
        else { return nil }
        let line = lines.first { $0.hasPrefix(id + " [") }?
          .replacingOccurrences(of: #"^\S+ \[[^\]]+\] "#, with: "", options: .regularExpression)
        let note = decision.str("note")
        let prompt = prompts[id]
        return AnsweredQuestion(
          question: prompt?.question ?? titles[id] ?? line ?? id,
          // The custom input submits its instructions as the note on a fix decision.
          answer: choice == "accept"
            ? (prompt?.accept ?? "Keep as is") : (note ?? prompt?.fix ?? "Fix it"),
          note: choice == "accept" ? note : nil)
      }
    }
    let choice = answer.str("choice")
    let option = request?.records("options").first { $0["id"]?.string == choice }
    let label = option?.str("label") ?? choice
    let text = answer.str("text", "answer")
    if request?["kind"]?.string == "clarification", let question, let text, label == nil,
      let responses = Self.clarification(prompt: question, text: text)
    {
      return responses
    }
    guard let question, let value = label ?? text else { return [] }
    return [AnsweredQuestion(question: question, answer: value, note: label != nil ? text : nil)]
  }
}
