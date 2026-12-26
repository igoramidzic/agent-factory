import Foundation
import Observation

/// What a message box offers while someone types: commands and skills after a slash, plugins and
/// files after an @. Follows `useComposerSuggestions` in the web app's `slash-commands.tsx`.
@MainActor
@Observable
final class ComposerSuggestions {
  /// What the box knows when it asks.
  struct Context {
    var text: String
    var commands: [SlashCommand]?
    var files: FileScope?
    /// Messages can name plugins and start with skills here.
    var plugins = false
    var editable = true
    var skills: [SkillSummary]?
    var statuses: [PluginStatus]?
    var catalog: CatalogResponse?
    var catalogFailed = false
  }

  enum Choice {
    case command(SlashCommand)
    case skill(SkillChoice)
    case file(FileMatch)
    case plugin(PluginStatus)

    /// A file can have the same name as a plugin.
    var key: String {
      switch self {
      case .command(let command): command.name
      case .skill(let skill): "/" + skill.skill
      case .file(let file): file.name
      case .plugin(let plugin): "plugin:" + plugin.id
      }
    }

    /// It starts the message, which goes on after it. Any other runs, or stands in the text.
    var starts: Bool {
      switch self {
      case .skill: true
      case .command(let command): command.takesWords && !command.on
      case .file, .plugin: false
      }
    }

    var enabled: Bool { if case .command(let command) = self { !command.disabled } else { true } }
  }

  struct Group {
    var label: String
    var choices: [Choice]
    var status: String?
  }

  struct Shown {
    var groups: [Group] = []
    var active: Choice?
    /// They complete an @name. Otherwise they are commands and skills.
    var mentions = false

    var isOpen: Bool { !groups.isEmpty }
    var choices: [Choice] { groups.flatMap(\.choices) }

    /// What the button that takes the active one says.
    var verb: String {
      switch active {
      case .file(let file) where file.repository: "Browse"
      default: mentions || active?.starts == true ? "Insert" : "Run"
      }
    }

    var label: String {
      if groups.first?.label == "Plugins" { return "Mentions" }
      return mentions ? "File suggestions" : "Slash commands"
    }
  }

  /// Nil closes the list. An edit starts over, with nothing chosen.
  private(set) var highlight: String?
  /// Where the caret is in the message, in UTF-16. Nil while something is selected.
  private(set) var caret: Int?
  let files = FileSuggestions()

  // MARK: What is offered

  private func skills(_ context: Context) -> [SkillChoice] {
    guard context.plugins,
      context.text.drop(while: \.isWhitespace).hasPrefix("/")
    else { return [] }
    return [SkillChoice.builtIn]
      + (context.skills ?? []).map { SkillChoice(skill: $0.name, label: $0.description) }
  }

  /// The @name being typed, while the list is open for it.
  func query(_ context: Context) -> MentionQuery? {
    guard context.editable, context.files != nil || context.plugins, let caret, highlight != nil
    else { return nil }
    return Mentions.query(in: context.text, caret: caret)
  }

  /// What the text names, as marks in the box. A name stays text while it is being typed.
  func mentions(_ context: Context) -> [Mention] {
    mentions(in: context.text, editing: query(context)?.start, context)
  }

