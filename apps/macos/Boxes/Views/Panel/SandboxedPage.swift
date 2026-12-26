import Network
import SwiftUI
import WebKit

/// A page or drawing an agent wrote. It has no way out: nothing it asks for is loaded, it cannot
/// leave for another address, and it knows nothing of the app, whose token never comes near it.
///
/// The page's own policy says so first, as on the web. Behind it stand rules that refuse every
/// address, a store that keeps nothing, and a proxy where nobody answers.
struct SandboxedPage: NSViewRepresentable {
  /// The whole document, with its policy.
  let html: String
  /// A drawing needs none.
  var scripts = false

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> WKWebView {
    let configuration = WKWebViewConfiguration()
    let store = WKWebsiteDataStore.nonPersistent()
    // Port 9 discards what it is sent, where anything listens at all.
    store.proxyConfigurations = [
      ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: 9))
    ]
    configuration.websiteDataStore = store
    configuration.defaultWebpagePreferences.allowsContentJavaScript = scripts
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    configuration.preferences.isElementFullscreenEnabled = false
    configuration.allowsAirPlayForMediaPlayback = false
    // Calls go around a proxy, and not every WebKit knows the policy against them.
    configuration.userContentController.addUserScript(
      WKUserScript(
        source: """
          for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"])
            Object.defineProperty(window, name, { value: undefined });
          """, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    let view = WKWebView(frame: .zero, configuration: configuration)
    view.navigationDelegate = context.coordinator
    view.allowsLinkPreview = false
    view.allowsBackForwardNavigationGestures = false
    view.appearance = NSAppearance(named: .aqua)
    context.coordinator.show(html, in: view)
    return view
  }

  func updateNSView(_ view: WKWebView, context: Context) {
    context.coordinator.show(html, in: view)
  }

  static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) {
    coordinator.shown = nil
    view.stopLoading()
    view.loadHTMLString("", baseURL: nil)
  }

  @MainActor
  final class Coordinator: NSObject, WKNavigationDelegate {
    fileprivate var shown: String?
    /// How many frames this document may still fill: itself and the one its page sits in.
    private var frames = 0

    func show(_ html: String, in view: WKWebView) {
      guard shown != html else { return }
      shown = html
      Task {
        // Without the rules, nothing is shown.
        guard let rules = await Self.rules(), shown == html else { return }
        view.configuration.userContentController.removeAllContentRuleLists()
        view.configuration.userContentController.add(rules)
        frames = 2
        view.loadHTMLString(html, baseURL: nil)
      }
    }

    private static var compiled: WKContentRuleList?

    /// Refuses every address that leads to a server or to a file.
    private static func rules() async -> WKContentRuleList? {
      if let compiled { return compiled }
      let rules = ["https?", "wss?", "ftp", "file"].map {
        #"{"trigger":{"url-filter":"^\#($0):"},"action":{"type":"block"}}"#
      }
      compiled = try? await WKContentRuleListStore.default().compileContentRuleList(
        forIdentifier: "nothing", encodedContentRuleList: "[\(rules.joined(separator: ","))]")
      return compiled
    }

    /// Only what was put here is shown. Everything it would go on to is refused.
    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
      preferences: WKWebpagePreferences
    ) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
      let address = action.request.url?.absoluteString ?? ""
      let own = address == "about:blank" || address == "about:srcdoc"
      guard own, action.navigationType == .other, action.targetFrame != nil, frames > 0 else {
        return (.cancel, preferences)
      }
      frames -= 1
      return (.allow, preferences)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async
      -> WKNavigationResponsePolicy
    {
      response.canShowMIMEType ? .allow : .cancel
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      guard let html = shown else { return }
      shown = nil
      show(html, in: webView)
    }
  }
}
