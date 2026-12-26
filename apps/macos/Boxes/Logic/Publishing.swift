import Foundation

// What publishing a draft says and does next. Follows the web app's `publication.tsx`,
// `publication-step.tsx` and `lib/publication-prompts.ts`.

/// What publishing the draft does next, in its host's words.
struct PublishVerb: Equatable {
  var label: String
  var hint: String
}

enum Publishing {
  static func status(_ phase: String) -> String {
    switch phase {
    case "preparing": "Preparing publication…"
    case "ready": "Ready for your confirmation"
    case "queued": "Waiting to publish…"
    case "pushing": "Pushing the commit…"
    case "pushed": "Branch pushed. Checking the request…"
    case "creating": "Creating the request…"
    case "finishing": "Finishing the request…"
    case "reconciling": "Checking the remote…"
    case "uncertain": "Remote result unknown"
    case "missing": "Branch pushed"
    case "blocked": "Publication blocked"
    case "stopped": "Publication stopped"
    case "published": "Published"
    default: phase
    }
  }

  /// What a push under way is doing.
  static func activity(_ operation: String?) -> String {
    switch operation {
    case "pull-request": "Creating PR…"
    case "merge-request": "Creating MR…"
    case "push": "Pushing branch…"
    case "commit": "Pushing commit…"
    default: "Publishing…"
    }
  }

  /// "PR #12" or "MR !12".
  static func name(_ link: RequestLink, operation: String? = nil) -> String {
    let merge = operation == "merge-request" || link.url.contains("/merge_requests/")
    return (merge ? "MR !" : "PR #") + String(link.number)
  }

  static func verb(_ draft: Draft) -> PublishVerb {
    let github = draft.base.provider == "github"
    if let published = draft.published {
      return PublishVerb(
        label: "Commit",
        hint: published.link.map { "Push a commit to " + (github ? "#" : "!") + String($0.number) }
          ?? "Push a commit to " + published.branch)
    }
    if draft.base.provider == "git" {
      return PublishVerb(label: "Push branch", hint: "Push the draft to a new branch")
    }
    return github
      ? PublishVerb(label: "Create PR", hint: "Open a pull request")
      : PublishVerb(label: "Create MR", hint: "Open a merge request")
  }

  private static func kind(_ draft: Draft) -> String {
    draft.published == nil ? draft.base.provider : "commit"
  }

  /// What the person asks the agent when they choose to publish. The push needs no other yes.
  static func prompt(_ draft: Draft) -> String {
    switch kind(draft) {
    case "commit": "Commit these changes with a clear message and push them."
    case "git": "Push these changes to a new branch with a clear commit message."
    case "github": "Open a pull request with these changes."
    default: "Open a merge request with these changes."
    }
  }

  /// What “Not now” says instead.
  static func refusal(_ draft: Draft) -> String {
    switch kind(draft) {
    case "commit": "Don’t commit and push these changes yet."
    case "git": "Don’t push these changes yet."
    case "github": "Don’t open a pull request yet."
    default: "Don’t open a merge request yet."
    }
  }

  /// "Pull" or "Merge", for a request on the host of this kind.
  static func requestWord(_ provider: String?) -> String {
    provider == "github" ? "Pull request" : "Merge request"
  }
}

/// Where a repository's draft stands on its way out: what its button says, and whether there
/// is a prepared push to look at.
struct PublishState: Equatable {
  var draft: Draft
  /// Something is saved that was not pushed yet.
  var hasChanges: Bool
  /// The prepared push whose text the person went back to.
  var editing: String?

  var publication: Publication? { draft.publication }
  var active: Bool { publication?.isWorking ?? false }
  /// It is not known how the last push ended, or it ended halfway.
  var recovery: Bool { publication?.phase == "missing" || publication?.phase == "uncertain" }

  /// The prepared push still describes the saved draft exactly.
  var valid: Bool {
    guard let publication, let current = draft.current, draft.partial == nil else { return false }
    return current.id == publication.revision && current.digest == publication.digest
  }

  /// There is a prepared push, one under way or a finished one to look at.
  var shows: Bool {
    guard let publication else { return false }
    return active || recovery || (!hasChanges && publication.phase == "published")
      || (valid && editing != publication.id && publication.phase != "stopped")
  }

  /// Its host makes a request of it.
  var makesRequest: Bool { draft.published == nil && draft.base.provider != "git" }

  func disabled(pending: Bool, busy: Bool) -> Bool {
    pending || busy || draft.publishable != true || !hasChanges || draft.partial != nil
  }

  /// Why it cannot be published now.
  func reason(pending: Bool, busy: Bool) -> String {
    if pending { return "Submitting…" }
    if busy { return "Wait for the current turn to finish." }
    if draft.partial != nil { return "Resolve partial work in Changes first." }
    return hasChanges ? "Publication is disabled." : "No unpublished changes."
  }

  var label: String {
    let verb = Publishing.verb(draft).label
    guard shows, let publication else { return verb }
    if recovery { return "Recovery" }
    if active { return publication.phase == "preparing" ? "Details" : "Publishing" }
    switch publication.phase {
    case "ready": return "Confirm"
    case "published" where !hasChanges: return "Published"
    case "blocked": return "Blocked"
    default: return verb
    }
  }

  struct Text: Equatable {
    var message = ""
    var title = ""
    var body = ""
  }

  /// The text to start from: this publication's own, else the agent's, else any earlier one.
  func text(offer: PublicationOffer?) -> Text {
    let drafted = draft.current(offer)
    if !valid, let drafted {
      return Text(
        message: drafted.message, title: drafted.request.title, body: drafted.request.body)
    }
    var title = publication?.request?.title ?? ""
    if title.hasPrefix("Draft: ") { title = String(title.dropFirst(7)) }
    let body =
      publication?.request?.body.components(separatedBy: "\n\n<!-- publication ").first ?? ""
    let message = valid ? publication?.message?.components(separatedBy: "\n").first : nil
    return Text(message: message ?? "", title: title, body: body)
  }
}
