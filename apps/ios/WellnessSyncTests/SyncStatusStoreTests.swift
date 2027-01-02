import Foundation
import Testing
@testable import WellnessSync

// Persistence of SyncStatus across launches and app updates, and fallback on
// corrupt bytes.
struct SyncStatusStoreTests {
    private func freshDefaults() throws -> UserDefaults {
        try #require(UserDefaults(suiteName: "SyncStatusStoreTests.\(UUID().uuidString)"))
    }

    @Test func emptyDefaultsLoadDefaultStatus() throws {
        let store = UserDefaultsSyncStatusStore(defaults: try freshDefaults())

        #expect(store.load() == SyncStatus())
    }

    @Test(arguments: [
        SyncOutcome.synced(SyncCounts(sent: 2, refused: 1, daysSent: 3, daysRefused: 1, firstSync: false)),
        .failed(.noToken),
        .failed(.tokenUnreadable),
        .failed(.healthLocked),
        .failed(.healthUnreadable),
        .failed(.ingest(.tokenRefused)),
        .failed(.ingest(.unreachable)),
        .failed(.ingest(.server(status: 503))),
        .failed(.ingest(.badRequest(message: "timeZone is required"))),
        .failed(.ingest(.unexpectedResponse)),
        .failed(.ingest(.unencodable)),
    ])
    func statusRoundTripsLastSyncedAtAndEveryOutcome(outcome: SyncOutcome) throws {
        let store = UserDefaultsSyncStatusStore(defaults: try freshDefaults())
        let expected = SyncStatus(lastSyncedAt: Date(timeIntervalSince1970: 1_798_124_645), lastOutcome: outcome)

        store.save(expected)

        #expect(store.load() == expected)
    }

    @Test func corruptBytesFallBackToDefaultStatus() throws {
        let defaults = try freshDefaults()
        let store = UserDefaultsSyncStatusStore(defaults: defaults)
        defaults.set(Data("not-json".utf8), forKey: store.key)

        #expect(store.load() == SyncStatus())
    }

    // What builds 1.0 and 1.1 wrote, so an update keeps the member's last sync.
    @Test func aStatusSavedByAnEarlierBuildStillReads() throws {
        let defaults = try freshDefaults()
        let store = UserDefaultsSyncStatusStore(defaults: defaults)
        let saved = """
        {"lastOutcome":{"synced":{"_0":{"created":1,"daysCreated":6,"daysRefused":10,"daysSent":11,\
        "daysUnchanged":9,"daysUpdated":8,"deleted":4,"firstSync":true,"refused":5,"sent":7,"unchanged":3,\
        "updated":2}}},"lastSyncedAt":819817445}
        """
        defaults.set(Data(saved.utf8), forKey: store.key)

        let status = store.load()

        #expect(status.lastSyncedAt == Date(timeIntervalSince1970: 1_798_124_645))
        guard case .synced(let counts) = status.lastOutcome else {
            Issue.record("expected a sync, got \(String(describing: status.lastOutcome))")
            return
        }
        #expect(counts.sent == 7)
        #expect(counts.refused == 5)
        #expect(counts.daysSent == 11)
        #expect(counts.daysRefused == 10)
        #expect(counts.firstSync)
    }

    @Test func aFailureSavedByAnEarlierBuildStillReads() throws {
        let defaults = try freshDefaults()
        let store = UserDefaultsSyncStatusStore(defaults: defaults)
        defaults.set(Data(#"{"lastOutcome":{"failed":{"_0":{"ingest":{"_0":{"badRequest":{"message":"no"}}}}}}}"#.utf8), forKey: store.key)

        #expect(store.load().lastOutcome == .failed(.ingest(.badRequest(message: "no"))))
    }
}
