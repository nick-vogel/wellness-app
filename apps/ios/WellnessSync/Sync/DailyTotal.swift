import Foundation

/// HealthKit read errors shared by weight and daily-total sources.
enum HealthSourceError: Error, Equatable, Sendable {
    /// HealthKit's data is protected while the device is locked.
    case locked
    case unreadable
}

/// A civil calendar day (YYYY-MM-DD) stored as the daily-totals checkpoint.
struct CalendarDay: Codable, Equatable, Hashable, Comparable, Sendable {
    let year: Int
    let month: Int
    let day: Int

    init(year: Int, month: Int, day: Int) {
        self.year = year
        self.month = month
        self.day = day
    }

    init(_ date: Date, in calendar: Calendar) {
        let components = calendar.dateComponents([.year, .month, .day], from: date)
        year = components.year ?? 0
        month = components.month ?? 0
        day = components.day ?? 0
    }

    func startOfDay(in calendar: Calendar) -> Date? {
        calendar.date(from: DateComponents(year: year, month: month, day: day))
    }

    var isoDateString: String {
        String(format: "%04d-%02d-%02d", year, month, day)
    }

    init?(isoDateString: String) {
        let parts = isoDateString.split(separator: "-", omittingEmptySubsequences: false)
        guard
            parts.count == 3,
            parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
            let year = Int(parts[0]),
            let month = Int(parts[1]),
            let day = Int(parts[2]),
            year >= 1
        else { return nil }
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = .gmt
        guard let date = utc.date(from: DateComponents(year: year, month: month, day: day)) else {
            return nil
        }
        let roundTrip = utc.dateComponents([.year, .month, .day], from: date)
        guard roundTrip.year == year, roundTrip.month == month, roundTrip.day == day else {
            return nil
        }
        self.year = year
        self.month = month
        self.day = day
    }

    static func < (lhs: CalendarDay, rhs: CalendarDay) -> Bool {
        (lhs.year, lhs.month, lhs.day) < (rhs.year, rhs.month, rhs.day)
    }
}

/// One calendar day's active energy and/or step total sent to the ingest.
struct DailyTotal: Equatable, Sendable {
    let dayStart: Date
    let activeEnergyKcal: Double?
    let steps: Int?
}

/// One populated daily bucket returned by a HealthKit statistics collection.
struct DailyMetricBucket: Equatable, Sendable {
    let startDate: Date
    let value: Double
}

protocol DailyTotalsSource: Sendable {
    func dailyTotals(
        activeEnergyFrom activeEnergyStart: Date,
        stepsFrom stepsStart: Date,
        through end: Date,
        timeZone: TimeZone
    ) async throws(HealthSourceError) -> [DailyTotal]
}

protocol SyncClock: Sendable {
    func now() -> Date
    func timeZone() -> TimeZone
}

struct SystemSyncClock: SyncClock {
    func now() -> Date { Date() }
    func timeZone() -> TimeZone { TimeZone.current }
}

enum DailyTotalsWindow {
    /// HealthKit shipped with iOS 8 in September 2014, so no genuine Apple
    /// Health history predates 2014, and 2014 stays well above year 1000 so
    /// the cms date formatter never emits an unpadded year.
    static let earliestFloor = CalendarDay(year: 2014, month: 1, day: 1)

    /// Recomputes today plus the prior 7 calendar days on every wake to catch
    /// today's partial totals, midnight rollovers and delayed Apple Watch syncs.
    static let recomputeLookbackDays = 7

    static func calendar(for timeZone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }

    static func anchorDate(for now: Date, timeZone: TimeZone) -> Date {
        calendar(for: timeZone).startOfDay(for: now)
    }

    static func startDate(now: Date, timeZone: TimeZone, lastSyncedDay: CalendarDay?) -> Date {
        let cal = calendar(for: timeZone)
        let todayStart = cal.startOfDay(for: now)
        let floorStart = min(earliestFloor.startOfDay(in: cal) ?? todayStart, todayStart)

        guard let lastSyncedDay else {
            return floorStart
        }

        let lookbackStart = cal.date(byAdding: .day, value: -recomputeLookbackDays, to: todayStart) ?? todayStart
        let checkpointStart = lastSyncedDay.startOfDay(in: cal) ?? lookbackStart
        return max(floorStart, min(checkpointStart, lookbackStart))
    }
}

enum DailyTotalsAggregator {
    private struct Accumulator {
        let dayStart: Date
        var activeEnergyKcal: Double?
        var steps: Double?
    }

    /// Merges active energy and step buckets into chronological daily totals
    /// aligned to local midnights in `calendar`, dropping any spillover bucket
    /// before each metric's own window start.
    static func merge(
        activeEnergy: [DailyMetricBucket],
        steps: [DailyMetricBucket],
        calendar: Calendar,
        activeEnergyFrom activeEnergyStart: Date,
        stepsFrom stepsStart: Date,
        now: Date
    ) -> [DailyTotal] {
        let energyWindowStart = calendar.startOfDay(for: activeEnergyStart)
        let stepsWindowStart = calendar.startOfDay(for: stepsStart)
        var byDay: [CalendarDay: Accumulator] = [:]

        func accept(
            _ bucket: DailyMetricBucket,
            windowStart: Date,
            into update: (inout Accumulator) -> Void
        ) {
            guard bucket.value.isFinite, bucket.startDate <= now else { return }
            let dayStart = calendar.startOfDay(for: bucket.startDate)
            guard dayStart >= windowStart else { return }
            let day = CalendarDay(dayStart, in: calendar)
            guard day.year >= 1000 else { return }
            var current = byDay[day] ?? Accumulator(dayStart: dayStart)
            update(&current)
            byDay[day] = current
        }

        for bucket in activeEnergy {
            accept(bucket, windowStart: energyWindowStart) { current in
                current.activeEnergyKcal = (current.activeEnergyKcal ?? 0) + bucket.value
            }
        }
        for bucket in steps {
            accept(bucket, windowStart: stepsWindowStart) { current in
                current.steps = (current.steps ?? 0) + bucket.value
            }
        }

        return byDay.values
            .sorted { $0.dayStart < $1.dayStart }
            .map { item in
                DailyTotal(
                    dayStart: item.dayStart,
                    activeEnergyKcal: item.activeEnergyKcal,
                    steps: item.steps.map { Int($0.rounded()) }
                )
            }
    }
}
