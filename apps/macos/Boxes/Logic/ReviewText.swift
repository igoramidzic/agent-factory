import Foundation

// What the Reviews pages say about a merge request, worked out from what the API answers.
// Follows the web app's `pages/reviews.tsx` and `components/review-jobs.tsx`.

enum ReviewText {
  /// The date and time as this Mac writes them.
  static func date(_ iso: String) -> String {
    guard let date = Format.date(iso) else { return iso }
    return date.formatted(date: .numeric, time: .standard)
  }

  /// "new src/prices.ts:7"
  static func label(_ anchor: ReviewAnchor) -> String {
    anchor.side + " " + anchor.path + ":" + String(anchor.line)
  }

  /// Whether the line an anchor names is in the diff on screen.
  static func placed(_ anchor: ReviewAnchor, in diff: ReviewDiff?) -> Bool {
    diff?.files.contains { $0.holds(anchor) } == true
  }

  struct Fact: Identifiable {
    var name: String
    var value: String
    var id: String { name }
  }

  /// Whether it can be merged, in five facts.
  static func readiness(_ detail: ReviewDetail) -> [Fact] {
    var approvals = "Unavailable"
    if let given = detail.approvals {
      let state =
        given.approved == true
        ? "Approved"
        : given.remaining.map { "\($0) remaining" }
          ?? (given.approved == false ? "Pending" : "Unknown")
      approvals = ([state] + given.by.map { "@" + $0 }).joined(separator: " · ")
    }
    let facts = [
      ("Pipeline", detail.pipeline),
      ("Merge", detail.mergeStatus.replacingOccurrences(of: "_", with: " ")),
      ("Conflicts", detail.conflicts.map { $0 ? "Yes" : "No" } ?? "Unknown"),
      ("Reviewers", detail.reviewers?.map { "@" + $0 }.joined(separator: ", ") ?? "Unknown"),
      ("Approvals", approvals),
    ]
    return facts.map { Fact(name: $0.0, value: $0.1.isEmpty ? "None" : $0.1) }
  }

  static func pipeline(_ kind: String) -> String {
    switch kind {
    case "branch": "Branch pipeline"
    case "merge-request": "Merge request pipeline"
    case "merged-result": "Merged result · synthetic commit"
    case "waiting": "No pipeline reported for this commit"
    case "outdated": "Previous commit · waiting for a current pipeline"
    case "cross-project": "Cross-project pipeline unavailable"
    default: "Pipeline revision could not be verified"
    }
  }

  /// Failed jobs first, each group in the order GitLab lists it.
  static func sorted(_ jobs: [ReviewJob]) -> [ReviewJob] {
    jobs.filter { $0.status == "failed" } + jobs.filter { $0.status != "failed" }
  }

  /// The jobs listed before the rest are asked for: the first four, and none that failed is
  /// left out.
  static func visible(_ jobs: [ReviewJob], all: Bool, selected: Int?) -> [ReviewJob] {
    jobs.enumerated().filter { index, job in
      all || index < 4 || job.id == selected || job.status == "failed"
    }.map(\.element)
  }
}

extension ReviewDiff.File {
  func holds(_ anchor: ReviewAnchor) -> Bool { row(of: anchor) != nil }

  /// Which of its lines an anchor names.
  func row(of anchor: ReviewAnchor) -> Int? {
    let old = anchor.side == "old"
    guard (old ? oldPath : newPath) == anchor.path else { return nil }
    return lines.firstIndex { (old ? $0.old : $0.new) == anchor.line }
  }
}
