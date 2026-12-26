import Foundation

// What can start a message with a slash: the app's commands, which run, and skills, which are
// put into the message. Follows the web app's `lib/commands.ts` and `slash-commands.tsx`.

/// A command of the message box.
struct SlashCommand {
  /// With its slash, as in "/changes".
  var name: String
  var label: String
  var keywords: [String] = []
  var icon: String
  var disabled = false
  /// It can also start a message, which goes on after it.
  var takesWords = false
  /// It is on, so choosing it turns it off instead of starting a message.
  var on = false
  var run: @MainActor () -> Void
}

extension SlashCommand {
  static let planName = "/plan"

  /// `/plan` alone switches plan mode. With words after it, it asks for a plan of those.
  @MainActor
  static func plan(on: Bool, _ change: @escaping @MainActor (Bool) -> Void) -> SlashCommand {
    SlashCommand(
      name: planName, label: on ? "Turn off plan mode" : "Plan before changing anything",
      keywords: ["mode", "read-only", "approve"], icon: "checklist", takesWords: true, on: on
    ) { change(!on) }
  }
}

/// A skill, the person's own or the app's. It starts the message, which then says what to do.
struct SkillChoice: Equatable {
  /// Without a slash.
  var skill: String
  var label: String
  /// What to add, while the message is only the name.
  var hint = "Add details, or just send it"

  static let builtIn = SkillChoice(
    skill: BuiltInSkill.name, label: BuiltInSkill.label, hint: BuiltInSkill.hint)
}

enum SlashNames {
  /// How well a name fits what was typed after the slash, the closest at 0. Nil does not fit: a
  /// name that starts with the text, then a word in a name, then an alias, then the text
  /// anywhere. So "/request" finds "create-pull-request".
  static func rank(_ name: String, keywords: [String] = [], query: String) -> Int? {
    let query = query.lowercased()
    if name.hasPrefix(query) || query.isEmpty { return 0 }
    if name.contains("-" + query) { return 1 }
    if keywords.contains(where: { $0.hasPrefix(query) }) { return 2 }
    if name.contains(query) { return 3 }
    return keywords.contains { $0.contains(query) } ? 4 : nil
  }

  /// What fits, the closest first and otherwise in the order given.
  static func match<Item>(
    _ items: [Item], _ text: String, name: (Item) -> String, keywords: (Item) -> [String]
  ) -> [Item] {
    guard text.hasPrefix("/") else { return [] }
    let query = String(text.dropFirst())
    return items.enumerated()
      .compactMap { index, item in
        rank(name(item), keywords: keywords(item), query: query).map { (item, $0, index) }
      }
      .sorted { ($0.1, $0.2) < ($1.1, $1.2) }
      .map(\.0)
  }
}
