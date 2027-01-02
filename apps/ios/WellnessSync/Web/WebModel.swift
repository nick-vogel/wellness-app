import Observation
import UIKit
import WebKit

/// The Wellness site in a web view. The cookie that keeps the member signed in
/// lives in WebKit's own persistent store.
@MainActor
@Observable
final class WebModel: NSObject, SignedInPage {
    /// The page on screen, once it has loaded.
    private(set) var page: URL?
    private(set) var loadFailed = false
    @ObservationIgnored var onSiteMessage: ((WebBridge.SiteMessage) -> Void)?

    private let navigation: SiteNavigation
    private let serverURL: URL
    // Apart from the page's own scripts, which can't see or replace what runs
    // here.
    private let appWorld = WKContentWorld.world(name: "wellness-app")
    @ObservationIgnored private var requested: URL
    @ObservationIgnored private var urlObservation: NSKeyValueObservation?

    /// Made on first use, so a background wake never starts a web process.
    @ObservationIgnored private(set) lazy var webView: WKWebView = makeWebView()

    init(siteURL: URL, serverURL: URL) {
        navigation = SiteNavigation(siteURL: siteURL)
        self.serverURL = serverURL
        requested = siteURL
    }

    func loadIfNeeded() {
        if !webView.isLoading, page == nil || loadFailed { load() }
    }

    func load() {
        loadFailed = false
        // WebKit's default waits a minute before it says a server is unreachable.
        webView.load(URLRequest(url: requested, timeoutInterval: 20))
    }

    #if DEBUG
    /// The Simulator can't use a passkey for localhost, so the Simulator check
    /// launches the app with the session its spec made on the scratch database
    /// (apps/ios/README.md).
    func useSimulatorCheckSession() async {
        guard
            let value = UserDefaults.standard.string(forKey: "simulatorCheckSession"),
            let host = requested.host(),
            let cookie = HTTPCookie(properties: [
                .name: "payload-token", .value: value, .domain: host, .path: "/",
            ])
        else { return }
        await webView.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
    }
    #endif

    func tellSiteHealthSynced() {
        guard page != nil else { return }
        webView.evaluateJavaScript(WebBridge.healthSyncedScript, completionHandler: nil)
    }

    func signedInMember() async throws(TokenIssueError) -> SignedInMember {
        let url = serverURL.appending(path: WebBridge.signedInMemberPath)
            .appending(queryItems: WebBridge.signedInMemberQuery)
        return try WellnessSync.signedInMember(fromReply: await ask(WebBridge.signedInMemberScript, url))
    }

    func issueToken() async throws(TokenIssueError) -> IssuedToken {
        let url = serverURL.appending(path: "api/health-sync/token")
        return try issuedToken(fromReply: await ask(WebBridge.issueTokenScript, url))
    }

    private func ask(_ script: String, _ url: URL) async throws(TokenIssueError) -> Any? {
        guard let page, SiteNavigation.isSignedInPage(page) else { throw .signedOut }
        do {
            return try await webView.callAsyncJavaScript(
                script,
                arguments: ["url": url.absoluteString],
                contentWorld: appWorld
            )
        } catch {
            throw .unreachable
        }
    }

    private func makeWebView() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        // The barcode scanner plays the camera in the page, not full screen.
        configuration.allowsInlineMediaPlayback = true
        configuration.userContentController.add(MessageRelay(self), name: WebBridge.handlerName)
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        // The site keeps itself clear of the home indicator (safe-area-inset).
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // The site changes pages without loading them, which only `url` shows.
        // While a page loads, `url` is only where it is heading: "/" before the
        // redirect to "/login" would read as signed in.
        urlObservation = webView.observe(\.url) { [weak self] webView, _ in
            MainActor.assumeIsolated {
                if !webView.isLoading { self?.page = webView.url }
            }
        }
        return webView
    }

    private func show(_ url: URL?) -> Bool {
        switch navigation.decision(for: url) {
        case .showInApp:
            return true
        case .openOutside:
            if let url { UIApplication.shared.open(url) }
            return false
        case .refuse:
            return false
        }
    }

    private func failed(_ error: any Error) {
        let error = error as NSError
        // A newer page replaced this one, or `decidePolicyFor` stopped it.
        let replaced = error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled
        let stopped = error.domain == "WebKitErrorDomain" && error.code == 102
        if !replaced && !stopped { loadFailed = true }
    }

    fileprivate func received(_ message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard
            message.frameInfo.isMainFrame,
            navigation.isSite(scheme: origin.protocol, host: origin.host, port: origin.port),
            let known = (message.body as? String).flatMap(WebBridge.SiteMessage.init)
        else { return }
        onSiteMessage?(known)
    }
}

extension WebModel: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        guard let target = navigationAction.targetFrame else {
            // A link that asks for a new window. There is only this one.
            if show(navigationAction.request.url) { webView.load(navigationAction.request) }
            return .cancel
        }
        guard target.isMainFrame else { return .allow }
        guard show(navigationAction.request.url) else { return .cancel }
        if navigationAction.request.httpMethod == "GET", let url = navigationAction.request.url { requested = url }
        return .allow
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse
    ) async -> WKNavigationResponsePolicy {
        // The proxy's bare error page, while the site restarts or is down.
        if navigationResponse.isForMainFrame,
           let response = navigationResponse.response as? HTTPURLResponse, response.statusCode >= 500 {
            loadFailed = true
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loadFailed = false
        page = webView.url
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: any Error
    ) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        failed(error)
    }

    // iOS can end the page's process while the app is in the background, which
    // leaves a blank page.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let page { requested = page }
        load()
    }
}

extension WebModel: WKUIDelegate {
    func webView(
        _ webView: WKWebView,
        decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
        initiatedBy frame: WKFrameInfo,
        type: WKMediaCaptureType
    ) async -> WKPermissionDecision {
        // iOS still asks the member once for the app itself.
        let isSite = navigation.isSite(scheme: origin.protocol, host: origin.host, port: origin.port)
        return isSite && type == .camera ? .grant : .deny
    }
}

/// WKUserContentController keeps its handler alive, and the web view keeps the
/// controller, so a direct handler would keep the model alive for good.
private final class MessageRelay: NSObject, WKScriptMessageHandler {
    private weak var model: WebModel?

    init(_ model: WebModel) {
        self.model = model
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        model?.received(message)
    }
}
