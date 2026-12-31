import Foundation
import Testing
@testable import WellnessSync

// Persistence of SyncStatus across launches, fallback on corrupt bytes, and
// backward-compatible decoding of #58-format SyncCounts JSON.
struct SyncStatusStoreTests {
    private func freshDefaults() throws -> UserDefaults {
        try #require(UserDefaults(suiteName: "SyncStatusStoreTests.\(UUID().uuidString)"))
    }

    @Test func emptyDefaultsLoadDefaultStatus() throws {
        let store = UserDefaultsSyncStatusStore(defaults: try freshDefaults())

        #expect(store.load() == SyncStatus())
    }

    @Test(arguments: [
        SyncOutcome.synced(SyncCounts(
            sent: 2, created: 1, updated: 1, unchanged: 0, deleted: 0, refused: 0,
            daysSent: 3, daysCreated: 2, daysUpdated: 1, daysUnchanged: 0, daysRefused: 0,
            firstSync: false
        )),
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

    @Test func legacyCountsJSONWithoutDailyTotalsKeysDecodesWithZeroDayCounts() throws {
        let defaults = try freshDefaults()
        let store = UserDefaultsSyncStatusStore(defaults: defaults)
        let legacyJSON = """
        {
          "lastOutcome": {
            "synced": {
              "_0": {
                "sent": 2, "created": 2, "updated": 0, "unchanged": 0,
                "deleted": 0, "refused": 0, "firstSync": true
              }
            }
          }
        }
        """
        defaults.set(Data(legacyJSON.utf8), forKey: store.key)

        let loaded = store.load()

        #expect(loaded.lastOutcome == .synced(SyncCounts(sent: 2, created: 2, firstSync: true)))
    }
}
