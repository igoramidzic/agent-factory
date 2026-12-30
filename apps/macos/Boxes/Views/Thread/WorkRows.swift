import SwiftUI

// What an agent did, as rows of the conversation: its tool calls, edits and commands. Follows
// the web app's `components/work-rows.tsx` and `command-progress.tsx`.

/// The arrow at the end of a line that opens.
struct Chevron: View {
  let open: Bool
  var size: CGFloat = 9

  var body: some View {
    Image(systemName: "chevron.right")
      .font(.system(size: size, weight: .medium))
      .rotationEffect(.degrees(open ? 90 : 0))
      .accessibilityHidden(true)
  }
}

/// A row that opens to show what is behind it.
struct Disclosure<Label: View, Content: View>: View {
  var expandable = true
  @ViewBuilder var label: () -> Label
  @ViewBuilder var content: () -> Content
  @Environment(\.palette) private var palette
  @State private var open = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        if expandable { withAnimation(.quick) { open.toggle() } }
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Chevron(open: open)
            .frame(width: 12)
            .foregroundStyle(palette.mutedForeground.color)
            .opacity(expandable ? 1 : 0)
          label()
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .allowsHitTesting(expandable)
      if open {
        content()
          .padding(.leading, 20)
          .padding(.top, 6)
          .transition(.opacity)
      }
    }
  }
}

/// One quiet line with an icon, which may open to more.
struct ActivityLine<Content: View>: View {
  /// Tool calls have none, so that they line up with the text around them.
  var icon: String?
  let label: String
  var live = false
  var warning: String?
  var expandable = true
  /// What opens has a box of its own, so it needs no line beside it.
  var boxed = false
  @ViewBuilder var content: () -> Content
  @Environment(\.palette) private var palette
  @State private var open = false
  @State private var hovering = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        withAnimation(.quick) { open.toggle() }
      } label: {
        HStack(spacing: 6) {
          if let icon { Image(symbol: icon).font(.system(size: 13)).frame(width: 16) }
          Text(label).lineLimit(1).truncationMode(.tail).shimmer(live)
          if let warning { Text(warning).foregroundStyle(palette.negative.color).fixedSize() }
          if expandable { Chevron(open: open) }
        }
        .font(.app(14))
        .foregroundStyle(
          (hovering && expandable ? palette.foreground : palette.mutedForeground).color)
        .padding(.vertical, 4)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .allowsHitTesting(expandable)
      .onHover { hovering = $0 }
      if open {
        content()
          .padding(.leading, boxed ? 0 : 12)
          .padding(.vertical, boxed ? 0 : 4)
          .overlay(alignment: .leading) {
            if !boxed { Rectangle().fill(palette.input.color).frame(width: 1) }
          }
          .padding(.leading, boxed ? 0 : 8)
          .padding(.vertical, 4)
          .frame(maxWidth: .infinity, alignment: .leading)
          .transition(.opacity)
      }
    }
  }
}

extension ActivityLine where Content == EmptyView {
  init(icon: String? = nil, label: String, live: Bool = false, warning: String? = nil) {
    self.init(
      icon: icon, label: label, live: live, warning: warning, expandable: false,
      content: { EmptyView() })
  }
}

/// The steps of a run in a box, one to a row.
struct StepsBox<Item: Identifiable, Row: View>: View {
  let items: [Item]
  @ViewBuilder let row: (Item) -> Row
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
        if index > 0 { Hairline() }
        row(item)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
  }
}

/// A line that says what was done, which may open to how. In the box of a run it is a row.
private struct StepLine<Summary: View, Details: View>: View {
  var expandable = true
  var row = true
  @ViewBuilder let summary: (_ open: Bool) -> Summary
  @ViewBuilder let details: () -> Details
  @Environment(\.palette) private var palette
  @State private var open: Bool
  @State private var hovering = false

