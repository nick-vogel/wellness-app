import SwiftUI
import WebKit

/// The Wellness site, full screen, with the Apple Health screen over it.
struct RootView: View {
    let web: WebModel
    @Bindable var health: HealthModel

    /// The site's canvas (`body` in its styles.css), so the status bar strip
    /// above the page matches it.
    private static let siteBackground = Color(red: 0.973, green: 0.980, blue: 1)

    var body: some View {
        ZStack {
            Self.siteBackground.ignoresSafeArea()
            WebView(webView: web.webView)
                .ignoresSafeArea(.all, edges: .bottom)
            if web.loadFailed {
                ContentUnavailableView {
                    Label("Couldn't reach Wellness", systemImage: "wifi.exclamationmark")
                } description: {
                    Text("Check your connection and try again.")
                } actions: {
                    Button("Try again") { web.load() }
                        .buttonStyle(.borderedProminent)
                }
                .background(Self.siteBackground)
            } else if web.page == nil {
                ProgressView()
            }
        }
        .sheet(isPresented: $health.isPresented, onDismiss: health.dismissed) {
            HealthView(model: health)
        }
        .onChange(of: web.page) { _, page in
            health.offerIfNeeded(on: page)
            Task { await health.learnAccount() }
        }
        // The site has no dark look, so the status bar must stay dark on light.
        .preferredColorScheme(.light)
    }
}

private struct WebView: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ webView: WKWebView, context: Context) {}
}
