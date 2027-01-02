import Foundation

struct Member: Codable, Equatable, Sendable {
    let id: Int
    let name: String
}

/// Whose account the phone syncs to, and on which server. It outlives a
/// disconnect, because it also says whose the cursors are.
struct ConnectedAccount: Codable, Equatable, Sendable {
    let member: Member
    let server: URL
}

/// The member signed in on the page, and when the server last took a sync for
/// them.
struct SignedInMember: Equatable, Sendable {
    let member: Member
    let lastSyncedAt: Date?
}

protocol ConnectedAccountStore: Sendable {
    func load() -> ConnectedAccount?
    func save(_ account: ConnectedAccount)
}

// Apple: "The UserDefaults class is thread-safe." The SDK does not mark it
// Sendable, so the conformance is asserted here.
struct UserDefaultsConnectedAccountStore: ConnectedAccountStore, @unchecked Sendable {
    let defaults: UserDefaults
    var key = "sync.account"

    func load() -> ConnectedAccount? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(ConnectedAccount.self, from: $0) }
    }

    func save(_ account: ConnectedAccount) {
        defaults.set(try? JSONEncoder().encode(account), forKey: key)
    }
}

/// What the phone held when it asked the page who is signed in, and the answer.
///
/// A connection made before the app kept the account (wellness#202) has none.
/// Its last sync identifies it instead: the phone and the member's row both hold
/// the server's `syncedAt` for it, to the millisecond, and only the member's one
/// live token can move it. That holds only after a good outcome. Builds before
/// #202 cleared the outcome but kept the time when the token changed, so the time
/// alone can be an earlier member's.
struct AccountReading: Sendable {
    enum Owner: Equatable, Sendable {
        case signedInMember
        case someoneElse
        case unknown
    }

    let signedIn: SignedInMember
    let account: ConnectedAccount?
    let status: SyncStatus
    /// No sync ran while the page answered, so the two times can be compared.
    let wasQuiet: Bool

    /// Whose token the phone holds.
    var owner: Owner {
        if let account {
            return account.member.id == signedIn.member.id ? .signedInMember : .someoneElse
        }
        guard status.lastSyncedAt != nil, case .synced = status.lastOutcome else { return .unknown }
        if sharesLastSync { return .signedInMember }
        return wasQuiet ? .someoneElse : .unknown
    }

    /// Whether the cursors are this member's on this server. A server that
    /// remembers no sync as late as the phone's last one has a new or restored
    /// database, and is missing what the phone sent since.
    func keepsPlace(on server: URL) -> Bool {
        guard let account else { return sharesLastSync }
        guard account.member.id == signedIn.member.id, account.server == server else { return false }
        guard let last = status.lastSyncedAt else { return true }
        return signedIn.lastSyncedAt.map { $0 > last } ?? false || sharesLastSync
    }

    private var sharesLastSync: Bool {
        guard let last = status.lastSyncedAt, let theirs = signedIn.lastSyncedAt else { return false }
        return abs(theirs.timeIntervalSince(last)) < 0.0005
    }
}