  init(
    open: Bool = false, expandable: Bool = true, row: Bool = true,
    @ViewBuilder summary: @escaping (_ open: Bool) -> Summary,
    @ViewBuilder details: @escaping () -> Details
  ) {
    self.expandable = expandable
    self.row = row
    self.summary = summary
    self.details = details
    _open = State(initialValue: open && expandable)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        withAnimation(.quick) { open.toggle() }
      } label: {
        HStack(spacing: 6) {
          summary(open)
          if expandable { Chevron(open: open) }
          Spacer(minLength: 0)
        }
        .font(.app(14))
        .foregroundStyle(
          (hovering && expandable ? palette.foreground : palette.mutedForeground).color)
        .padding(.horizontal, row ? 12 : 0)
        .padding(.vertical, row ? 8 : 4)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .allowsHitTesting(expandable)
      .onHover { hovering = $0 }
      if open {
        details()
          .font(.app(13))
          .foregroundStyle(palette.foreground.color)
          .padding(.horizontal, row ? 12 : 0)
          .padding(.bottom, 12)
          .frame(maxWidth: .infinity, alignment: .leading)
          .transition(.opacity)
      }
    }
  }
}

// MARK: - Words

/// What a command is doing and how it ended, in words.
enum CommandWords {
  private static let edits = [
    "restoring": "Restoring draft", "editing": "Editing files", "capturing": "Checking changes",
  ]

  /// The files of an edit, each once however often it was changed.
  static func paths(_ edits: [CommandRun.Edit]) -> String {
    edits.map(\.path).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
      .joined(separator: ", ")
  }

  /// What a command is doing until its result is in.
  private static let phases = [
    "requested": "Requesting a box", "queued": "Waiting for a free box",
    "provisioning": "Preparing a box", "checkout": "Checking out the repository",
    "setup": "Preparing dependencies", "copying": "Copying workspace",
    "reused": "Reusing prepared workspace", "services": "Starting test services",
    "running": "Running command",
  ]

  private static let registries = [
    "npm": "Downloading Node.js packages", "python": "Downloading Python packages",
    "dotnet": "Downloading NuGet packages",
  ]

  static func services(_ names: [String]) -> String {
    names.map { $0 == "postgres" ? "PostgreSQL" : "Redis" }.joined(separator: " and ")
  }

  static func doing(_ run: CommandRun) -> String {
    if let step = run.draftStep, let label = edits[step] { return label }
    if run.edits != nil && run.phase == "running" { return "Editing files" }
    if let starting = run.startingServices { return "Starting " + services(starting) }
    if run.phase == "setup", let registry = run.progress?.registry, let label = registries[registry]
    {
      return label
    }
    return phases[run.phase] ?? "Reading results"
  }

  /// What the agent is at, for the line that says so.
  static func running(_ run: CommandRun) -> String {
    run.phase == "running" && run.draftStep == nil && run.edits == nil
      ? "Running " + run.command : doing(run)
  }

  static func status(_ run: CommandRun, folded: Bool) -> String {
    guard let result = run.result else { return folded ? "Did not finish" : doing(run) }
    switch result.failure {
    case nil:
      if run.edits != nil { return "Edited" }
      return result.exitCode == 0 ? "Ran" : "Exit " + (result.exitCode.map(String.init) ?? "null")
    case "checkout": return "Checkout failed"
    case "restore": return "Could not restore draft"
    case "edit": return "Edit failed"
    case "setup":
      return result.setupFailure?.reason == "service"
        ? "Service startup failed" : "Tests did not run"
    case "infrastructure":
      return result.boxFailure == "unreachable" ? "Code host did not respond" : "Box failed"
    case "timeout": return "Timed out"
    case "start": return "Could not start"
    case "access": return "Access unavailable"
    case "uncertain": return result.oomKilled == true ? "Out of memory" : "Outcome unknown"
    case "cancelled": return "Cancelled"
    case "expired": return "Wait expired"
    default: return "Failed"
    }
  }

  /// Why a command never started.
  static func box(_ problem: String?) -> String {
    let reasons = [
      "create": "A box could not be started, after several tries.",
      "prepare": "The box started, but the repository could not be prepared in it.",
      "busy": "Every box is in use.",
      "unsupported": "The server that took this command cannot run commands.",
      "interrupted": "The server stopped while it was preparing the box.",
      "unreachable": "The code host did not respond, so repository access could not be checked.",
    ]
    return (problem.flatMap { reasons[$0] } ?? "The box failed.") + " The command did not run."
  }

