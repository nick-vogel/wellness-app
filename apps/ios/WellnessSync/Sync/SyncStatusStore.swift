import Foundation

/// The counts of one sync that finished, summed over its batches.
struct SyncCounts: Codable, Equatable, Sendable {
    var sent = 0
    var refused = 0
    var daysSent = 0
    var daysRefused = 0
    /// The sync started with no cursor for either weights or daily totals, so
    /// finding nothing may mean the app is not allowed to read.
    var firstSync: Bool

    mutating func add(_ summary: IngestSummary) {
        sent += summary.received
        refused += summary.rejected
        daysSent += summary.dailyTotalsReceived
        daysRefused += summary.dailyTotalsRejected
    }
}

enum SyncFailure: Error, Codable, Equatable, Sendable {
    case noToken
    case tokenUnreadable
    case healthLocked
    case healthUnreadable
    case ingest(IngestError)
}

enum SyncOutcome: Codable, Equatable, Sendable {
    case synced(SyncCounts)
    case failed(SyncFailure)
}

/// What the app shows between syncs, kept across launches.
struct SyncStatus: Codable, Equatable, Sendable {
    /// The server's `syncedAt` for the last batch it accepted.
    var lastSyncedAt: Date?
    var lastOutcome: SyncOutcome?
}

protocol SyncStatusStore: Sendable {
    func load() -> SyncStatus
    func save(_ status: SyncStatus)
}

// Apple: "The UserDefaults class is thread-safe." The SDK does not mark it
// Sendable, so the conformance is asserted here.
struct UserDefaultsSyncStatusStore: SyncStatusStore, @unchecked Sendable {
    let defaults: UserDefaults
    var key = "sync.status"

    func load() -> SyncStatus {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(SyncStatus.self, from: $0) } ?? SyncStatus()
    }

    func save(_ status: SyncStatus) {
        defaults.set(try? JSONEncoder().encode(status), forKey: key)
    }
}
