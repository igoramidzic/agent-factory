import Foundation

// Merge request reviews, as `packages/core/src/review-contract.ts` has them.

struct ReviewKey: Codable, Equatable, Hashable, Sendable {
  var project: Int
  var iid: Int
}

struct ReviewRow: Codable, Equatable, Identifiable, Sendable {
  var project: Int
  var iid: Int
  var slug: String
  var title: String
  var author: String
  var draft: Bool
  var updated: String

  var key: ReviewKey { ReviewKey(project: project, iid: iid) }
  var id: ReviewKey { key }
}

struct ReviewList: Codable, Equatable, Sendable {
  var items: [ReviewRow]
  var next: Int?
}

/// The exact version of a merge request that something is said of.
struct ReviewPin: Codable, Equatable, Hashable, Sendable {
  var project: Int
  var iid: Int
  var version: Int
  var base: String
  var start: String
  var head: String
  var source: String
  var target: String
  var state: String
}

struct ReviewJobRef: Codable, Equatable, Hashable, Sendable {
  var kind = "job"
  var pipeline: Int
  var job: Int
}

struct ReviewTrace: Codable, Equatable, Sendable {
  struct Line: Codable, Equatable, Sendable {
    var number: Int
    var text: String
  }

  var ref: ReviewJobRef
  var sha: String
  var lines: [Line]
}

struct ReviewJob: Codable, Equatable, Identifiable, Sendable {
  var id: Int
  var stage: String
  var name: String
  var status: String
  var duration: Double?
  var url: String
  var erased: Bool
  var optional: Bool
}

struct ReviewCi: Codable, Equatable, Sendable {
  /// `waiting`, `branch`, `merge-request`, `merged-result`, `outdated`, `cross-project` or
  /// `unsupported`.
  var kind: String
  var pipeline: Int?
  var sha: String?
  var url: String?
  var status: String
  var jobs: [ReviewJob]?
  var partial: Bool
  var traces: Bool
}

struct ReviewAnchor: Codable, Equatable, Hashable, Sendable {
  var path: String
  /// `old` or `new`.
  var side: String
  var line: Int
}

/// Where an answer points: a line of the diff, a comment, or a line of a job's log.
enum ReviewCitation: Codable, Equatable, Hashable, Sendable {
  case line(ReviewAnchor)
  case note(Int)
  case job(Int, line: Int)

  private enum Key: CodingKey { case path, side, line, note, job }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: Key.self)
    if let note = try values.decodeIfPresent(Int.self, forKey: .note) {
      self = .note(note)
    } else if let job = try values.decodeIfPresent(Int.self, forKey: .job) {
      self = .job(job, line: try values.decode(Int.self, forKey: .line))
    } else {
      self = .line(try ReviewAnchor(from: decoder))
    }
  }

  func encode(to encoder: Encoder) throws {
    var values = encoder.container(keyedBy: Key.self)
    switch self {
    case .line(let anchor): try anchor.encode(to: encoder)
    case .note(let id): try values.encode(id, forKey: .note)
    case .job(let id, let line):
      try values.encode(id, forKey: .job)
      try values.encode(line, forKey: .line)
    }
  }
}

struct ReviewChat: Codable, Equatable, Sendable {
  struct Answer: Codable, Equatable, Sendable {
    var text: String
    var citations: [ReviewCitation]
    /// It was given for an earlier version of the merge request.
    var stale: Bool
  }

  struct Turn: Codable, Equatable, Identifiable, Sendable {
    var turn: Int
    var pin: ReviewPin
    var job: ReviewJobRef?
    var question: String
    var answer: Answer?
    var pending: Bool

    var id: Int { turn }
  }

  var taskId: String
  var published: Bool
  var fixes: Bool?
  var busy: Bool
  var turns: [Turn]
}

struct DiscussionThreadRef: Codable, Equatable, Hashable, Sendable {
  var id: String
  var version: String
}

