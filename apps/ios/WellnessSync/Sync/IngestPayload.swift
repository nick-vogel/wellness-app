import Foundation

/// The body of `POST /api/health-sync/ingest` (docs/specs/health-sync-api.md).
struct IngestPayload: Encodable, Equatable, Sendable {
    struct Weight: Encodable, Equatable, Sendable {
        let recordedAt: String
        let weightKg: Double
    }

    struct DailyTotalItem: Encodable, Equatable, Sendable {
        let dayStart: String
        let activeEnergyKcal: Double?
        let steps: Int?
    }

    /// Required when `dailyTotals` is non-empty, omitted when empty.
    let timeZone: String?

    // Both arrays are always sent, even empty: the contract answers an explicit
    // `null` with a 400.
    let weights: [Weight]
    let dailyTotals: [DailyTotalItem]

    init(samples: [WeightSample], dailyTotals: [DailyTotal] = [], timeZone: TimeZone = .gmt) {
        self.timeZone = dailyTotals.isEmpty ? nil : timeZone.identifier
        weights = samples.map {
            Weight(recordedAt: Self.recordedAt($0.startDate), weightKg: $0.kilograms)
        }
        self.dailyTotals = dailyTotals.map {
            DailyTotalItem(
                dayStart: Self.dayStart($0.dayStart, in: timeZone),
                activeEnergyKcal: $0.activeEnergyKcal,
                steps: $0.steps
            )
        }
    }

    /// UTC with milliseconds and a `Z`. The cms normalizes timestamps to the
    /// millisecond and uses `recordedAt` as the weight upsert key, so the same
    /// instant always formats the same way.
    static func recordedAt(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true, timeZone: .gmt))
    }

    static func dayStart(_ date: Date, in timeZone: TimeZone) -> String {
        date.formatted(Date.ISO8601FormatStyle(timeZoneSeparator: .colon, includingFractionalSeconds: true, timeZone: timeZone))
    }

    func jsonData() throws -> Data {
        try JSONEncoder().encode(self)
    }
}