  static func setup(_ problem: CommandOutcome.SetupFailure?) -> String {
    switch problem?.reason {
    case "service":
      let named = problem?.services.map(services) ?? "the test services"
      return "Could not start \(named). Run the command again."
    case "timeout": return "Dependency setup timed out. Run the command again."
    case "registry", "metadata", "package":
      let which = problem?.dependency.map { " for " + $0 } ?? ""
      return "Dependencies\(which) could not be installed. Run the command again."
    default: return "Dependency setup failed. Run the command again."
    }
  }

  static let memoryKill =
    "The box ran out of memory and stopped a process. The command result is unknown. Use fewer workers, select a single test project or give the box more memory before trying again."
}

extension CommandRun {
  /// Whether something went wrong that the agent cannot see to by itself, such as a failed box.
  /// A command that exited with an error, timed out or is not installed is an answer to it.
  var broke: Bool {
    guard let failure = result?.failure else { return false }
    return failure != "start" && failure != "timeout"
  }
}

// MARK: - Commands

/// Saving a shell edit can fail independently of the command's exit code.
struct DraftWarning: View {
  let unsaved: [String]
  let incomplete: Bool
  @Environment(\.palette) private var palette

  /// Unsaved edits need attention, so they stay visible when the commands are folded.
  init(_ commands: [CommandRun]) {
    var paths: [String] = []
    for path in commands.flatMap({ $0.result?.changes?.unsaved ?? [] }) where !paths.contains(path)
    {
      paths.append(path)
    }
    unsaved = paths
    incomplete = commands.contains { $0.result?.changes?.incomplete == true }
  }

