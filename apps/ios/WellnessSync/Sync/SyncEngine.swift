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

protocol WeightSource: Sendable {
    func weights(after cursor: Data?, limit: Int) async throws(HealthSourceError) -> WeightBatch
}

/// Sends new weights and daily active-energy/step totals from Apple Health, in
/// batches of at most 500 of each, moving each cursor only past a verified 200.
///
/// It knows nothing of what started it, so the "Sync now" button and background
/// observer wakes serialize through the same `sync()` call.
actor SyncEngine {
    /// The contract's cap on weights and on daily totals per request.
    static let batchLimit = 500

    private let source: any WeightSource
    private let dailyTotalsSource: any DailyTotalsSource
    private let client: any IngestClient
    private let cursors: any CursorStore
    private let dailyTotalsCursors: any DailyTotalsCursorStore
    private let tokens: any TokenStore
    private let accounts: any ConnectedAccountStore
    private let status: any SyncStatusStore
    private let clock: any SyncClock
    private let onFinish: (@Sendable (SyncOutcome) -> Void)?
    private let onWait: (@Sendable () -> Void)?
    /// Kept once it has finished, when waiting for it returns at once.
    private var latest: Task<SyncOutcome, Never>?
    private var latestCallers: Set<UUID> = []
    /// Counts the times the cursors were cleared. A run that started before the
    /// last one is another account's, so it may no longer send or save.
    private var place = 0
    private var isRunning = false
    private var finishedRuns = 0

    init(
        source: any WeightSource,
        dailyTotalsSource: any DailyTotalsSource,
        client: any IngestClient,
        cursors: any CursorStore,
        dailyTotalsCursors: any DailyTotalsCursorStore,
        tokens: any TokenStore,
        accounts: any ConnectedAccountStore,
        status: any SyncStatusStore,
        clock: any SyncClock = SystemSyncClock(),
        onFinish: (@Sendable (SyncOutcome) -> Void)? = nil,
        onWait: (@Sendable () -> Void)? = nil
    ) {
        self.source = source
        self.dailyTotalsSource = dailyTotalsSource
        self.client = client
        self.cursors = cursors
        self.dailyTotalsCursors = dailyTotalsCursors
        self.tokens = tokens
        self.accounts = accounts
        self.status = status
        self.clock = clock
        self.onFinish = onFinish
        self.onWait = onWait
    }

    /// Runs never overlap, so two triggers never send the same batch twice. A
    /// call made while one runs waits for it, then gets a run that started after
    /// the call: the running one may have read the token or Apple Health before
    /// whatever caused the call. Every call that waited on one run shares the
    /// next. Cancelling a caller stops the run it shares only when no other
    /// caller is left, and never one it only waits for.
    func sync() async -> SyncOutcome {
        var waitedFor = latest
        if let previous = waitedFor {
            onWait?()
            let outcome = await previous.value
            // The caller's background time ran out while it waited.
            if Task.isCancelled { return outcome }
        }
        while let next = latest, next != waitedFor {
            let outcome = await share(next)
            // The callers that reached it first all gave up, and stopped it.
            guard next.isCancelled, !Task.isCancelled else { return outcome }
            waitedFor = next
        }
        // A run doesn't inherit its caller's cancellation, so it would start anyway.
        if Task.isCancelled { return .failed(.ingest(.unreachable)) }
        let task = Task { await run() }
        latest = task
        latestCallers = []
        return await share(task)
    }

    private func share(_ run: Task<SyncOutcome, Never>) async -> SyncOutcome {
        let caller = UUID()
        latestCallers.insert(caller)
        defer { latestCallers.remove(caller) }
        return await withTaskCancellationHandler {
            await run.value
        } onCancel: {
            Task { await self.leave(caller, run) }
        }
    }

    private func leave(_ caller: UUID, _ run: Task<SyncOutcome, Never>) {
        guard latestCallers.remove(caller) != nil, latestCallers.isEmpty else { return }
        run.cancel()
    }

    /// Nil while a sync runs. Two equal marks mean none ran between them.
    var quietMark: Int? { isRunning ? nil : finishedRuns }

    /// Replaces the token, and starts Apple Health over from the beginning when
    /// the cursors are not this account's. Nothing here suspends, so a run sees
    /// all of it or none.
    ///
    /// The account is saved last, so an app that ends halfway holds the new
    /// member's token under the old account's name, perhaps with its cursors. If
    /// the new member is signed in, the Apple Health screen offers to connect
    /// their account, and that repairs it. If the old one is, the screen says
    /// connected while the phone syncs to the new one. A phone that had no account
    /// stored shows nothing, and may skip the new member's older data.
    func connect(token: String, account: ConnectedAccount, keepsPlace: Bool) throws {
        try tokens.save(token)
        if keepsPlace {
            // A refusal was the old token's.
            var current = status.load()
            current.lastOutcome = nil
            status.save(current)
        } else {
            place += 1
            cursors.clear()
            dailyTotalsCursors.save(DailyTotalsCursors())
            status.save(SyncStatus())
        }
        accounts.save(account)
    }

    private func run() async -> SyncOutcome {
        isRunning = true
        defer {
            isRunning = false
            finishedRuns += 1
        }
        let place = place
        let token: String
        do {
            guard let saved = try tokens.read() else { return finish(.failed(.noToken), place) }
            token = saved
        } catch {
            return finish(.failed(.tokenUnreadable), place)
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
            dailyTotals = try await dailyTotalsSource.dailyTotals(
                activeEnergyFrom: energyWindowStart,
                stepsFrom: stepsWindowStart,
                through: now,
                timeZone: timeZone
            )
        } catch {
            if Task.isCancelled { return finish(.failed(.ingest(.unreachable)), place) }
            return finish(.failed(error == .locked ? .healthLocked : .healthUnreadable), place)
        }

        var weightsCaughtUp = false
        var nextDailyIndex = 0
        var sawEnergy = false
        var sawSteps = false
        while !weightsCaughtUp || nextDailyIndex < dailyTotals.count {
            if Task.isCancelled { return finish(.failed(.ingest(.unreachable)), place) }

            var weightBatch: WeightBatch?
            if !weightsCaughtUp {
                do {
                    let batch = try await source.weights(after: weightCursor, limit: Self.batchLimit)
                    guard place == self.place else { return Self.replaced }
                    weightBatch = batch
                    if batch.returnedCount < Self.batchLimit {
                        weightsCaughtUp = true
                    }
                } catch {
                    if Task.isCancelled { return finish(.failed(.ingest(.unreachable)), place) }
                    return finish(.failed(error == .locked ? .healthLocked : .healthUnreadable), place)
                }
            }

            let chunkEnd = min(nextDailyIndex + Self.batchLimit, dailyTotals.count)
            let dailyChunk = Array(dailyTotals[nextDailyIndex..<chunkEnd])
            let payload = IngestPayload(
                samples: weightBatch?.samples ?? [],
                dailyTotals: dailyChunk,
                timeZone: timeZone
            )

            let summary: IngestSummary
            do {
                summary = try await client.send(payload, token: token)
            } catch {
                // The member connected again while this run was sending, so the
                // refusal says nothing about the connection they have now.
                if error == .tokenRefused, let saved = try? tokens.read(), saved != token {
                    return .failed(.ingest(error))
                }
                return finish(.failed(.ingest(error)), place)
            }

            guard place == self.place else { return Self.replaced }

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
        return finish(.synced(counts), place)
    }

    /// What a run answers once the phone changed account under it. Nothing shows
    /// it: the connect that did so syncs again.
    private static let replaced = SyncOutcome.failed(.ingest(.unreachable))

    private func finish(_ outcome: SyncOutcome, _ place: Int) -> SyncOutcome {
        guard place == self.place else { return Self.replaced }
        var current = status.load()
        current.lastOutcome = outcome
        status.save(current)
        onFinish?(outcome)
        return outcome
    }
}
