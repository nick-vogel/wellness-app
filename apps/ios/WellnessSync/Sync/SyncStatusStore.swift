import Foundation

/// The counts of one sync that finished, summed over its batches.
struct SyncCounts: Codable, Equatable, Sendable {
    var sent = 0
    var created = 0
    var updated = 0
    var unchanged = 0
    var deleted = 0
    var refused = 0
    var daysSent = 0
    var daysCreated = 0
    var daysUpdated = 0
    var daysUnchanged = 0
    var daysRefused = 0
    /// The sync started with no cursor for either weights or daily totals, so
    /// finding nothing may mean the app is not allowed to read.
    var firstSync: Bool

    init(
        sent: Int = 0,
        created: Int = 0,
        updated: Int = 0,
        unchanged: Int = 0,
        deleted: Int = 0,
        refused: Int = 0,
        daysSent: Int = 0,
        daysCreated: Int = 0,
        daysUpdated: Int = 0,
        daysUnchanged: Int = 0,
        daysRefused: Int = 0,
        firstSync: Bool
    ) {
        self.sent = sent
        self.created = created
        self.updated = updated
        self.unchanged = unchanged
        self.deleted = deleted
        self.refused = refused
        self.daysSent = daysSent
        self.daysCreated = daysCreated
        self.daysUpdated = daysUpdated
        self.daysUnchanged = daysUnchanged
        self.daysRefused = daysRefused
        self.firstSync = firstSync
    }

    // Decodes #58 status records that had no daily-totals keys.
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sent = try container.decode(Int.self, forKey: .sent)
        created = try container.decode(Int.self, forKey: .created)
        updated = try container.decode(Int.self, forKey: .updated)
        unchanged = try container.decode(Int.self, forKey: .unchanged)
        deleted = try container.decode(Int.self, forKey: .deleted)
        refused = try container.decode(Int.self, forKey: .refused)
        daysSent = try container.decodeIfPresent(Int.self, forKey: .daysSent) ?? 0
        daysCreated = try container.decodeIfPresent(Int.self, forKey: .daysCreated) ?? 0
        daysUpdated = try container.decodeIfPresent(Int.self, forKey: .daysUpdated) ?? 0
        daysUnchanged = try container.decodeIfPresent(Int.self, forKey: .daysUnchanged) ?? 0
        daysRefused = try container.decodeIfPresent(Int.self, forKey: .daysRefused) ?? 0
        firstSync = try container.decode(Bool.self, forKey: .firstSync)
    }

    mutating func add(_ summary: IngestSummary) {
        sent += summary.received
        created += summary.created
        updated += summary.updated
        unchanged += summary.unchanged
        deleted += summary.deleted
        refused += summary.rejected
        daysSent += summary.dailyTotalsReceived
        daysCreated += summary.dailyTotalsCreated
        daysUpdated += summary.dailyTotalsUpdated
        daysUnchanged += summary.dailyTotalsUnchanged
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
