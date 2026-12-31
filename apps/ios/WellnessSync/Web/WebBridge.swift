import Foundation

/// The app's side of what it and the site say to each other. The site's side is
/// apps/site/src/lib/iosApp.ts, so the names here and there change together.
enum WebBridge {
    enum SiteMessage: String, Equatable, Sendable {
        case openHealth = "open-health"
        case healthDisconnected = "health-disconnected"
    }

    /// `window.webkit.messageHandlers.wellness` on the page.
    static let handlerName = "wellness"

    static let healthSyncedScript = "window.dispatchEvent(new Event('wellness:health-synced'))"

    /// Runs in the signed-in page, so the session cookie and Origin are the
    /// page's own and the cms needs no other way to hand out a token.
    static let issueTokenScript = """
        const res = await fetch(url, { method: 'POST', credentials: 'include' });
        if (!res.ok) return { status: res.status };
        return { status: res.status, token: (await res.json()).token };
        """
}

enum TokenIssueError: Error, Equatable, Sendable {
    case signedOut
    case unreachable
    case unexpected
}

@MainActor
protocol SyncTokenIssuing {
    /// A new sync token for the signed-in member. Any older one stops working.
    func issueToken() async throws(TokenIssueError) -> String
}

/// Reads what `WebBridge.issueTokenScript` returned.
func syncToken(fromIssueReply reply: Any?) throws(TokenIssueError) -> String {
    guard let reply = reply as? [String: Any], let status = reply["status"] as? Int else { throw .unexpected }
    if status == 401 { throw .signedOut }
    guard let token = (reply["token"] as? String).flatMap(SyncToken.parse) else { throw .unexpected }
    return token
}
