import Testing
@testable import WellnessSync

// The token shape from docs/specs/health-sync-api.md, "The sync token":
// `wsync_` and 43 base64url characters. A paste that fails it is caught on the
// phone, before a sync can be refused for it.
struct SyncTokenTests {
    private static let body = String(repeating: "aZ09_-", count: 7) + "x"

    @Test func aWellFormedTokenIsAccepted() {
        #expect(SyncToken.parse("wsync_\(Self.body)") == "wsync_\(Self.body)")
    }

    @Test func aPastedTrailingNewlineIsTrimmed() {
        #expect(SyncToken.parse(" wsync_\(Self.body)\n") == "wsync_\(Self.body)")
    }

    @Test func theWrongPrefixIsRefused() {
        #expect(SyncToken.parse("wsynk_\(Self.body)") == nil)
    }

    @Test(arguments: [42, 44])
    func aBodyOfTheWrongLengthIsRefused(length: Int) {
        #expect(SyncToken.parse("wsync_" + String(repeating: "A", count: length)) == nil)
    }

    @Test(arguments: ["+", "/"])
    func aNonBase64URLCharacterIsRefused(character: String) {
        #expect(SyncToken.parse("wsync_" + String(repeating: "A", count: 42) + character) == nil)
    }
}
