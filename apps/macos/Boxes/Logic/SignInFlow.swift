import CryptoKit
import Foundation

/// The authorization code flow with PKCE, after the web app's `lib/redirect-sign-in.ts`. The
/// provider sends the browser back with a code, which the server trades for a token of its own
/// with the verifier that only this request knows.
struct SignInRequest: Sendable {
  /// The provider's sign-in page for this request.
  let url: URL
  /// The address the provider sends people back to.
  let redirectUri: String
  private let state: String
  private let verifier: String
  private let nonce: String

  /// `silent` asks the provider to answer at once from a session it already has, or not at all.
  init?(_ target: OidcConfig, redirectUri: String, silent: Bool = false) {
    let verifier = Self.random(48)
    let state = Self.random(24)
    let nonce = Self.random(24)
    guard var url = URLComponents(string: target.authorizationEndpoint), Self.isSafe(url) else {
      return nil
    }
    var query = [
      ("client_id", target.clientId),
      ("redirect_uri", redirectUri),
      ("response_type", "code"),
      ("scope", target.scope),
      ("state", state),
      ("nonce", nonce),
      ("code_challenge", Self.base64url(SHA256.hash(data: Data(verifier.utf8)))),
      ("code_challenge_method", "S256"),
    ]
    if silent { query.append(("prompt", "none")) }
    let names = Set(query.map(\.0))
    // The address may come with settings of its own, which stay.
    let own = (url.queryItems ?? []).filter { !names.contains($0.name) }
    url.queryItems = own + query.map { URLQueryItem(name: $0.0, value: $0.1) }
    url.percentEncodedQuery = url.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    guard let address = url.url else { return nil }
    self.url = address
    self.redirectUri = redirectUri
    self.state = state
    self.verifier = verifier
    self.nonce = nonce
  }

  /// Whether the provider is done and sends the person back. Its address is the web app's own,
  /// which this app never loads: it only takes the answer out of it.
  func isAnswer(_ url: URL) -> Bool {
    guard let back = SignInAddress(url), back == SignInAddress(URL(string: redirectUri)) else {
      return false
    }
    let names = SignInAddress.query(url)
    return names["code"] != nil || names["error"] != nil
  }

  /// What the provider answered with: a code for the server, or why there is none.
  func input(from answer: URL) throws -> OAuthLoginInput {
    let query = SignInAddress.query(answer)
    // Checked for an error too: any page can send people here with one, and its text is shown.
    guard query["state"] == state else {
      throw Problem("That sign-in was not started from this window. Sign in again.")
    }
    if let error = query["error"] {
      throw Problem("Sign-in did not complete: \(query["error_description"] ?? error)")
    }
    guard let code = query["code"], !code.isEmpty else {
      throw Problem("Sign-in did not complete: no code")
    }
    return OAuthLoginInput(
      code: code, codeVerifier: verifier, redirectUri: redirectUri, nonce: nonce)
  }

  /// Encrypted, or on this Mac, and with nothing hidden in the address.
  private static func isSafe(_ url: URLComponents) -> Bool {
    guard let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
      url.fragment == nil
    else { return false }
    return url.scheme?.lowercased() == "https"
      || (url.scheme?.lowercased() == "http" && SignInAddress.isThisMac(host))
  }

  private static func random(_ length: Int) -> String {
    base64url((0..<length).map { _ in UInt8.random(in: .min ... .max) })
  }

  private static func base64url(_ bytes: some Sequence<UInt8>) -> String {
    Data(bytes).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}

/// Where a page is, without what was asked of it. Two that are equal are the same page.
struct SignInAddress: Equatable {
  let scheme: String
  let host: String
  let port: Int?
  let path: String

  init?(_ url: URL?) {
    guard let url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
      let host = url.host(percentEncoded: false)?.lowercased()
    else { return nil }
    self.scheme = scheme
    self.host = host
    port = url.port == (scheme == "https" ? 443 : 80) ? nil : url.port
    let path = url.path(percentEncoded: true)
    self.path = path.isEmpty ? "/" : path
  }

  /// The web app's own address on this server, written as a browser writes it: that is the one
  /// registered with the provider.
  static func webApp(at server: URL) -> String? {
    guard let page = SignInAddress(server) else { return nil }
    let host = page.host.contains(":") ? "[\(page.host)]" : page.host
    let port = page.port.map { ":\($0)" } ?? ""
    let path = page.path.hasSuffix("/") ? page.path : page.path + "/"
    return page.scheme + "://" + host + port + path
  }

  static func isThisMac(_ host: String) -> Bool {
    ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host.lowercased())
  }

  /// The first of each name. A plus sign stands for a space, as in a form.
  static func query(_ url: URL) -> [String: String] {
    guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return [:] }
    parts.percentEncodedQuery = parts.percentEncodedQuery?
      .replacingOccurrences(of: "+", with: "%20")
    return Dictionary(
      (parts.queryItems ?? []).map { ($0.name, $0.value ?? "") },
      uniquingKeysWith: { first, _ in first })
  }
}
