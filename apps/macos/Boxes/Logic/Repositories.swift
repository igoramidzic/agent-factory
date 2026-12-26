import Foundation

// Which repositories a person can pick, and how they are named. Follows the web app's
// `components/repo-picker.tsx`, `components/repository-checklist.tsx` and `lib/format.ts`.

/// A repository a chat or a project can be given. `repo.ref` is there when the server already
/// knows it. One that a code host lists has a slug alone until it is first used.
struct RepoChoice: Identifiable, Equatable {
  /// The lower-case path, or the place in a checklist: one entry per repository.
  var key: String
  var repo: SelectedRepo
  var description = ""
  /// Why it cannot be picked.
  var blocked: String?
  /// Where it stands among the repositories already chosen, in a checklist.
  var checkedIndex: Int?

  var id: String { key }

  /// Its whole path, as a checklist shows it.
  var fullName: String {
    let path = RepoNames.path(repo.slug)
    let whole = path.range(of: #"^[\w.-]+(?:/[\w.-]+)+$"#, options: .regularExpression) != nil
    return whole ? path : repo.ref.map { $0.tla + "/" + $0.repo } ?? repo.slug
  }

  /// The account or team it belongs to.
  var owner: String { fullName.split(separator: "/").first.map(String.init) ?? fullName }
}

struct RepoGroup: Identifiable, Equatable {
  var heading: String
  var choices: [RepoChoice]

