import Foundation

/// Where a server sends people to sign in: the company's identity provider or GitLab.
struct SignInProvider: Equatable, Sendable {
  enum Kind { case oidc, gitlab }

  var kind: Kind
  var target: OidcConfig

  var title: String { kind == .gitlab ? "Sign in with GitLab" : "Sign in" }
}

// Signing in on a provider's own page, after the web app's `pages/sign-in.tsx`, and connecting
// Codebase Analyst the same way. The token of the server's own that comes of it goes where a
// typed one goes: `use(token:at:)` keeps it in the keychain. The code is used once and dropped.
extension AppModel {
  /// The company's provider, else GitLab's own sign-in, else nil: the server then wants a token.
  static func signInProvider(at server: URL) async -> SignInProvider? {
    let client = APIClient(baseURL: server, token: nil)
    if let target = try? await client.oidcConfig() {
      return SignInProvider(kind: .oidc, target: target)
    }
    guard let gitlab = try? await client.gitlabOAuthConfig() else { return nil }
    return SignInProvider(
      kind: .gitlab,
      target: OidcConfig(
        authorizationEndpoint: gitlab.url + "/oauth/authorize", clientId: gitlab.clientId,
        scope: gitlab.scope))
  }

  /// Signs in on the provider's page. Returns false when that was closed without signing in.
  func signIn(with provider: SignInProvider, at server: URL) async throws -> Bool {
    guard let back = SignInAddress.webApp(at: server),
      let request = SignInRequest(provider.target, redirectUri: back)
    else { throw Problem("Cannot open the sign-in page of this server.") }
    guard let answer = await visit(provider.title, request) else { return false }
    let input = try request.input(from: answer)
    let client = APIClient(baseURL: server, token: nil)
    let token =
      switch provider.kind {
      case .oidc: try await client.oidcLogin(input)
      case .gitlab: try await client.gitlabOAuthLogin(input)
      }
    try await use(token: token, at: server)
    return true
  }

  private func visit(_ title: String, _ request: SignInRequest) async -> URL? {
    await visit(BrowserVisit(title: title, start: request.url, isAnswer: request.isAnswer))
  }

  /// Shows a page over the window until it is done or closed.
  func visit(_ visit: BrowserVisit) async -> URL? {
    browser?.end()
    browser = visit
    let answer = await visit.result()
    if browser === visit { browser = nil }
    return answer
  }

  // MARK: Codebase Analyst

  /// Lets the server's Codebase Analyst answer for this person.
  func connectAnalyst() {
    guard browser == nil, let analyst = me?.analyst else { return }
    let client = client
    Task {
      // Some servers use the main site's address, which their provider already knows.
      guard
        let back = analyst.rootRedirectUri ?? SignInAddress.webApp(at: client.baseURL),
        let target = try? await client.analystConfig(),
        let request = SignInRequest(target, redirectUri: back)
      else {
        toast("Couldn’t start the Codebase Analyst connection. Try again.", isError: true)
        return
      }
      guard let answer = await visit("Connect Codebase Analyst", request) else { return }
      do {
        try await client.connectAnalyst(try request.input(from: answer))
        guard isStill(client) else { return }
        await reloadMe()
        toast("Codebase Analyst connected.")
      } catch {
        guard isStill(client) else { return }
        toast(
          (error as? APIError)?.code == "analyst_identity"
            ? "Connect with the verified company email for your GitLab account."
            : "Couldn’t connect Codebase Analyst. Try again from Account.", isError: true)
      }
    }
  }

  /// Connects from the session that signing in left with the provider, without showing or asking
  /// anything. Without such a session it stays for the person to do from the account menu.
  func connectAnalystQuietly() async {
    guard BrowserVisit.remembers, hasToken, let analyst = me?.analyst, !analyst.connected,
      let back = analyst.rootRedirectUri
    else { return }
    let client = client
    guard let target = try? await client.analystConfig(),
      let request = SignInRequest(target, redirectUri: back, silent: true)
    else { return }
    let visit = BrowserVisit(title: "", start: request.url, isAnswer: request.isAnswer)
    let limit = Task {
      try? await Task.sleep(for: .seconds(8))
      visit.end()
    }
    defer { limit.cancel() }
    guard let answer = await visit.result(), isStill(client),
      let input = try? request.input(from: answer),
      (try? await client.connectAnalyst(input)) != nil, isStill(client)
    else { return }
    await reloadMe()
  }

  /// Nobody signed out or in while something was under way.
  private func isStill(_ client: APIClient) -> Bool {
    self.client.token == client.token && self.client.baseURL == client.baseURL
  }
}
