import Foundation

/// The counts from a 200 of `POST /api/health-sync/ingest` that the app keeps.
struct IngestSummary: Equatable, Sendable {
    let syncedAt: Date
    let received: Int
    let created: Int
    let updated: Int
    let unchanged: Int
    let deleted: Int
    let rejected: Int
    let dailyTotalsReceived: Int
    let dailyTotalsCreated: Int
    let dailyTotalsUpdated: Int
    let dailyTotalsUnchanged: Int
    let dailyTotalsRejected: Int

    init(
        syncedAt: Date,
        received: Int,
        created: Int,
        updated: Int,
        unchanged: Int,
        deleted: Int,
        rejected: Int,
        dailyTotalsReceived: Int = 0,
        dailyTotalsCreated: Int = 0,
        dailyTotalsUpdated: Int = 0,
        dailyTotalsUnchanged: Int = 0,
        dailyTotalsRejected: Int = 0
    ) {
        self.syncedAt = syncedAt
        self.received = received
        self.created = created
        self.updated = updated
        self.unchanged = unchanged
        self.deleted = deleted
        self.rejected = rejected
        self.dailyTotalsReceived = dailyTotalsReceived
        self.dailyTotalsCreated = dailyTotalsCreated
        self.dailyTotalsUpdated = dailyTotalsUpdated
        self.dailyTotalsUnchanged = dailyTotalsUnchanged
        self.dailyTotalsRejected = dailyTotalsRejected
    }
}

/// The 200 body, as docs/specs/health-sync-api.md "Response" defines it.
/// Only the fields the app checks or shows are decoded.
struct IngestResponseBody: Decodable {
    struct ItemResult: Decodable {
        let index: Int
        let status: String
    }

    struct Weights: Decodable {
        let received: Int
        let created: Int
        let updated: Int
        let unchanged: Int
        let deleted: Int
        let rejected: Int
        let results: [ItemResult]
    }

    struct DailyTotals: Decodable {
        let received: Int
        let created: Int
        let updated: Int
        let unchanged: Int
        let rejected: Int
        let results: [ItemResult]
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