  private static let named = try! NSRegularExpression(pattern: #"^\s*\S+\s"#)

  private func mentions(in text: String, editing: Int?, _ context: Context) -> [Mention] {
    let whole = NSRange(location: 0, length: (text as NSString).length)
    // Without a space after it, a name can still become another one.
    let settled = Self.named.firstMatch(in: text, range: whole) != nil
    let known = settled ? skills(context) : []
    let plans = settled && context.commands?.contains { $0.name == SlashCommand.planName } == true
    return Mentions.all(in: text, plans: plans) { name in known.contains { $0.skill == name } }
      .filter { mention in
        switch mention.kind {
        case .file: context.files != nil
        case .jira: context.plugins && mention.range.location != editing
        case .skill, .command: true
        }
      }
  }

  /// What to add after a skill that stands alone.
  func ghost(_ context: Context) -> String? {
    guard case .skill(let name)? = mentions(context).first?.kind,
      context.text.trimmingCharacters(in: .whitespacesAndNewlines) == "/" + name
    else { return nil }
    return skills(context).first { $0.skill == name }?.hint
  }

  /// The plugins the message names that are not connected.
  func unconnected(_ context: Context) -> [PluginStatus] {
    guard mentions(context).contains(where: { $0.kind == .jira }) else { return [] }
    return (context.statuses ?? []).filter { $0.id == "jira" && !$0.connected }
  }

  func shown(_ context: Context) -> Shown {
    var shown = Shown()
    let query = query(context)
    if let query {
      let plugins = (context.statuses ?? []).filter {
        context.plugins && $0.id == "jira" && $0.id.hasPrefix(query.text.lowercased())
      }
      if !plugins.isEmpty {
        shown.groups.append(Group(label: "Plugins", choices: plugins.map(Choice.plugin)))
      }
      if let scope = context.files {
        let found = files.find(
          scope, query.text, catalog: context.catalog, catalogFailed: context.catalogFailed)
        shown.groups.append(
          Group(
            label: found.repositories ? "Repositories" : "Files",
            choices: found.matches.map(Choice.file), status: found.status))
      }
      shown.mentions = !shown.groups.isEmpty
    }
    var ranked: [Choice] = []
    if !shown.mentions, context.editable, let commands = context.commands, highlight != nil {
      ranked = SlashNames.match(
        commands.map(Choice.command) + skills(context).map(Choice.skill), context.text,
        name: { String($0.key.dropFirst()) },
        keywords: { if case .command(let command) = $0 { command.keywords } else { [] } })
      // The closest is the one to run, and the list still keeps each kind together.
      for (label, wanted) in [("Commands", false), ("Skills", true)] {
        let found = ranked.filter { if case .skill = $0 { wanted } else { !wanted } }
        if !found.isEmpty { shown.groups.append(Group(label: label, choices: found)) }
      }
    }
    // Typing a name lights up the best match. A list that just opened, or a repository that was
    // just entered, waits for the arrow keys or the pointer.
    let typed =
      query.map { $0.text.components(separatedBy: "/").last ?? "" }
      ?? String(context.text.dropFirst())
    let available = shown.choices.filter(\.enabled)
    shown.active =
      available.first { $0.key == highlight }
      ?? (typed.isEmpty ? nil : ranked.first(where: \.enabled) ?? available.first)
    return shown
  }

  // MARK: Following the box

  /// The box took the keyboard.
  func focused() { highlight = "" }

  func close() { highlight = nil }

  func point(at choice: Choice) {
    if choice.enabled, highlight != choice.key { highlight = choice.key }
  }

  func moved(to position: Int?, _ context: Context) {
    guard position != caret else { return }
    let marks = mentions(context)
    caret = position
    highlight = marks.contains { NSMaxRange($0.range) == position } ? nil : ""
  }

  /// The text was edited. `context` still has the text before.
  func edited(_ text: String, caret position: Int?, _ context: Context) {
    let editing = position.flatMap { Mentions.query(in: text, caret: $0) }?.start
    let beside = mentions(context).contains { mention in
      guard mention.kind == .jira, mention.range.location == editing,
        NSMaxRange(mention.range) <= (text as NSString).length
      else { return false }
      return (text as NSString).substring(with: mention.range) == mention.raw
    }
    caret = position
    highlight = beside ? nil : ""
  }

  /// Something filled the box, which leaves the caret there.
  func filled(caret: Int, open: Bool = false) {
    self.caret = caret
    highlight = open ? "" : nil
  }

  /// Moves through the list, around its ends.
  func step(_ offset: Int, _ shown: Shown) {
    let available = shown.choices.filter(\.enabled)
    guard !available.isEmpty else { return }
    let now = shown.active.flatMap { active in available.firstIndex { $0.key == active.key } }
    let next = (now ?? (offset < 0 ? 0 : -1)) + offset
    highlight = available[(next + available.count) % available.count].key
  }

  /// The text with a mention in place of the @name being typed, and where the caret goes.
  static func insert(_ choice: Choice, for query: MentionQuery, in text: String) -> (
    text: String, caret: Int
  )? {
    let source = text as NSString
    let name: String
    var browsing = false
    switch choice {
    case .file(let file):
      browsing = file.repository
      name = browsing ? "@" + file.name : Mentions.file(file.name)
    case .plugin: name = "@Jira"
    default: return nil
    }
    let after = source.substring(from: query.end)
    let spaced = after.first?.isWhitespace == true
    let before = source.substring(to: query.start) + name + (browsing || spaced ? "" : " ")
    let next = before + after
    guard next.utf16.count <= ComposerTextView.maxLength else { return nil }
    let caret = before.utf16.count + (!browsing && after.hasPrefix(" ") ? 1 : 0)
    return (next, caret)
  }
}
