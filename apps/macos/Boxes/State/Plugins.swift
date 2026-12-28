import Foundation

extension APIClient {
  /// Asks where to connect a plugin. The server ties the answer to one browser with a cookie, and
  /// that browser is the page this app shows, not the app's own requests. So the cookie is
  /// returned to be put there, and kept nowhere else.
  fileprivate func beginConnecting(_ id: String) async throws -> (PluginConnection, [HTTPCookie]) {
    let request = request("POST", "/plugins/\(id)/connect", body: Data("{}".utf8))
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    let session = URLSession(configuration: configuration)
    defer { session.finishTasksAndInvalidate() }
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse, let url = http.url else {
      throw Problem("The server gave no answer.")
    }
    guard (200..<300).contains(http.statusCode) else {
      throw Self.failure(status: http.statusCode, data: data)
    }
    let headers = http.allHeaderFields as? [String: String] ?? [:]
    return (
      try JSONDecoder().decode(PluginConnection.self, from: data),
      HTTPCookie.cookies(withResponseHeaderFields: headers, for: url)
    )
  }
}

// Connecting GitLab, after the web app's `components/gitlab-connection.tsx`.
extension AppModel {
  /// How the person's GitLab connection stands. Nil where GitLab is no plugin.
  var gitlabPlugin: PluginStatus? { library.plugins?.first { $0.id == "gitlab" } }

  func disconnectGitLab() async throws {
    try await client.disconnectPlugin("gitlab")
    await gitlabChanged()
  }

  func connectGitLab(token: String) async throws {
    try await client.connectGitLab(token: token)
    await gitlabChanged()
  }

  /// Goes through GitLab's own sign-in. Returns false when that was closed without agreeing.
  func connectGitLab(_ oauth: GitLabOAuthConfig) async throws -> Bool {
    let client = client
    guard let back = SignInAddress.webApp(at: client.baseURL),
      let request = SignInRequest(OidcConfig(oauth), redirectUri: back)
    else { throw Problem("Cannot open the sign-in page of this GitLab.") }
    let page = BrowserVisit(
      title: "Connect GitLab", start: request.url, isAnswer: request.isAnswer)
    guard let answer = await visit(page) else { return false }
    let input = try request.input(from: answer)
    guard isStill(client) else { return false }
    try await client.connectGitLab(input)
    guard isStill(client) else { return false }
    await gitlabChanged()
    return true
  }

  /// The account decides about repositories and Reviews too.
  private func gitlabChanged() async {
    await library.loadPlugins()
    await reloadMe()
  }
}

// Connecting Jira, after the web app's `components/plugins.tsx`.
extension AppModel {
  private static let callback = "/v1/plugins/jira/callback"

  func disconnectJira() async throws {
    try await client.disconnectPlugin("jira")
    await library.loadPlugins()
  }

  /// Returns Atlassian's page to go on to, or nil when the demo is connected already.
  func connectJira(demo: Bool) async throws -> BrowserVisit? {
    let (answer, cookies) = try await client.beginConnecting("jira")
    // A deployment can change while the page is open. Never go on to Atlassian from the demo.
    if answer.demo == true || demo {
      await library.loadPlugins()
      return nil
    }
    // The server's own callback sends people back to the web app's page for plugins.
    guard let url = answer.url.flatMap(URL.init(string:)),
      SignInAddress(url) == SignInAddress(URL(string: "https://auth.atlassian.com/authorize")),
      let back = SignInAddress.query(url)["redirect_uri"], back.hasSuffix(Self.callback),
      let page = SignInAddress(
        URL(string: back.dropLast(Self.callback.count) + "/settings/plugins"))
    else { throw Problem("Unexpected Jira authorization URL.") }
    return BrowserVisit(title: "Connect Jira", start: url, cookies: cookies) {
      SignInAddress($0) == page
    }
  }

  /// Lets the person agree on Atlassian's page, then says how it went on the page for plugins.
  func finishConnecting(_ jira: BrowserVisit) async {
    guard let answer = await visit(jira) else { return }
    library.jiraFailed = SignInAddress.query(answer)["jira"] != "connected"
    await library.loadPlugins()
  }
}
