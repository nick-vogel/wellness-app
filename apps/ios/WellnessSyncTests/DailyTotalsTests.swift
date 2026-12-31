import Foundation
import HealthKit
import Testing
@testable import WellnessSync

// Daily-totals query window, calendar-day alignment across DST and time zone
// travel, metric merging, floor clamping, cursor persistence and HealthKit
// error classification (wellness#59 AC3, AC4).
//
// Limits: HKStatisticsCollectionQueryDescriptor itself needs a Health store
// and is exercised by the Simulator check in apps/ios/README.md.
struct DailyTotalsTests {
    private func zone(_ id: String) throws -> TimeZone {
        try #require(TimeZone(identifier: id))
    }

    private func date(
        _ year: Int, _ month: Int, _ day: Int,
        hour: Int = 0, minute: Int = 0,
        in zoneId: String
    ) throws -> Date {
        let cal = DailyTotalsWindow.calendar(for: try zone(zoneId))
        return try #require(cal.date(from: DateComponents(
            year: year, month: month, day: day, hour: hour, minute: minute
        )))
    }

    private func freshDefaults() throws -> UserDefaults {
        try #require(UserDefaults(suiteName: "DailyTotalsTests.\(UUID().uuidString)"))
    }

    @Test func firstSyncStartsAtThe2014FloorNeverDistantPast() throws {
        let ny = try zone("America/New_York")
        let now = try date(2026, 12, 24, hour: 15, in: "America/New_York")

        let start = DailyTotalsWindow.startDate(now: now, timeZone: ny, lastSyncedDay: nil)

        #expect(start == (try date(2014, 1, 1, in: "America/New_York")))
        #expect(start > Date.distantPast)
    }

    @Test func queryStartNeverGoesBeforeThe2014FloorEvenWithAnAncientCheckpoint() throws {
        let ny = try zone("America/New_York")
        let now = try date(2026, 12, 24, hour: 15, in: "America/New_York")
        let ancient = CalendarDay(year: 500, month: 6, day: 1)

        let start = DailyTotalsWindow.startDate(now: now, timeZone: ny, lastSyncedDay: ancient)

        #expect(start == (try date(2014, 1, 1, in: "America/New_York")))
    }

    @Test func normalWakeRecomputesSevenPriorDaysPlusToday() throws {
        let ny = try zone("America/New_York")
        let now = try date(2026, 12, 24, hour: 18, in: "America/New_York")

        let start = DailyTotalsWindow.startDate(
            now: now, timeZone: ny, lastSyncedDay: CalendarDay(year: 2026, month: 12, day: 24)
        )

        #expect(start == (try date(2026, 12, 17, in: "America/New_York")))
    }

    @Test func longOfflineSpellStartsAtTheLastSyncedDay() throws {
        let ny = try zone("America/New_York")
        let now = try date(2026, 12, 24, hour: 12, in: "America/New_York")

        let start = DailyTotalsWindow.startDate(
            now: now, timeZone: ny, lastSyncedDay: CalendarDay(year: 2026, month: 11, day: 24)
        )

        #expect(start == (try date(2026, 11, 24, in: "America/New_York")))
    }

    @Test func westwardTravelWithACheckpointAheadOfLocalTodayUsesTheSevenDayLookback() throws {
        let la = try zone("America/Los_Angeles")
        let now = try date(2026, 12, 24, hour: 18, in: "America/Los_Angeles")

        let start = DailyTotalsWindow.startDate(
            now: now, timeZone: la, lastSyncedDay: CalendarDay(year: 2026, month: 12, day: 25)
        )

        #expect(start == (try date(2026, 12, 17, in: "America/Los_Angeles")))
    }

    @Test func springForward23HourDayKeepsLocalMidnightInTheBatchZone() throws {
        let ny = try zone("America/New_York")
        let cal = DailyTotalsWindow.calendar(for: ny)
        let now = try date(2026, 3, 10, hour: 12, in: "America/New_York")

        let windowStart = DailyTotalsWindow.startDate(
            now: now, timeZone: ny, lastSyncedDay: CalendarDay(year: 2026, month: 3, day: 10)
        )
        #expect(IngestPayload.recordedAt(windowStart) == "2026-03-03T05:00:00.000Z")

        let march8 = try date(2026, 3, 8, hour: 0, in: "America/New_York")
        let march9 = try date(2026, 3, 9, hour: 0, in: "America/New_York")
        let merged = DailyTotalsAggregator.merge(
            activeEnergy: [
                DailyMetricBucket(startDate: march8, value: 310.25),
                DailyMetricBucket(startDate: march9, value: 420.5),
            ],
            steps: [
                DailyMetricBucket(startDate: try date(2026, 3, 8, hour: 14, in: "America/New_York"), value: 5000),
                DailyMetricBucket(startDate: march9, value: 8412.6),
            ],
            calendar: cal,
            activeEnergyFrom: windowStart,
            stepsFrom: windowStart,
            now: now
        )

        #expect(merged.count == 2)
        #expect(IngestPayload.recordedAt(merged[0].dayStart) == "2026-03-08T05:00:00.000Z")
        #expect(IngestPayload.recordedAt(merged[1].dayStart) == "2026-03-09T04:00:00.000Z")
        #expect(merged[1].dayStart.timeIntervalSince(merged[0].dayStart) == 23 * 3600)
        #expect(merged[0].steps == 5000)
        #expect(merged[1].steps == 8413)
    }

    @Test func fallBack25HourDayKeepsLocalMidnightInTheBatchZone() throws {
        let ny = try zone("America/New_York")
        let cal = DailyTotalsWindow.calendar(for: ny)
        let now = try date(2026, 11, 3, hour: 12, in: "America/New_York")

        let windowStart = DailyTotalsWindow.startDate(
            now: now, timeZone: ny, lastSyncedDay: CalendarDay(year: 2026, month: 11, day: 3)
        )
        #expect(IngestPayload.recordedAt(windowStart) == "2026-10-27T04:00:00.000Z")

        let nov1 = try date(2026, 11, 1, hour: 0, in: "America/New_York")
        let nov2 = try date(2026, 11, 2, hour: 0, in: "America/New_York")
        let merged = DailyTotalsAggregator.merge(
            activeEnergy: [
                DailyMetricBucket(startDate: nov1, value: 500),
                DailyMetricBucket(startDate: nov2, value: 600),
            ],
            steps: [],
            calendar: cal,
            activeEnergyFrom: windowStart,
            stepsFrom: windowStart,
            now: now
        )

        #expect(merged.count == 2)
        #expect(IngestPayload.recordedAt(merged[0].dayStart) == "2026-11-01T04:00:00.000Z")
        #expect(IngestPayload.recordedAt(merged[1].dayStart) == "2026-11-02T05:00:00.000Z")
        #expect(merged[1].dayStart.timeIntervalSince(merged[0].dayStart) == 25 * 3600)
    }

    @Test func anchorAndDayBucketsAlignToTheSnapshotTimeZoneDuringTravel() throws {
        let ny = try zone("America/New_York")
        let la = try zone("America/Los_Angeles")
        let tokyo = try zone("Asia/Tokyo")

        let morningNY = try date(2026, 12, 24, hour: 8, in: "America/New_York")
        let afternoonLA = try date(2026, 12, 24, hour: 16, in: "America/Los_Angeles")
        let earlyTokyo = try date(2026, 12, 25, hour: 2, in: "Asia/Tokyo")

        #expect(IngestPayload.recordedAt(DailyTotalsWindow.anchorDate(for: morningNY, timeZone: ny)) == "2026-12-24T05:00:00.000Z")
        #expect(IngestPayload.recordedAt(DailyTotalsWindow.anchorDate(for: afternoonLA, timeZone: la)) == "2026-12-24T08:00:00.000Z")
        #expect(IngestPayload.recordedAt(DailyTotalsWindow.anchorDate(for: earlyTokyo, timeZone: tokyo)) == "2026-12-24T15:00:00.000Z")

        let tokyoMerged = DailyTotalsAggregator.merge(
            activeEnergy: [DailyMetricBucket(startDate: earlyTokyo, value: 120)],
            steps: [],
            calendar: DailyTotalsWindow.calendar(for: tokyo),
            activeEnergyFrom: DailyTotalsWindow.anchorDate(for: earlyTokyo, timeZone: tokyo),
            stepsFrom: DailyTotalsWindow.anchorDate(for: earlyTokyo, timeZone: tokyo),
            now: earlyTokyo
        )
        #expect(tokyoMerged.map { IngestPayload.recordedAt($0.dayStart) } == ["2026-12-24T15:00:00.000Z"])
    }

    @Test func mergeIncludesTodaysPartialTotalAndDropsFutureAndPre1000Buckets() throws {
        let ny = try zone("America/New_York")
        let cal = DailyTotalsWindow.calendar(for: ny)
        let now = try date(2026, 12, 24, hour: 10, minute: 30, in: "America/New_York")
        let today = try date(2026, 12, 24, hour: 0, in: "America/New_York")
        let tomorrow = try date(2026, 12, 25, hour: 0, in: "America/New_York")
        let pre1000 = try date(999, 12, 31, hour: 0, in: "America/New_York")

        let merged = DailyTotalsAggregator.merge(
            activeEnergy: [
                DailyMetricBucket(startDate: pre1000, value: 100),
                DailyMetricBucket(startDate: today, value: 215.5),
                DailyMetricBucket(startDate: tomorrow, value: 50),
            ],
            steps: [DailyMetricBucket(startDate: today, value: 3200.4)],
            calendar: cal,
            activeEnergyFrom: pre1000,
            stepsFrom: pre1000,
            now: now
        )

        #expect(merged == [DailyTotal(dayStart: today, activeEnergyKcal: 215.5, steps: 3200)])
    }

    @Test func mergeDropsBucketsBeforeTheWindowFirstDayAndKeepsTheFirstDayFullTotal() throws {
        let ny = try zone("America/New_York")
        let cal = DailyTotalsWindow.calendar(for: ny)
        let dayMinus8 = try date(2026, 12, 16, hour: 0, in: "America/New_York")
        let windowFirstDay = try date(2026, 12, 17, hour: 0, in: "America/New_York")
        let today = try date(2026, 12, 24, hour: 0, in: "America/New_York")
        let now = try date(2026, 12, 24, hour: 15, in: "America/New_York")

        let merged = DailyTotalsAggregator.merge(
            activeEnergy: [
                DailyMetricBucket(startDate: dayMinus8, value: 12.5),
                DailyMetricBucket(startDate: windowFirstDay, value: 420.5),
                DailyMetricBucket(startDate: today, value: 180.0),
            ],
            steps: [
                DailyMetricBucket(startDate: dayMinus8, value: 40),
                DailyMetricBucket(startDate: windowFirstDay, value: 8412),
            ],
            calendar: cal,
            activeEnergyFrom: windowFirstDay,
            stepsFrom: windowFirstDay,
            now: now
        )

        #expect(merged == [
            DailyTotal(dayStart: windowFirstDay, activeEnergyKcal: 420.5, steps: 8412),
            DailyTotal(dayStart: today, activeEnergyKcal: 180.0, steps: nil),
        ])
    }

    @Test func mergeDropsPreWindowSpilloverPerMetricWhenWindowsDiffer() throws {
        let ny = try zone("America/New_York")
        let cal = DailyTotalsWindow.calendar(for: ny)
        let dayMinus8 = try date(2026, 12, 16, hour: 0, in: "America/New_York")
        let dayMinus7 = try date(2026, 12, 17, hour: 0, in: "America/New_York")
        let now = try date(2026, 12, 24, hour: 15, in: "America/New_York")

        let merged = DailyTotalsAggregator.merge(
            activeEnergy: [
                DailyMetricBucket(startDate: dayMinus8, value: 390.0),
                DailyMetricBucket(startDate: dayMinus7, value: 420.5),
            ],
            steps: [
                DailyMetricBucket(startDate: dayMinus8, value: 40),
                DailyMetricBucket(startDate: dayMinus7, value: 8412),
            ],
            calendar: cal,
            activeEnergyFrom: try date(2014, 1, 1, in: "America/New_York"),
            stepsFrom: dayMinus7,
            now: now
        )

        #expect(merged == [
            DailyTotal(dayStart: dayMinus8, activeEnergyKcal: 390.0, steps: nil),
            DailyTotal(dayStart: dayMinus7, activeEnergyKcal: 420.5, steps: 8412),
        ])
    }

    @Test func samplePredicateIncludesMidnightSpanningSamplesSoTheFirstDayKeepsItsFullTotal() throws {
        let ny = try zone("America/New_York")
        let cal = DailyTotalsWindow.calendar(for: ny)
        let windowFirstDay = try date(2026, 12, 17, hour: 0, in: "America/New_York")
        let now = try date(2026, 12, 24, hour: 15, in: "America/New_York")
        let predicate = HealthKitDailyTotalsSource.samplePredicate(from: windowFirstDay, through: now, calendar: cal)

        let type = HKQuantityType(.activeEnergyBurned)
        let quantity = HKQuantity(unit: .kilocalorie(), doubleValue: 10)
        let strictlyBefore = HKQuantitySample(
            type: type,
            quantity: quantity,
            start: try date(2026, 12, 16, hour: 22, in: "America/New_York"),
            end: try date(2026, 12, 16, hour: 23, in: "America/New_York")
        )
        let spansOpeningMidnight = HKQuantitySample(
            type: type,
            quantity: quantity,
            start: try date(2026, 12, 16, hour: 23, minute: 55, in: "America/New_York"),
            end: try date(2026, 12, 17, hour: 0, minute: 5, in: "America/New_York")
        )
        let insideFirstDay = HKQuantitySample(
            type: type,
            quantity: quantity,
            start: try date(2026, 12, 17, hour: 9, in: "America/New_York"),
            end: try date(2026, 12, 17, hour: 9, minute: 15, in: "America/New_York")
        )

        #expect(!predicate.evaluate(with: strictlyBefore))
        #expect(predicate.evaluate(with: spansOpeningMidnight))
        #expect(predicate.evaluate(with: insideFirstDay))
    }

    @Test func mergeKeepsZeroValuesOmitsEmptyDaysAndSupportsSingleMetricDays() throws {
        let utc = try zone("UTC")
        let cal = DailyTotalsWindow.calendar(for: utc)
        let day1 = try date(2026, 12, 22, in: "UTC")
        let day2 = try date(2026, 12, 23, in: "UTC")
        let day3 = try date(2026, 12, 24, in: "UTC")
        let now = try date(2026, 12, 24, hour: 12, in: "UTC")

        let merged = DailyTotalsAggregator.merge(
            activeEnergy: [
                DailyMetricBucket(startDate: day3, value: 0),
                DailyMetricBucket(startDate: day1, value: 150),
            ],
            steps: [
                DailyMetricBucket(startDate: day2, value: 0),
            ],
            calendar: cal,
            activeEnergyFrom: day1,
            stepsFrom: day1,
            now: now
        )

        #expect(merged == [
            DailyTotal(dayStart: day1, activeEnergyKcal: 150, steps: nil),
            DailyTotal(dayStart: day2, activeEnergyKcal: nil, steps: 0),
            DailyTotal(dayStart: day3, activeEnergyKcal: 0, steps: nil),
        ])
    }

    @Test func cursorStoreRoundTripsEachMetricIndependentlyAndRejectsCorruptValues() throws {
        let defaults = try freshDefaults()
        let store = UserDefaultsDailyTotalsCursorStore(defaults: defaults)
        #expect(store.load() == DailyTotalsCursors())

        let energyDay = CalendarDay(year: 2026, month: 12, day: 20)
        let stepsDay = CalendarDay(year: 2026, month: 12, day: 24)
        store.save(DailyTotalsCursors(activeEnergy: energyDay, steps: stepsDay))
        #expect(store.load() == DailyTotalsCursors(activeEnergy: energyDay, steps: stepsDay))
        #expect(defaults.string(forKey: store.activeEnergyKey) == "2026-12-20")
        #expect(defaults.string(forKey: store.stepsKey) == "2026-12-24")

        store.save(DailyTotalsCursors(activeEnergy: nil, steps: stepsDay))
        #expect(store.load() == DailyTotalsCursors(activeEnergy: nil, steps: stepsDay))

        defaults.set("2026-02-30", forKey: store.stepsKey)
        #expect(store.load() == DailyTotalsCursors())
    }

    @Test func lockedDatabaseErrorClassifiesAsLockedNeverAsUnreadable() {
        let locked = NSError(domain: HKErrorDomain, code: HKError.errorDatabaseInaccessible.rawValue)
        let denied = NSError(domain: HKErrorDomain, code: HKError.errorAuthorizationDenied.rawValue)
        let generic = NSError(domain: "test", code: 1)

        #expect(HealthSourceError.classify(locked) == .locked)
        #expect(HealthSourceError.classify(denied) == .unreadable)
        #expect(HealthSourceError.classify(generic) == .unreadable)
    }
}
