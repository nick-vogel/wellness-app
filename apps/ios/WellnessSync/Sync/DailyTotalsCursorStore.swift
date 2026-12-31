import Foundation

/// Independent per-metric checkpoints so turning on read access for one metric
/// after the other was already synced still backfills the newly allowed metric
/// without re-sending already-accepted history of the first.
struct DailyTotalsCursors: Equatable, Sendable {
    var activeEnergy: CalendarDay?
    var steps: CalendarDay?

    init(activeEnergy: CalendarDay? = nil, steps: CalendarDay? = nil) {
        self.activeEnergy = activeEnergy
        self.steps = steps
    }

    var isEmpty: Bool {
        activeEnergy == nil && steps == nil
    }
}

protocol DailyTotalsCursorStore: Sendable {
    func load() -> DailyTotalsCursors
    func save(_ cursors: DailyTotalsCursors)
}

// Apple: "The UserDefaults class is thread-safe." The SDK does not mark it
// Sendable, so the conformance is asserted here.
struct UserDefaultsDailyTotalsCursorStore: DailyTotalsCursorStore, @unchecked Sendable {
    let defaults: UserDefaults
    var activeEnergyKey = "sync.dailyTotals.activeEnergy.lastDay"
    var stepsKey = "sync.dailyTotals.steps.lastDay"

    func load() -> DailyTotalsCursors {
        DailyTotalsCursors(
            activeEnergy: defaults.string(forKey: activeEnergyKey).flatMap(CalendarDay.init(isoDateString:)),
            steps: defaults.string(forKey: stepsKey).flatMap(CalendarDay.init(isoDateString:))
        )
    }

    func save(_ cursors: DailyTotalsCursors) {
        if let activeEnergy = cursors.activeEnergy {
            defaults.set(activeEnergy.isoDateString, forKey: activeEnergyKey)
        } else {
            defaults.removeObject(forKey: activeEnergyKey)
        }
        if let steps = cursors.steps {
            defaults.set(steps.isoDateString, forKey: stepsKey)
        } else {
            defaults.removeObject(forKey: stepsKey)
        }
    }
}
