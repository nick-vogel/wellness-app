import Foundation

/// Where the sync cursor lives between syncs. The engine treats the cursor as
/// opaque bytes, so its tests need no HealthKit store.
protocol CursorStore: Sendable {
    func load() -> Data?
    func save(_ cursor: Data)
    func clear()
}

// Apple: "The UserDefaults class is thread-safe." The SDK does not mark it
// Sendable, so the conformance is asserted here.
struct UserDefaultsCursorStore: CursorStore, @unchecked Sendable {
    let defaults: UserDefaults
    var key = "sync.weight.cursor"

    func load() -> Data? {
        defaults.data(forKey: key)
    }

    func save(_ cursor: Data) {
        defaults.set(cursor, forKey: key)
    }

    func clear() {
        defaults.removeObject(forKey: key)
    }
}
