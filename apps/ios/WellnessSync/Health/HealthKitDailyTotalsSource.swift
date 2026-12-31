import Foundation
import HealthKit

/// Daily active energy and step totals from Apple Health through one-shot
/// cumulative-sum statistics collection queries anchored at local midnight in
/// the snapshot time zone. It needs a Health store, so the Simulator check in
/// apps/ios/README.md exercises it; the pure window and merge logic are tested
/// in DailyTotalsTests.
struct HealthKitDailyTotalsSource: DailyTotalsSource {
    let store: HKHealthStore

    /// Overlap (`options: []`) keeps samples spanning the window's opening
    /// midnight so the first day carries its full total; `merge` drops any
    /// spillover bucket from the day before `windowStart`.
    static func samplePredicate(from start: Date, through end: Date, calendar: Calendar) -> NSPredicate {
        let windowStart = calendar.startOfDay(for: start)
        return HKQuery.predicateForSamples(withStart: windowStart, end: end, options: [])
    }

    func dailyTotals(
        activeEnergyFrom activeEnergyStart: Date,
        stepsFrom stepsStart: Date,
        through end: Date,
        timeZone: TimeZone
    ) async throws(HealthSourceError) -> [DailyTotal] {
        let calendar = DailyTotalsWindow.calendar(for: timeZone)
        let energyWindowStart = calendar.startOfDay(for: activeEnergyStart)
        let stepsWindowStart = calendar.startOfDay(for: stepsStart)
        let anchorDate = DailyTotalsWindow.anchorDate(for: end, timeZone: timeZone)

        do {
            let energyBuckets = try await cumulativeDailyBuckets(
                type: HKQuantityType(.activeEnergyBurned),
                unit: .kilocalorie(),
                predicate: Self.samplePredicate(from: energyWindowStart, through: end, calendar: calendar),
                anchorDate: anchorDate
            )
            let stepBuckets = try await cumulativeDailyBuckets(
                type: HKQuantityType(.stepCount),
                unit: .count(),
                predicate: Self.samplePredicate(from: stepsWindowStart, through: end, calendar: calendar),
                anchorDate: anchorDate
            )
            return DailyTotalsAggregator.merge(
                activeEnergy: energyBuckets,
                steps: stepBuckets,
                calendar: calendar,
                activeEnergyFrom: energyWindowStart,
                stepsFrom: stepsWindowStart,
                now: end
            )
        } catch {
            throw HealthSourceError.classify(error)
        }
    }

    private func cumulativeDailyBuckets(
        type: HKQuantityType,
        unit: HKUnit,
        predicate: NSPredicate,
        anchorDate: Date
    ) async throws -> [DailyMetricBucket] {
        let descriptor = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: predicate),
            options: .cumulativeSum,
            anchorDate: anchorDate,
            intervalComponents: DateComponents(day: 1)
        )
        let collection: HKStatisticsCollection
        do {
            collection = try await descriptor.result(for: store)
        } catch let error as HKError where error.code == .errorNoData {
            return []
        }
        return collection.statistics().compactMap { stats in
            guard let quantity = stats.sumQuantity() else { return nil }
            return DailyMetricBucket(startDate: stats.startDate, value: quantity.doubleValue(for: unit))
        }
    }
}
