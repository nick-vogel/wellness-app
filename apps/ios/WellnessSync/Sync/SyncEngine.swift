import Foundation

/// One read from Apple Health: the weights after a cursor, and the cursor to
/// start the next read from.
struct WeightBatch: Sendable {
    let samples: [WeightSample]
    let cursor: Data
    /// Samples plus deleted objects the read returned. Deleted objects only
    /// move the cursor, but they count toward the read's limit.
    let returnedCount: Int
}

typealias WeightSourceError = HealthSourceError

protocol WeightSource: Sendable {
    func weights(after cursor: Data?, limit: Int) async throws(WeightSourceError) -> WeightBatch
}

/// Sends new weights and daily active-energy/step totals from Apple Health, in
/// batches of at most 500 of each, moving each cursor only past a verified 200.
///
/// It knows nothing of what started it, so the "Sync now" button and background
/// observer wakes serialize through the same `sync()` call.
actor SyncEngine: SyncTrigger {
    /// The contract's cap on weights and on daily totals per request.
    static let batchLimit = 500

    private let source: any WeightSource
    private let dailyTotalsSource: any DailyTotalsSource
    private let client: any IngestClient
    private let cursors: any CursorStore
    private let dailyTotalsCursors: any DailyTotalsCursorStore
    private let tokens: any TokenStore
    private let status: any SyncStatusStore
    private let clock: any SyncClock
    private let onFinish: (@Sendable (SyncOutcome) -> Void)?
    private let onJoinInFlight: (@Sendable () -> Void)?
    private var running: Task<SyncOutcome, Never>?

    init(
        source: any WeightSource,
        dailyTotalsSource: any DailyTotalsSource,
        client: any IngestClient,
        cursors: any CursorStore,
        dailyTotalsCursors: any DailyTotalsCursorStore,
        tokens: any TokenStore,
        status: any SyncStatusStore,
        clock: any SyncClock = SystemSyncClock(),
        onFinish: (@Sendable (SyncOutcome) -> Void)? = nil,
        onJoinInFlight: (@Sendable () -> Void)? = nil
    ) {
        self.source = source
        self.dailyTotalsSource = dailyTotalsSource
        self.client = client
        self.cursors = cursors
        self.dailyTotalsCursors = dailyTotalsCursors
        self.tokens = tokens
        self.status = status
        self.clock = clock
        self.onFinish = onFinish
        self.onJoinInFlight = onJoinInFlight
    }

    /// A call while a sync runs waits for that sync instead of starting
    /// another, so two triggers never send the same batch twice.
    func sync() async -> SyncOutcome {
        if let running {
            onJoinInFlight?()
            return await running.value
        }
        // The task clears `running` itself, on the actor, as its last step.
        // Cleared after `await task.value` instead, a call arriving before the
        // first caller resumed would get this finished run's outcome and send
        // nothing new.
        let task = Task {
            let outcome = await run()
            running = nil
            return outcome
        }
        running = task
        return await task.value
    }

    func cancelForBackgroundExpiration() {
        running?.cancel()
    }

    private func run() async -> SyncOutcome {
        let token: String
        do {
            guard let saved = try tokens.read() else { return finish(.failed(.noToken)) }
            token = saved
        } catch {
            return finish(.failed(.tokenUnreadable))
        }

        let now = clock.now()
        let timeZone = clock.timeZone()
        let calendar = DailyTotalsWindow.calendar(for: timeZone)
        let today = CalendarDay(now, in: calendar)

        var weightCursor = cursors.load()
        var dailyCursors = dailyTotalsCursors.load()
        var counts = SyncCounts(firstSync: weightCursor == nil && dailyCursors.isEmpty)

        let energyWindowStart = DailyTotalsWindow.startDate(
            now: now, timeZone: timeZone, lastSyncedDay: dailyCursors.activeEnergy
        )
        let stepsWindowStart = DailyTotalsWindow.startDate(
            now: now, timeZone: timeZone, lastSyncedDay: dailyCursors.steps
        )
        let dailyTotals: [DailyTotal]
        do {
            let rawTotals = try await dailyTotalsSource.dailyTotals(
                activeEnergyFrom: energyWindowStart,
                stepsFrom: stepsWindowStart,
                through: now,
                timeZone: timeZone
            )
            dailyTotals = rawTotals.compactMap { total -> DailyTotal? in
                let dayStart = calendar.startOfDay(for: total.dayStart)
                let energy = dayStart >= energyWindowStart ? total.activeEnergyKcal : nil
                let steps = dayStart >= stepsWindowStart ? total.steps : nil
                guard energy != nil || steps != nil else { return nil }
                return DailyTotal(dayStart: total.dayStart, activeEnergyKcal: energy, steps: steps)
            }
        } catch {
            if Task.isCancelled { return finish(.failed(.ingest(.unreachable))) }
            return finish(.failed(error == .locked ? .healthLocked : .healthUnreadable))
        }

        var weightsCaughtUp = false
        var nextDailyIndex = 0
        var sawEnergy = false
        var sawSteps = false
        while !weightsCaughtUp || nextDailyIndex < dailyTotals.count {
            if Task.isCancelled { return finish(.failed(.ingest(.unreachable))) }

            var weightBatch: WeightBatch?
            if !weightsCaughtUp {
                do {
                    let batch = try await source.weights(after: weightCursor, limit: Self.batchLimit)
                    weightBatch = batch
                    if batch.returnedCount < Self.batchLimit {
                        weightsCaughtUp = true
                    }
                } catch {
                    if Task.isCancelled { return finish(.failed(.ingest(.unreachable))) }
                    return finish(.failed(error == .locked ? .healthLocked : .healthUnreadable))
                }
            }

            let chunkEnd = min(nextDailyIndex + Self.batchLimit, dailyTotals.count)
            let dailyChunk = Array(dailyTotals[nextDailyIndex..<chunkEnd])
            let payload = IngestPayload(
                samples: weightBatch?.samples ?? [],
                dailyTotals: dailyChunk,
                timeZone: dailyChunk.isEmpty ? nil : timeZone.identifier
            )

            let summary: IngestSummary
            do {
                summary = try await client.send(payload, token: token)
            } catch {
                return finish(.failed(.ingest(error)))
            }

            // A read that returned nothing keeps the old cursor. Apple does not
            // say what `newAnchor` is while read access is off, and keeping it
            // could skip every weight that access hid once it is turned on. The
            // old cursor re-reads nothing that was sent, because nothing was.
            if let batch = weightBatch, batch.returnedCount > 0 {
                cursors.save(batch.cursor)
                weightCursor = batch.cursor
            }
            if let lastSent = dailyChunk.last {
                if dailyChunk.contains(where: { $0.activeEnergyKcal != nil }) { sawEnergy = true }
                if dailyChunk.contains(where: { $0.steps != nil }) { sawSteps = true }
                let isFinalChunk = chunkEnd == dailyTotals.count
                let chunkLastDay = CalendarDay(lastSent.dayStart, in: calendar)
                var updated = dailyCursors
                if sawEnergy {
                    if isFinalChunk {
                        updated.activeEnergy = today
                    } else if updated.activeEnergy.map({ chunkLastDay > $0 }) ?? true {
                        updated.activeEnergy = chunkLastDay
                    }
                }
                if sawSteps {
                    if isFinalChunk {
                        updated.steps = today
                    } else if updated.steps.map({ chunkLastDay > $0 }) ?? true {
                        updated.steps = chunkLastDay
                    }
                }
                if updated != dailyCursors {
                    dailyTotalsCursors.save(updated)
                    dailyCursors = updated
                }
            }
            nextDailyIndex = chunkEnd

            counts.add(summary)
            var current = status.load()
            current.lastSyncedAt = summary.syncedAt
            status.save(current)
        }
        return finish(.synced(counts))
    }

    private func finish(_ outcome: SyncOutcome) -> SyncOutcome {
        var current = status.load()
        current.lastOutcome = outcome
        status.save(current)
        onFinish?(outcome)
        return outcome
    }
}