struct DiscussionThread: Codable, Equatable, Identifiable, Sendable {
  struct Note: Codable, Equatable, Identifiable, Sendable {
    var id: Int
    var author: String
    var body: String
    var created: String
    /// `current`, `outdated` or `unplaced`.
    var placement: String
    var anchor: ReviewAnchor?
  }

  var id: String
  var unresolved: Bool?
  var version: String?
  var notes: [Note]
}

struct DiscussionPage: Codable, Equatable, Sendable {
  var next: Int?
  var partial: Bool
  var threads: [DiscussionThread]
}

struct DiscussionReceipt: Codable, Equatable, Sendable {
  var requestId: String
  var thread: String
  /// `reply`, `resolve` or `reopen`.
  var action: String
  /// `confirmed`, `uncertain` or `rejected`.
  var status: String
}

struct ReviewDetail: Codable, Equatable, Sendable {
  struct Approvals: Codable, Equatable, Sendable {
    var approved: Bool?
    var remaining: Int?
    var by: [String]
  }

  struct Actions: Codable, Equatable, Sendable {
    var actor: Int
    var login: String
    var canResolve: Bool
    var pending: [DiscussionReceipt]
  }

  var project: Int
  var iid: Int
  var slug: String
  var title: String
  var author: String
  var draft: Bool
  var updated: String
  var url: String
  var created: String
  var state: String
  var source: String
  var target: String
  var reviewers: [String]?
  var fork: Bool
  var head: String?
  var pin: ReviewPin?
  var pipeline: String
  var ci: ReviewCi?
  var conflicts: Bool?
  var mergeStatus: String
  var approvals: Approvals?
  var discussions: DiscussionPage
  var discussionActions: Actions?
  var chat: ReviewChat?

  var key: ReviewKey { ReviewKey(project: project, iid: iid) }
}

struct ReviewDiff: Codable, Equatable, Sendable {
  struct Line: Codable, Equatable, Sendable {
    var old: Int?
    var new: Int?
    var text: String
  }

  struct File: Codable, Equatable, Identifiable, Sendable {
    var oldPath: String
    var newPath: String
    var status: String
    /// Why its lines are left out: `binary`, `collapsed`, `too large`, `unavailable` or
    /// `protected`.
    var omitted: String?
    var lines: [Line]

    var id: String { newPath + "\u{0}" + oldPath }
  }

  var partial: Bool
  var files: [File]
}

struct ReviewQuestionInput: Codable, Equatable, Sendable {
  var job: ReviewJobRef?
  var pin: ReviewPin
  var requestId: String
  var question: String
}

struct ReviewFixInput: Codable, Equatable, Sendable {
  /// A failed job, or up to eight threads.
  enum Selection: Codable, Equatable, Sendable {
    case job(ReviewJobRef)
    case discussions([DiscussionThreadRef])

    private enum Key: CodingKey { case kind, threads }

    init(from decoder: Decoder) throws {
      let values = try decoder.container(keyedBy: Key.self)
      if try values.decode(String.self, forKey: .kind) == "job" {
        self = .job(try ReviewJobRef(from: decoder))
      } else {
        self = .discussions(try values.decode([DiscussionThreadRef].self, forKey: .threads))
      }
    }

    func encode(to encoder: Encoder) throws {
      switch self {
      case .job(let ref): try ref.encode(to: encoder)
      case .discussions(let threads):
        var values = encoder.container(keyedBy: Key.self)
        try values.encode("discussions", forKey: .kind)
        try values.encode(threads, forKey: .threads)
      }
    }
  }

  var taskId: String
  var requestId: String
  var pin: ReviewPin
  var selection: Selection
}

/// The shapes of `discussionActionSchema`: a reply, a resolve or reopen, and a check of one
/// whose outcome was never heard.
struct DiscussionActionInput: Codable, Equatable, Sendable {
  var action: String
  var requestId: String
  var actor: Int?
  var pin: ReviewPin?
  var thread: DiscussionThreadRef?
  var body: String?
  // Only to check.
  var project: Int?
  var iid: Int?
}
