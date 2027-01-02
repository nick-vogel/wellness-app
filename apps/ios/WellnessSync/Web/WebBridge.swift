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
        const { token, member } = await res.json();
        return { status: res.status, token, member: member ?? null };
        """

    /// The `/api/users/me` the page's own session answers, asked for only what
    /// the app uses.
    static let signedInMemberPath = "api/users/me"
    static let signedInMemberQuery = [
        URLQueryItem(name: "depth", value: "0"),
        URLQueryItem(name: "select[name]", value: "true"),
        URLQueryItem(name: "select[syncToken][lastSyncedAt]", value: "true"),
    ]

    static let signedInMemberScript = """
        const res = await fetch(url, { credentials: 'include' });
        if (!res.ok) return { status: res.status };
        const { user } = await res.json();
        if (!user) return { status: 401 };
        return {
          status: res.status,
          member: { id: user.id, name: user.name },
          lastSyncedAt: user.syncToken?.lastSyncedAt ?? null,
        };
        """
}

enum TokenIssueError: Error, Equatable, Sendable {
    case signedOut
    case unreachable
    case unexpected
}

struct IssuedToken: Equatable, Sendable {
    let token: String
    /// Nil from a server older than wellness#202.
    let member: Member?
}

/// What the app asks the cms from inside the signed-in page.
@MainActor
protocol SignedInPage {
    func signedInMember() async throws(TokenIssueError) -> SignedInMember
    /// A new sync token for the signed-in member. Any older one stops working.
    func issueToken() async throws(TokenIssueError) -> IssuedToken
}

/// Reads what `WebBridge.signedInMemberScript` returned.
func signedInMember(fromReply reply: Any?) throws(TokenIssueError) -> SignedInMember {
    let reply = try successfulReply(reply)
    guard let member = Member(reply: reply["member"]) else { throw .unexpected }
    let lastSyncedAt = (reply["lastSyncedAt"] as? String).flatMap(IngestResponseBody.date)
    return SignedInMember(member: member, lastSyncedAt: lastSyncedAt)
}

/// Reads what `WebBridge.issueTokenScript` returned.
func issuedToken(fromReply reply: Any?) throws(TokenIssueError) -> IssuedToken {
    let reply = try successfulReply(reply)
    guard let token = (reply["token"] as? String).flatMap(SyncToken.parse) else { throw .unexpected }
    return IssuedToken(token: token, member: Member(reply: reply["member"]))
}

private func successfulReply(_ reply: Any?) throws(TokenIssueError) -> [String: Any] {
    guard let reply = reply as? [String: Any], let status = reply["status"] as? Int else { throw .unexpected }
    if status == 401 { throw .signedOut }
    return reply
}

private extension Member {
    init?(reply: Any?) {
        guard
            let reply = reply as? [String: Any],
            let id = reply["id"] as? Int, let name = reply["name"] as? String
        else { return nil }
        self.init(id: id, name: name)
    }
}
