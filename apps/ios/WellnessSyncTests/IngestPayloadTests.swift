import Foundation
import Testing
@testable import WellnessSync

// The contract's weights and dailyTotals rules (docs/specs/health-sync-api.md):
// weights are UTC with milliseconds and a Z, dailyTotals carry the batch zone's
// offset with a colon, arrays are never null, timeZone is sent only with
// dailyTotals, and absent metrics are omitted rather than encoded as null.
struct IngestPayloadTests {
    private func json(_ payload: IngestPayload) throws -> [String: Any] {
        let data = try payload.jsonData()
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func recordedAtIsUTCWithMillisecondsWhateverTheDeviceZone() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let local = try #require(calendar.date(from: DateComponents(
            year: 2026, month: 12, day: 24, hour: 16, minute: 2, second: 11
        )))
        let sample = WeightSample(startDate: local.addingTimeInterval(0.1231), kilograms: 81.2)

        let weights = try #require(try json(IngestPayload(samples: [sample]))["weights"] as? [[String: Any]])

        #expect(weights.first?["recordedAt"] as? String == "2026-12-24T07:02:11.123Z")
    }

    @Test func weightKgIsTheKilogramValue() throws {
        let sample = WeightSample(startDate: Date(timeIntervalSince1970: 0), kilograms: 81.6466)

        let weights = try #require(try json(IngestPayload(samples: [sample]))["weights"] as? [[String: Any]])

        #expect(weights.first?["weightKg"] as? Double == 81.6466)
    }

    @Test func anEmptyBatchSendsAnEmptyArrayNotNull() throws {
        let body = try json(IngestPayload(samples: []))

        #expect((body["weights"] as? [Any])?.isEmpty == true)
        #expect((body["dailyTotals"] as? [Any])?.isEmpty == true)
        #expect(!body.keys.contains("timeZone"))
    }

    @Test func dailyTotalsCarryTimeZoneAndOmitAbsentMetricsInsteadOfNull() throws {
        let ny = try #require(TimeZone(identifier: "America/New_York"))
        let cal = DailyTotalsWindow.calendar(for: ny)
        let day1 = try #require(cal.date(from: DateComponents(year: 2026, month: 12, day: 23)))
        let day2 = try #require(cal.date(from: DateComponents(year: 2026, month: 12, day: 24)))
        let payload = IngestPayload(
            samples: [],
            dailyTotals: [
                DailyTotal(dayStart: day1, activeEnergyKcal: 420.5, steps: 8412),
                DailyTotal(dayStart: day2, activeEnergyKcal: nil, steps: 1200),
            ],
            timeZone: ny.identifier
        )

        let body = try json(payload)
        let items = try #require(body["dailyTotals"] as? [[String: Any]])

        #expect(body["timeZone"] as? String == "America/New_York")
        #expect(items.count == 2)
        #expect(items[0]["dayStart"] as? String == "2026-12-23T00:00:00.000-05:00")
        #expect(items[0]["activeEnergyKcal"] as? Double == 420.5)
        #expect(items[0]["steps"] as? Int == 8412)
        #expect(items[1]["dayStart"] as? String == "2026-12-24T00:00:00.000-05:00")
        #expect(!items[1].keys.contains("activeEnergyKcal"))
        #expect(items[1]["steps"] as? Int == 1200)
    }

    @Test func dailyTotalsFallBackToUTCWhenTimeZoneIsNilOrUnknown() throws {
        let ny = try #require(TimeZone(identifier: "America/New_York"))
        let cal = DailyTotalsWindow.calendar(for: ny)
        let day = try #require(cal.date(from: DateComponents(year: 2026, month: 12, day: 23)))
        let item = DailyTotal(dayStart: day, activeEnergyKcal: 420.5, steps: 8412)

        let missingZone = try #require(
            try json(IngestPayload(samples: [], dailyTotals: [item], timeZone: nil))["dailyTotals"] as? [[String: Any]]
        )
        let unknownZone = try #require(
            try json(IngestPayload(samples: [], dailyTotals: [item], timeZone: "Invalid/Zone"))["dailyTotals"] as? [[String: Any]]
        )

        #expect(missingZone.first?["dayStart"] as? String == "2026-12-23T05:00:00.000Z")
        #expect(unknownZone.first?["dayStart"] as? String == "2026-12-23T05:00:00.000Z")
    }

    @Test func timeZoneIsOmittedEvenIfSuppliedWhenDailyTotalsIsEmpty() throws {
        let body = try json(IngestPayload(samples: [], dailyTotals: [], timeZone: "America/New_York"))

        #expect(!body.keys.contains("timeZone"))
    }
}
