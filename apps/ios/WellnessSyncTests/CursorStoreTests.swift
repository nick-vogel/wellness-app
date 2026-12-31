import Foundation
import HealthKit
import Testing
@testable import WellnessSync

// The cursor is the archived HKQueryAnchor of the last batch the server
// accepted. It has to survive a relaunch, so it round-trips through the
// store as Data.
struct CursorStoreTests {
    private func freshDefaults() throws -> UserDefaults {
        let suite = "CursorStoreTests.\(UUID().uuidString)"
        return try #require(UserDefaults(suiteName: suite))
    }

    @Test func anArchivedAnchorComesBackEqualAfterASaveAndLoad() throws {
        let store = UserDefaultsCursorStore(defaults: try freshDefaults())
        let anchor = HKQueryAnchor(fromValue: 42)

        store.save(try AnchorArchive.archive(anchor))
        let loaded = try AnchorArchive.unarchive(try #require(store.load()))

        #expect(loaded == anchor)
    }

    @Test func aFreshStoreHasNoCursor() throws {
        #expect(UserDefaultsCursorStore(defaults: try freshDefaults()).load() == nil)
    }
}