  var id: String { heading }
}

enum RepoNames {
  /// A clone address without GitHub's host and without ".git".
  static func path(_ slug: String) -> String {
    slug
      .replacingOccurrences(
        of: #"^(https://github\.com/|git@github\.com:)"#, with: "",
        options: [.regularExpression, .caseInsensitive])
      .replacingOccurrences(
        of: #"\.git$"#, with: "", options: [.regularExpression, .caseInsensitive])
  }

  static func isGitHub(_ slug: String) -> Bool {
    slug.range(
      of: #"^(https://github\.com/|git@github\.com:)"#,
      options: [.regularExpression, .caseInsensitive]) != nil
  }

  /// A repository's own name: the last part of its path or clone address.
  static func short(_ slug: String) -> String {
    let path = slug.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(
        of: #"\.git/?$"#, with: "", options: [.regularExpression, .caseInsensitive])
      .replacingOccurrences(of: #"/+$"#, with: "", options: .regularExpression)
    let name = path.split(whereSeparator: { $0 == "/" || $0 == ":" }).last.map(String.init) ?? ""
    return name.isEmpty ? slug : name
  }

  /// "github" or "gitlab", from the catalog's entry or else the address. Nil for a plain
  /// repository.
  static func host(_ provider: String?, url: String?) -> String? {
    if provider == "github" || provider == "gitlab" { return provider }
    guard let url, url.range(of: #"^https?://"#, options: [.regularExpression, .caseInsensitive]) != nil,
      let host = URL(string: url)?.host()?.lowercased()
    else { return nil }
    if host == "github.com" { return "github" }
    return host.range(of: #"(^|\.)gitlab\."#, options: .regularExpression) != nil ? "gitlab" : nil
  }

  /// The top-level group every repository of the catalog sits in, when there is just one:
  /// naming it on every repository says nothing.
  static func home(_ slugs: [String]) -> String? {
    var home: String?
    for slug in slugs
    where slug.range(of: #"^https?://"#, options: [.regularExpression, .caseInsensitive]) == nil {
      let parts = slug.split(separator: "/", omittingEmptySubsequences: false)
      guard parts.count > 1, let group = parts.first, !group.isEmpty else { return nil }
      if let home {
        if home.lowercased() != group.lowercased() { return nil }
      } else {
        home = String(group)
      }
    }
    return home
  }

  /// A path without the group that every other path shares.
  static func shortened(_ path: String, home: String?) -> String {
    guard let home, path.count > home.count + 1,
      path.lowercased().hasPrefix(home.lowercased() + "/")
    else { return path }
    return String(path.dropFirst(home.count + 1))
  }
}

enum RepoGroups {
  private static func githubKey(_ slug: String) -> String {
    "github:" + RepoNames.path(slug).lowercased()
  }

  /// The key a picked repository goes by in the groups.
  static func key(_ repo: SelectedRepo?) -> String? {
    guard let repo else { return nil }
    return repo.provider == "github" ? githubKey(repo.slug) : repo.slug.lowercased()
  }

  /// Repositories of the person's recent chats, newest first; the rest they can work on; GitHub
  /// repositories not used before; and those they can see but not push to. With `selected`, the
  /// groups of a checklist, which keeps what is chosen in its place.
  ///
  /// `chat` is for a chat or a project. Without it, the groups are a ticket's.
  static func of(
    chats: [TaskDto], catalog: CatalogResponse?, gitlab: GitLabStatus?, github: GitHubStatus?,
    search: String, selected: [SelectedRepo]? = nil, chat: Bool = true
  ) -> [RepoGroup] {
    let needle = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    func matches(_ choice: RepoChoice) -> Bool {
      if needle.isEmpty { return true }
      let ref = choice.repo.ref
      return "\(choice.repo.slug) \(ref?.tla ?? "")/\(ref?.repo ?? "") \(choice.description)"
        .lowercased().contains(needle)
    }

    var seen: Set<String> = []
    var byRef: [RepoRef: RepoChoice] = [:]
    var bySlug: [String: RepoChoice] = [:]
    var known: [String] = []
    for tla in catalog?.tlas ?? [] {
      for repo in tla.repos {
        let hosted =
          repo.scmProvider == "github"
          || (repo.scmProvider == "git" && RepoNames.isGitHub(repo.slug))
        let ref = RepoRef(tla: tla.key, repo: repo.name)
        let choice = RepoChoice(
          key: hosted ? githubKey(repo.slug) : repo.slug.lowercased(),
          repo: SelectedRepo(slug: repo.slug, provider: hosted ? "github" : nil, ref: ref),
          description: repo.description ?? "")
        byRef[ref] = choice
        if bySlug[choice.key] == nil {
          bySlug[choice.key] = choice
          known.append(choice.key)
        }
      }
    }

    let refused = Set(
      (gitlab?.projects ?? []).filter { project in
        // In a chat with a working copy, a saved project is read-only evidence. Discovery
        // alone never grants access.
        let source = selected?.isEmpty == false && bySlug[project.slug.lowercased()] != nil
        if chat && catalog?.readOnlyChats == true { return project.defaultBranch == nil }
        return (!project.canPush && !source) || project.defaultBranch == nil || project.archived
      }.map { $0.slug.lowercased() })

    var recent: [RepoChoice] = []
    for task in chats {
      guard let ref = task.repository, let choice = byRef[ref], !seen.contains(choice.key),
        !refused.contains(choice.key)
      else { continue }
      seen.insert(choice.key)
      if matches(choice) { recent.append(choice) }
    }

    var yours: [RepoChoice] = []
    var others: [RepoChoice] = []
    for project in gitlab?.projects ?? [] {
      let key = project.slug.lowercased()
      guard seen.insert(key).inserted else { continue }
      // GitLab has already searched these.
      var choice =
        bySlug[key]
        ?? RepoChoice(
          key: key, repo: SelectedRepo(slug: project.slug), description: project.description)
      if refused.contains(key) {
        choice.repo.ref = nil
        choice.blocked =
          project.archived
          ? "Archived"
          : project.defaultBranch == nil
            ? "Empty: no branch yet"
            : "Your role is \(project.role): pushing needs Developer"
        others.append(choice)
      } else {
        yours.append(choice)
      }
    }
    // What the catalog lists that GitLab did not: another host, or not in this search.
    for key in known {
      guard !seen.contains(key), let choice = bySlug[key], matches(choice) else { continue }
      seen.insert(key)
      yours.append(choice)
    }

    var discovered: [RepoChoice] = []
    for project in github?.projects ?? [] {
      let key = githubKey(project.slug)
      if bySlug[key] != nil { continue }
      var choice = RepoChoice(
        key: key, repo: SelectedRepo(slug: project.slug, provider: "github"),
        description: project.description)
      guard matches(choice) else { continue }
      choice.blocked =
        project.archived
        ? "Archived"
        : project.defaultBranch.isEmpty
          ? "No default branch" : project.canPush ? nil : "No push access"
      if choice.blocked == nil { discovered.append(choice) } else { others.append(choice) }
    }

    var groups = [
      RepoGroup(heading: "Recently used", choices: recent),
      RepoGroup(heading: "You can work on", choices: yours),
      RepoGroup(heading: "GitHub", choices: discovered),
      RepoGroup(heading: "No access to push", choices: others),
    ]
    if let selected {
      var present: Set<Int> = []
      for group in groups.indices {
        for index in groups[group].choices.indices {
          let choice = groups[group].choices[index]
          guard
            let place = selected.firstIndex(where: { repo in
              key(repo) == choice.key || (repo.ref != nil && repo.ref == choice.repo.ref)
            })
          else { continue }
          groups[group].choices[index].checkedIndex = place
          present.insert(place)
        }
      }
      // One that left the catalog, or that the current search does not find, still needs a way
      // to be unchecked.
      let extras = selected.enumerated().compactMap { index, repo -> RepoChoice? in
        let choice = RepoChoice(key: "picked:\(index)", repo: repo, checkedIndex: index)
        return present.contains(index) || !matches(choice) ? nil : choice
      }
      groups.insert(RepoGroup(heading: "Selected", choices: extras), at: 0)
    }
    return groups.filter { !$0.choices.isEmpty }
  }
}

/// A repository the agent's answer says the request needs, to work in from here on.
struct RepositoryTarget: Identifiable, Equatable {
  var repo: SelectedRepo
  var discovery: DiscoveryRepository?
  /// The agent proposed this for a requested change, so attaching also starts the work.
  var start = false

  var id: String { (discovery?.provider ?? "") + "/" + repo.slug }

  var name: String {
    repoTarget(tla: repo.ref?.tla, repo: repo.ref?.repo, slug: repo.slug) ?? repo.slug
  }

  /// Nil unless the answer says that the request needs a working repository. An answer to
  /// another turn than `turn` says nothing about this one.
  static func suggested(by event: EventDto?, turn: Int) -> [RepositoryTarget]? {
    guard let event, event.type == "task.completed", event.payload.int("turn") == turn else {
      return nil
    }
    let answer = event.payload
    let workIn = answer.decode(DiscoveryRepository.self, "workIn")
    guard workIn != nil || answer.truthy("chooseRepository") else { return nil }
    var targets: [RepositoryTarget] = []
    func add(_ discovery: DiscoveryRepository, start: Bool = false) {
      let target = RepositoryTarget(
        repo: SelectedRepo(
          slug: discovery.slug, provider: discovery.provider == "github" ? "github" : nil,
          ref: discovery.ref),
        discovery: discovery, start: start)
      guard discovery.readOnly != true, discovery.provider != "git" || discovery.ref != nil,
        !targets.contains(where: { $0.id == target.id })
      else { return }
      targets.append(target)
    }
    if let workIn { add(workIn, start: answer.truthy("continueRequest")) }
    for citation in answer["citations"]?.decode([FileCitation].self) ?? [] {
      guard var discovery = citation.discovery else { continue }
      discovery.sha = citation.sha
      add(discovery)
    }
    return targets
  }
}
