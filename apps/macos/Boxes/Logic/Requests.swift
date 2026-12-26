import Foundation

/// Each host's own words for the same thing, so the list reads the way it does there. Follows
/// the web app's `request-parts.tsx`.
struct RequestWords: Equatable {
  /// "Pull requests" at the start of a line, "pull requests" within one.
  var many: String
  var some: String
  var host: String
  var sign: String
  var runs: String
  /// "ada wants to merge a into b".
  var wants: String

  init(_ provider: String?) {
    let gitlab = provider == "gitlab"
    many = gitlab ? "Merge requests" : "Pull requests"
    some = many.lowercased()
    host = HostLink.name(provider)
    sign = gitlab ? "!" : "#"
    runs = gitlab ? "Pipeline" : "Checks"
    wants = gitlab ? "requested to merge" : "wants to merge"
  }
}

/// Which requests to list.
enum RequestScope: String, CaseIterable {
  case chat
  case repository

  var label: String { self == .chat ? "This chat" : "Repository" }
}

enum RequestState: String, CaseIterable {
  case open
  case merged
  case closed
  case all

  var label: String { rawValue.capitalized }

  func count(_ counts: RepositoryRequests.Counts) -> Int {
    switch self {
    case .open: counts.open
    case .merged: counts.merged
    case .closed: counts.closed
    case .all: counts.all
    }
  }
}

enum Requests {
  /// GitLab keeps "Draft:" in the title itself. Say it once.
  static func saysDraft(_ request: RepositoryRequest) -> Bool {
    request.draft
      && request.title.range(
        of: #"^\s*(\[draft\]|draft:)"#, options: [.regularExpression, .caseInsensitive]) == nil
  }

  /// What a list with nothing in it says.
  static func none(_ words: RequestWords, state: RequestState, scope: RequestScope) -> String {
    if state != .all { return "There are no \(state.rawValue) \(words.some)." }
    return scope == .chat
      ? "This chat has not opened any \(words.some) yet."
      : "This repository has no \(words.some) yet."
  }

  /// A review comment as its author sees it on the code host: without hidden comments and the
  /// layout tags that Markdown here would print as text. Follows the web app's `commentText`.
  static func commentText(_ body: String) -> String {
    let options: String.CompareOptions = [.regularExpression, .caseInsensitive]
    return
      body
      .replacingOccurrences(of: #"<!--[\s\S]*?(?:-->|\z)"#, with: "", options: options)
      .replacingOccurrences(
        of: #"</?(?:details|summary|p|div|span|sub|sup|kbd|br|hr)(?:\s[^<>]*)?/?>"#, with: "\n",
        options: options
      )
      .replacingOccurrences(of: #"\n{3,}"#, with: "\n\n", options: options)
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }
}
