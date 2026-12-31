import Foundation

enum SyncToken {
    /// The token with surrounding whitespace removed, or nil when it is not
    /// `wsync_` and 43 base64url characters (docs/specs/health-sync-api.md).
    static func parse(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.wholeMatch(of: /wsync_[A-Za-z0-9_-]{43}/) == nil ? nil : trimmed
    }
}

protocol TokenStore: Sendable {
    func read() throws -> String?
    func save(_ token: String) throws
    func remove() throws
}
