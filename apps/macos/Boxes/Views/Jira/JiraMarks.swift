import SwiftUI

// The small marks of an issue, square like the rest of the app. Follows the web app's
// `jira-icons.tsx`. Colour says what kind of work it is, how pressing and how far along.

/// Someone's initials, or a figure where nobody is set.
struct JiraAvatar: View {
  let person: JiraBoard.Person?
  /// The person looking at it, who stands out from the others.
  var you = false
  var size: CGFloat = 24
  @Environment(\.palette) private var palette

  var body: some View {
    Group {
      if let person {
        Text(Self.initials(person.name)).font(.app(size * 0.42, .semibold))
      } else {
        Image(systemName: "person").font(.system(size: size * 0.46))
      }
    }
    .foregroundStyle(
      (person == nil
        ? palette.mutedForeground : you ? palette.primaryForeground : palette.foreground).color
    )
    .frame(width: size, height: size)
    .background(
      (you && person != nil ? palette.primary : palette.muted).color, ignoresSafeAreaEdges: []
    )
    .overlay {
      if !you || person == nil {
        Rectangle().strokeBorder(palette.border.color, lineWidth: 1)
      }
    }
    .help(person.map { $0.name + (you ? " (you)" : "") } ?? "Unassigned")
    .accessibilityLabel(person?.name ?? "Unassigned")
  }

  /// "AL" for "Ada Lovelace", and one letter for one name.
  static func initials(_ name: String) -> String {
    let words = name.split(whereSeparator: \.isWhitespace)
    let last = words.count > 1 ? words[words.count - 1].prefix(1) : ""
    return ((words.first?.prefix(1) ?? "") + last).uppercased()
  }
}

struct JiraPriority: View {
  let priority: String
  @Environment(\.palette) private var palette

  var body: some View {
    let (name, color): (String, RGB) =
      switch priority {
      case "High": ("chevron.up.2", palette.negative)
      case "Medium": ("equal", palette.warning)
      default: ("chevron.down.2", palette.info)
      }
    Image(systemName: name)
      .font(.system(size: 11, weight: .bold))
      .foregroundStyle(color.color)
      .frame(width: 16, height: 16)
      .help(priority + " priority")
      .accessibilityLabel(priority + " priority")
  }
}

struct JiraKind: View {
  let kind: String
  @Environment(\.palette) private var palette

  var body: some View {
    let (name, color): (String, RGB) =
      switch kind {
      case "Story": ("bookmark.fill", palette.positive)
      case "Bug": ("ladybug.fill", palette.negative)
      default: ("checkmark", palette.info)
      }
    Image(systemName: name)
      .font(.system(size: 9, weight: .bold))
      .foregroundStyle(palette.background.color)
      .frame(width: 16, height: 16)
      .background(color.color, ignoresSafeAreaEdges: [])
      .help(kind)
      .accessibilityLabel(kind)
  }
}

struct JiraStatusMark: View {
  let status: String
  @Environment(\.palette) private var palette

  var body: some View {
    Rectangle()
      .fill(Self.tone(status, palette).color)
      .frame(width: 8, height: 8)
      .accessibilityHidden(true)
  }

  /// Blue while someone is at it, green once it is done.
  static func tone(_ status: String, _ palette: Palette) -> RGB {
    if status == "Done" { return palette.positive }
    return status.hasPrefix("In ") ? palette.info : palette.mutedForeground
  }
}

struct JiraMark: View {
  let mark: JiraOption.Mark
  /// The person looking at it.
  let user: String

  var body: some View {
    switch mark {
    case .kind(let kind): JiraKind(kind: kind)
    case .priority(let priority): JiraPriority(priority: priority)
    case .status(let status): JiraStatusMark(status: status).frame(width: 16)
    case .person(let person):
      JiraAvatar(person: person, you: person?.id == user, size: 20)
    }
  }
}

/// What an issue is filed under.
struct JiraLabel: View {
  let text: String
  @Environment(\.palette) private var palette

  var body: some View {
    Text(text.uppercased())
      .font(.app(11, .medium))
      .tracking(0.3)
      .foregroundStyle(palette.mutedForeground.color)
      .accessibilityLabel(text)
  }
}

/// "CODI-12", struck through once it is done.
struct JiraKey: View {
  let issue: JiraIssue
  @Environment(\.palette) private var palette

  var body: some View {
    Text("CODI-" + String(issue.id))
      .strikethrough(issue.status == "Done")
      .font(.app(12, .medium))
      .foregroundStyle(palette.mutedForeground.color)
      .fixedSize()
  }
}
