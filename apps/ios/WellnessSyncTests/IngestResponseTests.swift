import Foundation
import Testing
@testable import WellnessSync

// What a 200 must look like before the app trusts it and moves its cursors
// (docs/specs/health-sync-api.md, "Response"): one result per weight and per
// daily total sent, and both summaries present. Anything else is treated as
// not accepted, so the batch is sent again rather than lost.
struct IngestResponseTests {
    private static let contractExample = """
    {
      "syncedAt": "2026-12-24T15:04:05.123Z",
      "weights": {
        "received": 4, "created": 1, "updated": 0, "unchanged": 1, "deleted": 1, "rejected": 1,
        "results": [
          { "index": 0, "recordedAt": "2026-12-24T07:02:11.000Z", "status": "created" },
          { "index": 1, "recordedAt": "2026-12-23T07:01:40.000Z", "status": "unchanged" },
          { "index": 2, "recordedAt": "2026-12-20T07:00:02.000Z", "status": "deleted" },
          { "index": 3, "status": "rejected", "error": "weightKg must be at least 0.1 and at most 680.388555." }
        ]
      },
      "dailyTotals": { "received": 0, "created": 0, "updated": 0, "unchanged": 0, "rejected": 0, "results": [] }
    }
    """

    private static let dailyTotalsExample = """
    {
      "syncedAt": "2026-12-24T15:04:05.123Z",
      "weights": { "received": 0, "created": 0, "updated": 0, "unchanged": 0, "deleted": 0, "rejected": 0, "results": [] },
      "dailyTotals": {
        "received": 3, "created": 1, "updated": 1, "unchanged": 0, "rejected": 1,
        "results": [
          { "index": 0, "date": "2026-12-24", "status": "created" },
          { "index": 1, "date": "2026-12-23", "status": "updated" },
          { "index": 2, "date": "2026-12-25", "status": "rejected", "error": "dayStart can't be in the future." }
        ]
      }
    }
    """

    private func body(_ text: String) -> Data { Data(text.utf8) }

    @Test func theContractExampleDecodesToItsCounts() throws {
        let summary = try classify(status: 200, body: body(Self.contractExample), sentWeights: 4).get()

        #expect(abs(summary.syncedAt.timeIntervalSince1970 - 1_798_124_645.123) < 0.0005)
        let counts: [Int] = [
            summary.received, summary.created, summary.updated, summary.unchanged, summary.deleted, summary.rejected,
        ]
        #expect(counts == [4, 1, 0, 1, 1, 1])
    }

    @Test func dailyTotalsContractExampleDecodesToItsCounts() throws {
        let summary = try classify(
            status: 200, body: body(Self.dailyTotalsExample), sentWeights: 0, sentDailyTotals: 3
        ).get()

        let counts: [Int] = [
            summary.dailyTotalsReceived, summary.dailyTotalsCreated, summary.dailyTotalsUpdated,
            summary.dailyTotalsUnchanged, summary.dailyTotalsRejected,
        ]
        #expect(counts == [3, 1, 1, 0, 1])
    }

    @Test func aReceivedCountThatDiffersFromWhatWasSentIsUnexpected() {
        let miscounted = Self.contractExample.replacingOccurrences(of: #""received": 4"#, with: #""received": 5"#)

        let result = classify(status: 200, body: body(miscounted), sentWeights: 4)

        #expect(result == .failure(.unexpectedResponse))
    }

    @Test func aDailyTotalsReceivedCountThatDiffersFromWhatWasSentIsUnexpected() {
        let miscounted = Self.dailyTotalsExample.replacingOccurrences(of: #""received": 3"#, with: #""received": 4"#)

        let result = classify(status: 200, body: body(miscounted), sentWeights: 0, sentDailyTotals: 3)

        #expect(result == .failure(.unexpectedResponse))
    }

    @Test func aShortDailyTotalsResultsArrayIsUnexpected() {
        let short = Self.dailyTotalsExample.replacingOccurrences(
            of: #"{ "index": 2, "date": "2026-12-25", "status": "rejected", "error": "dayStart can't be in the future." }"#,
            with: ""
        ).replacingOccurrences(of: #""updated" },"#, with: #""updated" }"#)

        let result = classify(status: 200, body: body(short), sentWeights: 0, sentDailyTotals: 3)

        #expect(result == .failure(.unexpectedResponse))
    }

    @Test func anUnparseableSyncedAtIsUnexpected() {
        let badDate = Self.contractExample.replacingOccurrences(
            of: "2026-12-24T15:04:05.123Z", with: "not-a-timestamp"
        )

        let result = classify(status: 200, body: body(badDate), sentWeights: 4)

        #expect(result == .failure(.unexpectedResponse))
    }

    @Test func anHTMLPageWithStatus200IsUnexpected() {
        let result = classify(status: 200, body: body("<html><body>Welcome</body></html>"), sentWeights: 0)

        #expect(result == .failure(.unexpectedResponse))
    }

    @Test func aShortResultsArrayIsUnexpected() {
        let short = Self.contractExample.replacingOccurrences(
            of: #"{ "index": 3, "status": "rejected", "error": "weightKg must be at least 0.1 and at most 680.388555." }"#,
            with: ""
        ).replacingOccurrences(of: #""deleted" },"#, with: #""deleted" }"#)

        let result = classify(status: 200, body: body(short), sentWeights: 4)

        #expect(result == .failure(.unexpectedResponse))
    }

    @Test func a200WithoutTheDailyTotalsSummaryIsUnexpected() throws {
        var object = try #require(
            try JSONSerialization.jsonObject(with: body(Self.contractExample)) as? [String: Any]
        )
        object.removeValue(forKey: "dailyTotals")

        let result = classify(status: 200, body: try JSONSerialization.data(withJSONObject: object), sentWeights: 4)

        #expect(result == .failure(.unexpectedResponse))
    }
}
