import Foundation
import Observation

/// The files that can be named in a message. Each repository's list is read once while someone
/// searches it. What they type stays in the app.
@MainActor
@Observable
final class FileSuggestions {
  struct Found: Equatable {
    var matches: [FileMatch] = []
    var status: String?
    /// These are repositories to choose from, not files.
    var repositories = false
  }

  private struct Key: Hashable {
    var source: FileSource
    var revision: Int?
  }

  private enum Files {
    case loading
    case failed
    case loaded(RepositoryFiles, at: Date)
  }

  private var files: [Key: Files] = [:]

  /// The repositories to search, their files' keys and whether one has to be named first.
  private func sources(_ scope: FileScope, _ query: String, _ catalog: CatalogResponse?) -> (
    refs: [RepoRef], keys: [Key], browsing: Bool, choose: Bool, choices: [RepoRef]
  ) {
    let browsing = scope.repositories.isEmpty
    let choices =
      browsing
      ? (catalog?.tlas ?? []).flatMap { tla in
        tla.repos.map { RepoRef(tla: tla.key, repo: $0.name) }
      } : scope.repositories
    // A large catalog is not opened all at once.
    let choose = browsing && choices.count > FileSearch.maxTrees
    let refs =
      choose
      ? choices.filter { query.lowercased().hasPrefix(FileSearch.prefix($0).lowercased()) }
      : choices
    let keys = refs.indices.map { index in
      browsing
        ? Key(source: .repository(refs[index]))
        : Key(source: scope.source(index), revision: scope.chat?.revision)
    }
    return (refs, keys, browsing, choose, choices)
  }

  /// Reads the lists a search needs, unless they were read a moment ago.
  func load(_ scope: FileScope, _ query: String, catalog: CatalogResponse?, client: APIClient) {
    guard !query.isEmpty else { return }
    for key in sources(scope, query, catalog).keys {
      switch files[key] {
      case .loading: continue
      case .loaded(_, let at) where Date().timeIntervalSince(at) < 15: continue
      // Tried once per search. Dismissing it and searching again tries once more.
      case .failed: continue
      case .loaded(let list, _):
        // Shown while it is read again, and only once.
        files[key] = .loaded(list, at: Date())
        read(key, client)
      case nil:
        files[key] = .loading
        read(key, client)
      }
    }
  }

  private func read(_ key: Key, _ client: APIClient) {
    Task {
      do {
        files[key] = .loaded(try await client.repositoryFiles(key.source), at: Date())
      } catch {
        if case .loaded? = files[key] { return }
        files[key] = .failed
      }
    }
  }

  /// The search was put away, so what failed is tried again in the next one.
  func rest() {
    files = files.filter { if case .failed = $0.value { false } else { true } }
  }

  func find(_ scope: FileScope, _ query: String, catalog: CatalogResponse?, catalogFailed: Bool)
    -> Found
  {
    if query.isEmpty { return Found(status: "Type to search files") }
    let (refs, keys, browsing, choose, choices) = sources(scope, query, catalog)
    if browsing, catalog == nil {
      return Found(status: catalogFailed ? "Could not load repositories." : "Loading repositories…")
    }
    if choose, refs.isEmpty {
      let matches = FileSearch.repositories(choices, query)
      return Found(
        matches: matches,
        status: matches.isEmpty ? "No matching repositories" : "Choose a repository to see files",
        repositories: true)
    }
    var groups: [FileSearch.Group] = []
    var loading = false
    var failed = false
    var partial = false
    for (index, key) in keys.enumerated() {
      let prefix = browsing || index > 0 ? FileSearch.prefix(refs[index]) : ""
      switch files[key] {
      case .loaded(let list, _):
        groups.append(.init(prefix: prefix, paths: list.paths))
        partial = partial || list.truncated
      case .failed: failed = true
      case .loading, nil: loading = true
      }
    }
    let matches = FileSearch.match(groups, query)
    let status: String? =
      if loading {
        "Loading files…"
      } else if failed {
        matches.isEmpty
          ? "Could not load files. Dismiss and search again to retry."
          : "Some repositories are unavailable."
      } else if keys.isEmpty {
        "Choose a project with a repository to see files."
      } else if partial {
        matches.isEmpty
          ? "No matches in the available files." : "Only part of the file list is available."
      } else {
        matches.isEmpty ? "No matching files" : nil
      }
    return Found(matches: matches, status: status)
  }

  #if DEBUG
    /// Made-up files, so that a check needs no server.
    func debugShow(_ scope: FileScope, _ paths: [String]) {
      for index in scope.repositories.indices {
        let key = Key(source: scope.source(index), revision: scope.chat?.revision)
        files[key] = .loaded(
          RepositoryFiles(paths: paths, truncated: false), at: .distantFuture)
      }
    }
  #endif
}
