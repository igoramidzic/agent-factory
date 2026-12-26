import Observation
import WebKit

/// Another service's page, such as a sign-in, shown inside the app until that service sends the
/// person back.
///
/// Where it sends them is the web app's own address, the only one it knows. So the app watches
/// for that address, takes the answer out of it and loads nothing from it. The system's own
/// sign-in window cannot do this: it only returns to a scheme or a site registered for the app.
@MainActor
@Observable
final class BrowserVisit: NSObject, Identifiable {
  nonisolated let id = UUID()
  let title: String
  /// The page on screen, so that people see whose it is before they type a password into it.
  private(set) var page: URL?
  private(set) var loading = true
  private(set) var problem: String?

  @ObservationIgnored let web: WKWebView
  @ObservationIgnored private let start: URL
  @ObservationIgnored private let cookies: [HTTPCookie]
  @ObservationIgnored private let isAnswer: (URL) -> Bool
  @ObservationIgnored private var waiting: CheckedContinuation<URL?, Never>?
  @ObservationIgnored private var over = false

  /// Shared by the visits of one session, so that who signed in once need not do it again to
  /// connect something else. In memory only: nothing of it is left on the disk.
  private static var store = WKWebsiteDataStore.nonPersistent()
  /// Someone signed in on one of these pages, which its site may still remember.
  private(set) static var remembers = false

  /// Leaves nothing of the last person for the next one.
  static func forget() {
    store = .nonPersistent()
    remembers = false
  }

  init(title: String, start: URL, cookies: [HTTPCookie] = [], isAnswer: @escaping (URL) -> Bool) {
    self.title = title
    self.start = start
    self.cookies = cookies
    self.isAnswer = isAnswer
    page = start
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = Self.store
    web = WKWebView(
      frame: CGRect(x: 0, y: 0, width: 560, height: 640), configuration: configuration)
    super.init()
    web.navigationDelegate = self
    web.uiDelegate = self
  }

  /// The address the person was sent back to, or nil when they closed the page first.
  func result() async -> URL? {
    let store = web.configuration.websiteDataStore.httpCookieStore
    for cookie in cookies { await store.setCookie(cookie) }
    if over { return nil }
    web.load(URLRequest(url: start))
    return await withCheckedContinuation { waiting = $0 }
  }

  func retry() {
    problem = nil
    loading = true
    web.load(URLRequest(url: start))
  }

  func end() { finish(nil) }

  private func finish(_ answer: URL?) {
    guard !over else { return }
    over = true
    if answer != nil { Self.remembers = true }
    web.stopLoading()
    waiting?.resume(returning: answer)
    waiting = nil
  }

  private func failed(_ error: Error) {
    let error = error as NSError
    // Stopped by this class, or by the page going on to another.
    if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
    if error.domain == "WebKitErrorDomain" && error.code == 102 { return }
    loading = false
    problem = errorMessage(error as? URLError ?? error)
  }
}

extension BrowserVisit: WKNavigationDelegate, WKUIDelegate {
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
    -> WKNavigationActionPolicy
  {
    guard let url = action.request.url else { return .cancel }
    // What a page shows inside itself is its own affair.
    if action.targetFrame?.isMainFrame == false { return .allow }
    if isAnswer(url) {
      finish(url)
      return .cancel
    }
    return ["https", "http", "about"].contains(url.scheme?.lowercased() ?? "") ? .allow : .cancel
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    loading = true
    problem = nil
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { page = webView.url }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loading = false }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) { failed(error) }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    failed(error)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { retry() }

  /// A page that opens a window of its own gets this one.
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    webView.load(action.request)
    return nil
  }
}
