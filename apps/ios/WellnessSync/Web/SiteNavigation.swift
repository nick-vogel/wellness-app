import Foundation

/// Which pages open inside the app. Only the Wellness site does, so its session
/// and the camera are never offered to another site.
struct SiteNavigation: Sendable {
    enum Decision: Equatable, Sendable {
        case showInApp
        case openOutside
        case refuse
    }

    let siteURL: URL

    func decision(for url: URL?) -> Decision {
        guard let url, let scheme = url.scheme?.lowercased() else { return .refuse }
        if isSite(url) { return .showInApp }
        return ["http", "https", "mailto", "tel"].contains(scheme) ? .openOutside : .refuse
    }

    func isSite(_ url: URL) -> Bool {
        isSite(scheme: url.scheme ?? "", host: url.host() ?? "", port: url.port ?? 0)
    }

    /// WKSecurityOrigin gives port 0 for a scheme's default port.
    func isSite(scheme: String, host: String, port: Int) -> Bool {
        scheme.lowercased() == siteURL.scheme?.lowercased()
            && host.lowercased() == siteURL.host()?.lowercased()
            && Self.explicitPort(port, scheme) == Self.explicitPort(siteURL.port ?? 0, scheme)
    }

    /// The pages a signed-out member can see (PUBLIC_PATHS in the site's
    /// `__root.tsx`). Any other page means someone is signed in.
    static func isSignedInPage(_ url: URL) -> Bool {
        !["/login", "/enroll", "/privacy"].contains { url.path() == $0 || url.path().hasPrefix($0 + "/") }
    }

    private static func explicitPort(_ port: Int, _ scheme: String) -> Int {
        guard port == 0 else { return port }
        return scheme.lowercased() == "https" ? 443 : 80
    }
}
