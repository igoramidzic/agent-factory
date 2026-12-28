import Foundation

/// One of the latest changes to the app. They are written for the web app, one file each in
/// `apps/web/src/changelog/entries`, and that folder is copied into this app when it is built.
/// Only the text is read: the small demos in them are drawn with the web app's own parts.
struct ChangelogEntry: Equatable, Identifiable {
  /// The file's name, `YYYY-MM-DD-short-name`. It is also what is remembered as seen.
  var id: String
  /// `new`, `improved` or `fixed`.
  var kind: String
  /// Release order within the day.
  var sequence: Int
  var icon: String
  var title: String
  var summary: String
  var points: [String]
  var action: Action?

  struct Action: Equatable {
    var label: String
    /// "palette", or a page's path on the web.
    var target: String
  }

  var date: String { String(id.prefix(10)) }

  /// The latest first.
  static let all: [ChangelogEntry] = files.compactMap { file in
    (try? String(contentsOf: file, encoding: .utf8)).flatMap {
      parse($0, id: file.deletingPathExtension().lastPathComponent)
    }
  }.sorted { ($0.date, $0.sequence) > ($1.date, $1.sequence) }

  static var files: [URL] {
    Bundle.main.urls(forResourcesWithExtension: "tsx", subdirectory: "entries") ?? []
  }

  /// Reads the note a file exports. It is one object of plain texts, laid out by Prettier.
  static func parse(_ source: String, id: String) -> ChangelogEntry? {
    guard let start = source.range(of: "export const entry") else { return nil }
    let note = String(source[start.upperBound...])
    func field(_ pattern: String) -> String? {
      guard let range = note.range(of: #"(?m)^  "# + pattern, options: .regularExpression)
      else { return nil }
      return String(note[range])
    }
    func text(_ name: String) -> String? { field(name + #":\s*"# + quoted).flatMap { texts($0).first } }
    guard let kind = text("kind"), let title = text("title"), let summary = text("summary"),
      let sequence = field(#"sequence: \d+"#).flatMap({ Int($0.filter(\.isNumber)) }),
      let points = field(#"points: \[[\s\S]*?^  \]|points: \[.*\]"#).map(texts)
    else { return nil }
    let action = field(#"action: \{[\s\S]*?\}"#).map(texts)
    return ChangelogEntry(
      id: id, kind: kind, sequence: sequence,
      icon: field(#"icon: \w+"#).flatMap { icons[String($0.dropFirst(8))] } ?? "sparkles",
      title: title, summary: summary, points: points,
      action: action?.count == 2 ? Action(label: action![0], target: action![1]) : nil)
  }

  private static let quoted = #"(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')"#

  private static func texts(_ source: String) -> [String] {
    let whole = source as NSString
    let pattern = try! NSRegularExpression(pattern: quoted)
    return pattern.matches(in: source, range: NSRange(location: 0, length: whole.length)).map {
      let inside = NSRange(location: $0.range.location + 1, length: $0.range.length - 2)
      return whole.substring(with: inside)
        .replacingOccurrences(of: #"\\(.)"#, with: "$1", options: .regularExpression)
    }
  }

  /// The closest symbols to the icons the entries name.
  private static let icons = [
    "ArrowUpFromLineIcon": "arrow.up.to.line", "BellIcon": "bell", "BoxIcon": "shippingbox",
    "BrainIcon": "brain", "ChartPieIcon": "chart.pie", "CommandIcon": "command",
    "FileDiffIcon": "plus.forwardslash.minus", "FileIcon": "doc", "FileTextIcon": "doc.text",
    "FolderIcon": "folder", "FolderSearchIcon": "folder", "GaugeIcon": "gauge.with.needle",
    "GitBranchIcon": "arrow.triangle.branch", "GitPullRequestIcon": "git.pull.request",
    "HistoryIcon": "clock.arrow.circlepath", "JiraLogo": "jira",
    "LayoutPanelLeftIcon": "sidebar.left", "LibraryIcon": "books.vertical",
    "ListChecksIcon": "checklist",
    "ListPlusIcon": "text.badge.plus", "ListTodoIcon": "checklist",
    "LockKeyholeIcon": "lock", "MessageCircleIcon": "bubble.left",
    "MessagesSquareIcon": "bubble.left.and.bubble.right", "MicIcon": "mic",
    "NetworkIcon": "point.3.connected.trianglepath.dotted", "PaperclipIcon": "paperclip",
    "PuzzleIcon": "puzzlepiece.extension", "RadioIcon": "dot.radiowaves.left.and.right", "RotateCcwIcon": "arrow.counterclockwise",
    "ScrollTextIcon": "scroll", "ShapesIcon": "square.on.circle", "TerminalIcon": "terminal",
    "TextSearchIcon": "text.magnifyingglass",
    "TimerIcon": "timer", "UploadIcon": "square.and.arrow.up",
    "WaypointsIcon": "point.topleft.down.to.point.bottomright.curvepath",
    "WorkflowIcon": "flowchart",
  ]
}