  var body: some View {
    if incomplete || !unsaved.isEmpty {
      VStack(alignment: .leading, spacing: 4) {
        if incomplete {
          Text("Some workspace changes may be missing. Check the draft before publishing.")
        }
        if !unsaved.isEmpty {
          Disclosure {
            Text("Changes not saved to the draft")
          } content: {
            VStack(alignment: .leading, spacing: 4) {
              ForEach(unsaved, id: \.self) { path in
                Text(path).font(.mono(12)).foregroundStyle(palette.foreground.color)
                  .textSelection(.enabled)
              }
            }
          }
        }
      }
      .font(.app(13))
      .foregroundStyle(palette.warning.color)
      .fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// How far a command that still runs is, counting up.
private struct CommandProgress: View {
  let run: CommandRun
  @Environment(\.palette) private var palette

  var body: some View {
    TimelineView(.periodic(from: .now, by: 1)) { context in
      HStack(spacing: 8) {
        Text(CommandWords.doing(run)).font(.app(13, .medium))
          .foregroundStyle(palette.foreground.color)
        if let step = run.progress, step.total > 1 { Text("Step \(step.step) of \(step.total)") }
        Text(elapsed(context.date)).monospacedDigit()
      }
    }
    .foregroundStyle(palette.mutedForeground.color)
  }

  private func elapsed(_ now: Date) -> String {
    let since = Format.date(run.phaseAt ?? run.at) ?? now
    let running = run.edits == nil && run.phase == "running" && run.draftStep == nil
    let limit = running ? run.timeoutSeconds : run.progress?.timeoutMs.map { Int($0 / 1000) }
    return Format.elapsed(max(0, now.timeIntervalSince(since)) * 1000)
      + (limit.map { " · \($0)s limit" } ?? "")
  }
}

/// In folded work, the parent shows draft warnings and an unfinished command is no longer live.
struct CommandStep: View {
  let run: CommandRun
  var folded = false
  /// One of the steps in the box of a run.
  var row = false
  var open = false
  @Environment(\.palette) private var palette

  private var output: String {
    if let result = run.result, run.output.isEmpty || result.truncated == true {
      let text = [result.stdout, result.stderr].compactMap { $0 }.filter { !$0.isEmpty }
        .joined(separator: "\n")
      if !text.isEmpty { return text }
    }
    return run.output
  }

  private var timing: String {
    let result = run.result
    var parts: [String] = []
    if let restore = run.restoreMs { parts.append("Restore " + Format.duration(restore)) }
    if let setup = run.setupMs, result?.warm != true {
      parts.append("Setup " + Format.duration(setup))
    }
    if let services = result?.services { parts.append("Started " + CommandWords.services(services)) }
    if let duration = result?.durationMs, result?.failure == nil || result?.failure == "timeout" {
      parts.append("Command " + Format.duration(duration))
    }
    return parts.joined(separator: " · ")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      StepLine(open: open, row: row) { _ in
        let result = run.result
        Text(CommandWords.status(run, folded: folded))
          .foregroundStyle(run.broke ? AnyShapeStyle(palette.negative.color) : AnyShapeStyle(.foreground))
          .shimmer(result == nil && !folded)
          .fixedSize()
        // While it runs, the status is enough. The command itself is one click away.
        if result != nil || folded || row {
          Text(
            run.edits.map(CommandWords.paths)
              ?? (run.baseline ? "Base · " : "") + run.command
          )
          .foregroundStyle(palette.foreground.color)
          .lineLimit(1)
          .truncationMode(.tail)
        }
        if let duration = result?.durationMs, duration > 0, result?.failure == nil {
          Text(Format.duration(duration)).monospacedDigit().fixedSize()
        }
      } details: {
        details
      }
      if !row && !folded { DraftWarning([run]) }
    }
  }

  private var details: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(
        run.edits.map { $0.map { $0.action + " " + $0.path }.joined(separator: "\n") }
          ?? (run.cwd ?? ".") + " $ " + run.command
      )
      .font(.mono(12.5))
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
      .padding(10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
      Text(place).foregroundStyle(palette.mutedForeground.color)
      if run.result == nil && !folded { CommandProgress(run: run) }
      if run.edits == nil, !timing.isEmpty {
        Text(timing).monospacedDigit().foregroundStyle(palette.mutedForeground.color)
      }
      switch run.result?.failure {
      case "infrastructure": Text(CommandWords.box(run.result?.boxFailure))
      case "setup": Text(CommandWords.setup(run.result?.setupFailure))
      case "uncertain":
        Text(
          run.result?.oomKilled == true
            ? CommandWords.memoryKill
            : "The box stopped responding. The command may have run. It was not retried.")
      default: EmptyView()
      }
      if run.result?.truncated == true {
        Text("Output shortened. Only partial output is available.")
      }
      if !output.isEmpty { Terminal(text: output) }
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  private var place: String {
    var parts: [String] = []
    if run.folder == "" {
      // A command in the folder of all repositories has no one commit.
      parts.append("All repositories")
    } else {
      if let folder = run.folder { parts.append(folder) }
      if let revision = run.revision { parts.append("Draft " + revision.prefix(8)) }
      parts.append(String(run.sha.prefix(10)))
      if let head = run.headSha, head != run.sha {
        parts.append("Branch moved to " + head.prefix(10))
      }
    }
    if run.result?.warm == true { parts.append("Reused setup") }
    return parts.filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

/// What a command printed. It follows its end while more comes, unless the reader scrolled up.
struct Terminal: View {
  let text: String
  var maxHeight: CGFloat = 256
  @Environment(\.palette) private var palette

  var body: some View {
    let lines = text.reduce(1) { $1 == "\n" ? $0 + 1 : $0 }
    let content = Text(text)
      .font(.mono(12.5))
      .lineSpacing(4)
      .foregroundStyle(palette.foreground.color)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .topLeading)
    Group {
      // A short one is as tall as what it says. Lines can wrap, so this stays well under.
      if lines <= 6 && text.count < 600 {
        content
      } else {
        ScrollView { content }
          .defaultScrollAnchor(.bottom)
          .frame(maxHeight: maxHeight)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .background(palette.muted.color, ignoresSafeAreaEdges: [])
    .accessibilityLabel("Command output")
  }
}

// MARK: - Tool calls

/// What a call was given, then what came of it.
private struct ToolDetails: View {
  let tool: ToolCall
  @Environment(\.palette) private var palette

  private var given: [(String, String)] {
    // Older calls only have the one line.
    guard tool.detail != nil else { return tool.summary.isEmpty ? [] : [("input", tool.summary)] }
    let detail = ToolLabel.detail(tool)
    var rows: [(String, String?)] = [("query", detail.query), ("path", detail.path)]
    if detail.startLine != nil || detail.endLine != nil {
      rows.append(
        ("lines", "\(detail.startLine ?? 1)–\(detail.endLine.map(String.init) ?? "end")"))
    }
    rows.append(("repository", detail.repository))
    return rows.compactMap { name, value in value.map { (name, $0) } }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      VStack(alignment: .leading, spacing: 2) {
        Text(tool.name).font(.mono(12, .medium))
        ForEach(given, id: \.0) { name, value in
          HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(name).foregroundStyle(palette.mutedForeground.color).fixedSize()
            Text(value).fixedSize(horizontal: false, vertical: true)
          }
          .font(.mono(12))
        }
      }
      .textSelection(.enabled)
      .padding(10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .overlay { Rectangle().strokeBorder(palette.border.color, lineWidth: 1) }
      if let error = tool.result?.error {
        Text(error).foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let output = tool.result?.output {
        CodeBlock(
          text: output.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression),
          maxHeight: 288)
      }
    }
  }
}

/// Failures and timings are routine for agents, so the row shows neither. What failed is inside.
private struct ToolStep: View {
  let tool: ToolCall
  let live: Bool
  /// The run reads several repositories, so each row names its own.
  let several: Bool
  let open: Bool
  @Environment(\.palette) private var palette

  var body: some View {
    let running = live && tool.result == nil
    let label = ToolLabel.step(tool, active: running)
    let repository =
      several ? ToolLabel.detail(tool).repository?.split(separator: "/").last.map(String.init) : nil
    let more =
      !ToolRun.plain.contains(tool.name)
      && (tool.detail?.repository != nil || tool.result?.output != nil || tool.result?.error != nil)
    StepLine(open: open, expandable: more) { open in
      (Text(label.said)
        + Text(label.subject.map { " " + $0 } ?? "").foregroundStyle(palette.foreground.color)
        + Text(label.rest.map { " " + $0 } ?? "")
        + Text(repository.map { " · " + $0 } ?? ""))
        .multilineTextAlignment(.leading)
        .lineLimit(open ? nil : 1)
        .truncationMode(.tail)
        .shimmer(running)
    } details: {
      ToolDetails(tool: tool)
    }
  }
}

/// Tool calls as one line, with a row for each one click away.
struct ToolRun: View {
  let tools: [ToolCall]
  var live = false

  /// Calls that say all there is to say in their line: what they return is not for people, or
  /// is shown elsewhere, such as in the answer or in the chat a message was sent to.
  static let plain: Set<String> = [
    "web_fetch", "gitlab_read", "jira_read", "jira_propose", "ask_codebase_analyst",
    "message_agent", "message_parent", "open_request", "propose_reply", "carry_out",
    "offer_publication", "propose_skill", "read_skill",
  ]

  /// What such a line says besides what the agent does.
  private static func plainDetail(_ tool: ToolCall) -> String? {
    if tool.name == "web_fetch" {
      guard tool.summary.hasPrefix("Fetch ") else { return nil }
      let host = String(tool.summary.dropFirst(6))
      return host.isEmpty || host.contains(where: { " /?#@".contains($0) }) ? nil : host
    }
    return tool.name == "propose_skill" || tool.name == "read_skill" ? tool.summary : nil
  }

  var body: some View {
    if tools.count == 1, let first = tools.first, Self.plain.contains(first.name) {
      let running = live && first.result == nil
      ActivityLine(
        label: [ToolLabel.label(tools, active: running), Self.plainDetail(first)]
          .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "),
        live: running)
    } else if !tools.isEmpty {
      let running = live ? tools.filter { $0.result == nil } : []
      ActivityLine(
        label: ToolLabel.label(running.isEmpty ? tools : running, active: !running.isEmpty),
        live: !running.isEmpty, boxed: true
      ) {
        WorkSteps(rows: tools.map { .tool($0) }, live: live)
      }
    }
  }
}

/// Every step of a run. When it is the only one, it is open: the line above already told it.
struct WorkSteps: View {
  let rows: [WorkRun.Row]
  var live = false

  var body: some View {
    let several = ToolLabel.readsSeveral(WorkRun(rows: rows).tools)
    StepsBox(items: rows) { row in
      switch row {
      case .command(let run):
        CommandStep(run: run, folded: !live, row: true, open: rows.count == 1)
      case .tool(let tool):
        ToolStep(tool: tool, live: live, several: several, open: rows.count == 1)
      }
    }
  }
}

/// A run of reads, edits and commands as one line, with its rows one click away. A command that
/// is still running, or that its box failed, stays in view below it.
struct WorkRunView: View {
  let run: WorkRun
  let live: Bool
  let folded: Bool

  var body: some View {
    let shown: CommandRun? =
      if case .command(let last)? = run.rows.last, last.result == nil || last.broke { last } else {
        nil
      }
    let rest = WorkRun(rows: shown == nil ? run.rows : Array(run.rows.dropLast()))
    let tools = rest.tools
    let commands = rest.commands
    let running = live ? tools.last { $0.result == nil } : nil
    let failed = commands.filter(\.broke).count
    VStack(alignment: .leading, spacing: 6) {
      if commands.isEmpty, !tools.isEmpty {
        ToolRun(tools: tools, live: live)
      } else if !rest.rows.isEmpty {
        ActivityLine(
          label: running.map { ToolLabel.label([$0], active: true) }
            ?? ToolLabel.work(tools, commands),
          live: running != nil, warning: failed > 0 ? "\(failed) failed" : nil, boxed: true
        ) {
          WorkSteps(rows: rest.rows, live: live)
        }
        DraftWarning(commands)
      }
      if let shown { CommandStep(run: shown, folded: folded) }
    }
  }
}

/// What the agent is doing right now, or that it is thinking, and how it got there one click
/// away. The steps move up into the rows above once the agent says something after them.
struct Working: View {
  let run: WorkRun?
  /// When the turn began, where its checklist says how far it is.
  var since: String?
  var label: String?
  @Environment(\.palette) private var palette
  @State private var open = false
  @State private var hovering = false

  private var doing: String? {
    let running = (run?.rows ?? []).filter { !$0.finished }
    let commands = WorkRun(rows: running).commands
    let tools = WorkRun(rows: running).tools
    if let command = commands.last { return CommandWords.running(command) }
    return tools.isEmpty ? nil : ToolLabel.label(tools, active: true)
  }

  var body: some View {
    let rows = run?.rows ?? []
    let commands = run?.commands ?? []
    let failed = commands.filter(\.broke).count
    VStack(alignment: .leading, spacing: 4) {
      Button {
        withAnimation(.quick) { open.toggle() }
      } label: {
        HStack(spacing: 8) {
          Thinking(label: doing ?? label ?? "Thinking")
          if let since, let began = Format.date(since) {
            TimelineView(.periodic(from: began, by: 1)) { context in
              Text(Format.elapsed(max(0, context.date.timeIntervalSince(began)) * 1000))
                .font(.app(12))
                .monospacedDigit()
                .opacity(0.7)
            }
            .fixedSize()
          }
          if failed > 0 {
            Text("\(failed) failed").foregroundStyle(palette.negative.color).fixedSize()
          }
          if !rows.isEmpty { Chevron(open: open) }
        }
        .font(.app(14))
        .foregroundStyle(
          (hovering && !rows.isEmpty ? palette.foreground : palette.mutedForeground).color)
        .padding(.vertical, 4)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .allowsHitTesting(!rows.isEmpty)
      .onHover { hovering = $0 }
      if open && !rows.isEmpty {
        WorkSteps(rows: rows, live: true).transition(.opacity)
      }
      DraftWarning(commands)
    }
  }
}
