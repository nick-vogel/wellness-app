import Foundation

/// The counts from a 200 of `POST /api/health-sync/ingest` that the app keeps.
struct IngestSummary: Equatable, Sendable {
    let syncedAt: Date
    let received: Int
    let rejected: Int
    let dailyTotalsReceived: Int
    let dailyTotalsRejected: Int
}

/// The 200 body, as docs/specs/health-sync-api.md "Response" defines it.
/// Only the fields the app checks or shows are decoded.
struct IngestResponseBody: Decodable {
    /// Only counted, one for each item sent.
    struct ItemResult: Decodable {}

    struct Weights: Decodable {
        let received: Int
        let rejected: Int
        let results: [ItemResult]
    }

    struct DailyTotals: Decodable {
        let received: Int
        let rejected: Int
        let results: [ItemResult]
    }

    /// The cms writes every time this way, a member's `lastSyncedAt` included.
    static func date(_ iso: String) -> Date? {
        try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(iso)
    }

    let syncedAt: String
    let weights: Weights
    /// Always present on a 200 since #57, so its absence marks a body that did
    /// not come from the ingest.
    let dailyTotals: DailyTotals
}

struct IngestErrorBody: Decodable {
    let error: String
}
