import Foundation
import Testing
@testable import WellnessSync

// Which pages the app shows, and what it accepts from them (wellness#115). The
// web view itself has no unit test: the Simulator check signs in, connects and
// syncs through it, and passkeys need a real phone.
struct WebTests {
    private let production = SiteNavigation(siteURL: URL(string: "https://health.example.org")!)
    private let debug = SiteNavigation(siteURL: URL(string: "http://localhost:3000")!)

    @Test(arguments: [
        ("https://health.example.org/weight", SiteNavigation.Decision.showInApp),
        ("https://HEALTH.example.org:443/", .showInApp),
        ("https://health.example.org.example.com/", .openOutside),
        ("https://example.org/", .openOutside),
        ("http://health.example.org/", .openOutside),
        ("https://health.example.org:8443/", .openOutside),
        ("https://health.example.org@example.com/", .openOutside),
        ("mailto:someone@example.com", .openOutside),
        ("javascript:alert(1)", .refuse),
        ("file:///etc/hosts", .refuse),
    ])
    func onlyTheWellnessSiteOpensInTheApp(url: String, decision: SiteNavigation.Decision) {
        #expect(production.decision(for: URL(string: url)) == decision)
    }

    @Test func aDebugSiteIsMatchedByItsPort() {
        #expect(debug.decision(for: URL(string: "http://localhost:3000/login")) == .showInApp)
        #expect(debug.decision(for: URL(string: "http://localhost:3001/admin")) == .openOutside)
    }

    @Test func aSecurityOriginWithADefaultPortMatchesTheSite() {
        #expect(production.isSite(scheme: "https", host: "health.example.org", port: 0))
        #expect(!production.isSite(scheme: "https", host: "example.com", port: 0))
    }

    @Test(arguments: [
        ("/", true), ("/account", true), ("/login", false), ("/enroll", false), ("/enroll/abc", false),
        ("/privacy", false), ("/loginhelp", true),
    ])
    func everyPageButThePublicOnesNeedsAMember(path: String, signedIn: Bool) {
        #expect(SiteNavigation.isSignedInPage(URL(string: "https://health.example.org\(path)")!) == signedIn)
    }

    @Test func aTokenReplyFromAServerThatNamesNoMemberStillGivesTheToken() throws {
        let reply: [String: Any] = ["status": 201, "token": InMemoryTokenStore.wellFormed]

        #expect(try issuedToken(fromReply: reply) == IssuedToken(token: InMemoryTokenStore.wellFormed, member: nil))
    }

    @Test func aTokenReplyFromASignedOutPageSaysSo() {
        #expect(throws: TokenIssueError.signedOut) { try issuedToken(fromReply: ["status": 401]) }
    }

    @Test func aReplyWithNoWellFormedTokenIsRefused() {
        #expect(throws: TokenIssueError.unexpected) { try issuedToken(fromReply: ["status": 500]) }
        #expect(throws: TokenIssueError.unexpected) { try issuedToken(fromReply: ["status": 201, "token": "abc"]) }
        #expect(throws: TokenIssueError.unexpected) { try issuedToken(fromReply: nil) }
    }
}
