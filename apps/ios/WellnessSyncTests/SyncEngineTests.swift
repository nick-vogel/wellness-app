import Foundation
import Testing
@testable import WellnessSync

// The incremental weight cursor and daily-totals checkpoint (wellness#58 AC2-AC4,
// wellness#59 AC3-AC4): neither cursor moves past an unaccepted batch, failed
// posts retry with nothing lost or duplicated, backfills split at 500, and
// locked/unreadable errors never look like "no data".
//
// Limits: the real HealthKit queries and the real network are not exercised
// here. The Simulator check in apps/ios/README.md covers both.
struct SyncEngineTests {
    let source: FakeWeightSource
    let dailyTotalsSource: FakeDailyTotalsSource
    let client = FakeIngestClient()
    let cursors = InMemoryCursorStore()
    let dailyTotalsCursors: InMemoryDailyTotalsCursorStore
    let accounts = InMemoryConnectedAccountStore()
    let status: InMemoryStatusStore
    let clock: FixedSyncClock
    let joined = Signal()
    let engine: SyncEngine

    init(
        samples: Int = 2,
        dailyTotals: [DailyTotal] = [],
        tokens: InMemoryTokenStore = InMemoryTokenStore(),
        dailyCursors: DailyTotalsCursors = DailyTotalsCursors(),
        status: InMemoryStatusStore = InMemoryStatusStore(),
        clock: FixedSyncClock = FixedSyncClock()
    ) {
        source = FakeWeightSource(count: samples)
        dailyTotalsSource = FakeDailyTotalsSource(totals: dailyTotals)
        dailyTotalsCursors = InMemoryDailyTotalsCursorStore(dailyCursors)
        self.status = status
        self.clock = clock
        engine = SyncEngine(
            source: source,
            dailyTotalsSource: dailyTotalsSource,
            client: client,
            cursors: cursors,
            dailyTotalsCursors: dailyTotalsCursors,
            tokens: tokens,
            accounts: accounts,
            status: status,
            clock: clock,
            onWait: { [joined] in joined.signal() }
        )
    }

    private static func consecutiveDays(count: Int, endingOn end: CalendarDay, zoneId: String = "America/New_York") -> [DailyTotal] {
        let tz = TimeZone(identifier: zoneId)!
        let cal = DailyTotalsWindow.calendar(for: tz)
        let endMidnight = end.startOfDay(in: cal)!
        return (0..<count).reversed().map { offset in
            let dayStart = cal.date(byAdding: .day, value: -offset, to: endMidnight)!
            return DailyTotal(dayStart: dayStart, activeEnergyKcal: Double(200 + offset), steps: 1000 + offset)
        }
    }

    @Test func theFirstSyncPostsEverySampleAndSavesTheCursor() async {
        let outcome = await engine.sync()

        #expect(await client.sentSamples.count == 2)
        #expect(cursors.load() == Data("2".utf8))
        guard case .synced(let counts) = outcome else { Issue.record("expected a sync, got \(outcome)"); return }
        #expect(counts.sent == 2)
        #expect(counts.firstSync)
    }

    @Test func aSecondSyncPostsOnlyTheSamplesAddedSinceTheFirst() async {
        _ = await engine.sync()
        await source.add(1)

        _ = await engine.sync()

        let second = await client.received.last
        #expect(second?.weights.map(\.recordedAt) == [IngestPayload.recordedAt(await source.samples[2].startDate)])
    }

    @Test func aSyncWithNothingNewPostsOneEmptyBatchAndRecordsItsTime() async {
        _ = await engine.sync()
        let later = FakeIngestClient.syncedAt.addingTimeInterval(3600)
        await client.reply { _ in
            .success(IngestSummary(
                syncedAt: later, received: 0, rejected: 0, dailyTotalsReceived: 0, dailyTotalsRejected: 0
            ))
        }

        let outcome = await engine.sync()

        #expect(await client.received.count == 2)
        #expect(await client.received.last?.weights.isEmpty == true)
        #expect(status.load().lastSyncedAt == later)
        guard case .synced(let counts) = outcome else { Issue.record("expected a sync, got \(outcome)"); return }
        #expect(counts.sent == 0)
        #expect(!counts.firstSync)
    }

    @Test func weightsHiddenByRefusedReadAccessAreSentOnceAccessIsAllowed() async {
        await source.setReadable(false)
        _ = await engine.sync()
        await source.setReadable(true)

        _ = await engine.sync()

        #expect(await client.received.last?.weights.count == 2)
    }

    @Test func weightsAddedWhileReadAccessWasOffAreSentOnceItIsBackOn() async {
        _ = await engine.sync()
        await source.setReadable(false)
        await source.add(1)
        _ = await engine.sync()
        await source.setReadable(true)

        _ = await engine.sync()

        let last = await client.received.last
        #expect(last?.weights.map(\.recordedAt) == [IngestPayload.recordedAt(await source.samples[2].startDate)])
    }

    @Test func untilHealthReturnsSomethingEachEmptySyncStillCountsAsTheFirst() async {
        let engine = SyncEngineTests(samples: 0)
        _ = await engine.engine.sync()

        let second = await engine.engine.sync()
        await engine.source.add(1)
        _ = await engine.engine.sync()

        guard case .synced(let counts) = second else { Issue.record("expected a sync, got \(second)"); return }
        #expect(counts.firstSync)
        #expect(await engine.client.received.map(\.weights.count) == [0, 0, 1])
    }

    @Test func aBatchOfOnlyDeletionsMovesTheCursorPastThem() async {
        _ = await engine.sync()
        await source.addDeletions(1)

        _ = await engine.sync()

        #expect(await client.received.last?.weights.isEmpty == true)
        #expect(cursors.load() == Data("3".utf8))
    }

    @Test(arguments: [
        IngestError.tokenRefused, .unreachable, .server(status: 500),
        .unexpectedResponse, .badRequest(message: "invalid"), .unencodable,
    ])
    func aRefusedBatchKeepsTheCursorAndTheNextGoodSyncSendsIt(error: IngestError) async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let harness = SyncEngineTests(
            samples: 2,
            dailyTotals: Self.consecutiveDays(count: 2, endingOn: today)
        )
        await harness.client.reply(FakeIngestClient.refuse(error))

        let failed = await harness.engine.sync()

        #expect(failed == .failed(.ingest(error)))
        #expect(harness.cursors.load() == nil)
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors())
        #expect(harness.status.load().lastOutcome == .failed(.ingest(error)))

        _ = await harness.engine.sync()

        #expect(await harness.client.received.last?.weights.count == 2)
        #expect(await harness.client.received.last?.dailyTotals.count == 2)
        #expect(harness.cursors.load() == Data("2".utf8))
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
        guard case .synced = harness.status.load().lastOutcome else { Issue.record("the failure was not cleared"); return }
    }

    @Test func aRejectedSampleMovesTheCursorAndCountsAsRefused() async {
        await client.reply { payload in
            .success(IngestSummary(
                syncedAt: FakeIngestClient.syncedAt,
                received: payload.weights.count, rejected: 1,
                dailyTotalsReceived: 0, dailyTotalsRejected: 0
            ))
        }

        let outcome = await engine.sync()
        _ = await engine.sync()

        guard case .synced(let counts) = outcome else { Issue.record("expected a sync, got \(outcome)"); return }
        #expect(counts.refused == 1)
        #expect(await client.received.last?.weights.isEmpty == true)
    }

    @Test func aBackfillGoesInRequestsOfAtMost500() async {
        let engine = SyncEngineTests(samples: 1_100)

        _ = await engine.engine.sync()

        #expect(await engine.client.received.map(\.weights.count) == [500, 500, 100])
    }

    @Test func aFailureOnTheSecondBatchResumesThereWithoutResendingTheFirst() async {
        let engine = SyncEngineTests(samples: 1_100)
        await engine.client.reply(FakeIngestClient.accept, FakeIngestClient.refuse(.server(status: 500)))
        _ = await engine.engine.sync()
        let firstRun = await engine.client.received.count

        _ = await engine.engine.sync()

        let resumed = await engine.client.received.dropFirst(firstRun).flatMap(\.weights)
        let expected = await engine.source.samples[500...].map { IngestPayload.recordedAt($0.startDate) }
        #expect(resumed.map(\.recordedAt) == Array(expected))
    }

    @Test func withNoTokenNothingIsReadOrSentAndNoTokenIsPersistedWhileKeepingLastSyncedAt() async {
        let prior = SyncStatus(
            lastSyncedAt: FakeIngestClient.syncedAt,
            lastOutcome: .synced(SyncCounts(sent: 1, firstSync: false))
        )
        let harness = SyncEngineTests(tokens: InMemoryTokenStore(nil), status: InMemoryStatusStore(prior))

        let outcome = await harness.engine.sync()

        #expect(outcome == .failed(.noToken))
        #expect(await harness.source.reads == 0)
        #expect(await harness.dailyTotalsSource.reads == 0)
        #expect(await harness.client.received.isEmpty)
        #expect(harness.status.load().lastOutcome == .failed(.noToken))
        #expect(harness.status.load().lastSyncedAt == FakeIngestClient.syncedAt)
    }

    @Test func anUnreadableTokenRecordsTokenUnreadableWithoutReadingHealthOrSending() async {
        let tokens = InMemoryTokenStore()
        tokens.failReads(true)
        let harness = SyncEngineTests(tokens: tokens)

        let outcome = await harness.engine.sync()

        #expect(outcome == .failed(.tokenUnreadable))
        #expect(await harness.source.reads == 0)
        #expect(await harness.dailyTotalsSource.reads == 0)
        #expect(await harness.client.received.isEmpty)
        #expect(harness.status.load().lastOutcome == .failed(.tokenUnreadable))
    }

    @Test(arguments: [HealthSourceError.locked, .unreadable])
    func aHealthReadErrorKeepsTheCursorAndRecordsIt(error: HealthSourceError) async {
        await source.failReads(with: error)

        let outcome = await engine.sync()

        let expected: SyncFailure = error == .locked ? .healthLocked : .healthUnreadable
        #expect(outcome == .failed(expected))
        #expect(status.load().lastOutcome == .failed(expected))
        #expect(cursors.load() == nil)
        #expect(await client.received.isEmpty)
    }

    @Test(arguments: [HealthSourceError.locked, .unreadable])
    func aDailyTotalsReadErrorKeepsBothCursorsAndRecordsIt(error: HealthSourceError) async {
        await dailyTotalsSource.failReads(with: error)

        let outcome = await engine.sync()

        let expected: SyncFailure = error == .locked ? .healthLocked : .healthUnreadable
        #expect(outcome == .failed(expected))
        #expect(status.load().lastOutcome == .failed(expected))
        #expect(cursors.load() == nil)
        #expect(dailyTotalsCursors.load() == DailyTotalsCursors())
        #expect(await client.received.isEmpty)
    }

    @Test func aFirstSyncWith1150DailyTotalsSplitsInto500500And150WithTimeZone() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let harness = SyncEngineTests(
            samples: 0,
            dailyTotals: Self.consecutiveDays(count: 1_150, endingOn: today)
        )

        let outcome = await harness.engine.sync()

        let received = await harness.client.received
        #expect(received.map(\.dailyTotals.count) == [500, 500, 150])
        #expect(received.map(\.timeZone) == ["America/New_York", "America/New_York", "America/New_York"])
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
        guard case .synced(let counts) = outcome else { Issue.record("expected sync, got \(outcome)"); return }
        #expect(counts.daysSent == 1_150)
    }

    @Test func aDailyTotalsFailureOnBatch2ResumesAtDay500WithoutResendingDays1To499() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let allDays = Self.consecutiveDays(count: 1_150, endingOn: today)
        let harness = SyncEngineTests(samples: 0, dailyTotals: allDays)
        await harness.client.reply(FakeIngestClient.accept, FakeIngestClient.refuse(.server(status: 500)))

        let failed = await harness.engine.sync()
        #expect(failed == .failed(.ingest(.server(status: 500))))
        let firstRunCount = await harness.client.received.count

        let recovered = await harness.engine.sync()
        guard case .synced = recovered else { Issue.record("expected recovery, got \(recovered)"); return }

        let resumedDayStarts = await harness.client.received.dropFirst(firstRunCount)
            .flatMap(\.dailyTotals)
            .map(\.dayStart)
        let earlierDayStarts = Set(allDays[0..<499].map { IngestPayload.dayStart($0.dayStart, in: harness.clock.timeZone()) })
        let remainingDayStarts = allDays[499...].map { IngestPayload.dayStart($0.dayStart, in: harness.clock.timeZone()) }

        #expect(resumedDayStarts.allSatisfy { !earlierDayStarts.contains($0) })
        #expect(resumedDayStarts == remainingDayStarts)
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
    }

    @Test func aSubsequentWakeRecomputesTheSevenDayLookbackAndSendsUpdatedTotals() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let days = Self.consecutiveDays(count: 20, endingOn: today)
        let harness = SyncEngineTests(samples: 0, dailyTotals: days)

        _ = await harness.engine.sync()
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
        let firstRunCount = await harness.client.received.count

        var revised = days
        revised[16] = DailyTotal(dayStart: days[16].dayStart, activeEnergyKcal: 615.5, steps: 9_420)
        revised[19] = DailyTotal(dayStart: days[19].dayStart, activeEnergyKcal: 480.25, steps: 7_810)
        await harness.dailyTotalsSource.setTotals(revised)

        _ = await harness.engine.sync()

        let secondTotals = await harness.client.received.dropFirst(firstRunCount).flatMap(\.dailyTotals)
        #expect(secondTotals.filter { $0.dayStart == "2026-12-21T00:00:00.000-05:00" } == [
            IngestPayload.DailyTotalItem(
                dayStart: "2026-12-21T00:00:00.000-05:00",
                activeEnergyKcal: 615.5,
                steps: 9_420
            ),
        ])
        #expect(secondTotals.filter { $0.dayStart == "2026-12-24T00:00:00.000-05:00" } == [
            IngestPayload.DailyTotalItem(
                dayStart: "2026-12-24T00:00:00.000-05:00",
                activeEnergyKcal: 480.25,
                steps: 7_810
            ),
        ])
    }

    // Havana's clocks go from 00:00 to 01:00 on 2026-03-08, so seven days before
    // that day's start is 01:00 on 2026-03-01, an hour into a normal day.
    @Test func theOldestRecheckedDayIsSentOnADayWhoseClocksChangeAtMidnight() async throws {
        let today = CalendarDay(year: 2026, month: 3, day: 8)
        let havana = try #require(TimeZone(identifier: "America/Havana"))
        let calendar = DailyTotalsWindow.calendar(for: havana)
        let noon = try #require(calendar.date(from: DateComponents(year: 2026, month: 3, day: 8, hour: 12)))
        let days = try (0..<10).reversed().map { offset in
            let date = try #require(calendar.date(byAdding: .day, value: -offset, to: noon))
            return DailyTotal(dayStart: calendar.startOfDay(for: date), activeEnergyKcal: 200, steps: 1_000)
        }
        let harness = SyncEngineTests(
            samples: 0,
            dailyTotals: days,
            dailyCursors: DailyTotalsCursors(activeEnergy: today, steps: today),
            clock: FixedSyncClock(date: noon, zone: havana)
        )

        _ = await harness.engine.sync()

        let sent = await harness.client.sentDailyTotals
        #expect(sent.count == 8)
        #expect(sent.first == IngestPayload.DailyTotalItem(
            dayStart: "2026-03-01T00:00:00.000-05:00", activeEnergyKcal: 200, steps: 1_000
        ))
    }

    @Test func aThirtyDayOfflineGapSendsAllThirtyMissedDaysPlusCheckpoint() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let thirtyDaysAgo = CalendarDay(year: 2026, month: 11, day: 24)
        let days = Self.consecutiveDays(count: 45, endingOn: today)
        let harness = SyncEngineTests(
            samples: 0,
            dailyTotals: days,
            dailyCursors: DailyTotalsCursors(activeEnergy: thirtyDaysAgo, steps: thirtyDaysAgo)
        )

        _ = await harness.engine.sync()

        let sent = await harness.client.sentDailyTotals
        #expect(sent.count == 31)
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
    }

    @Test func emptyDailyTotalsKeepTheDailyCursorUnsetSoDeniedAccessNeverSkipsHistory() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let harness = SyncEngineTests(samples: 0, dailyTotals: Self.consecutiveDays(count: 3, endingOn: today))
        await harness.dailyTotalsSource.setReadable(false)

        _ = await harness.engine.sync()
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors())
        #expect(await harness.client.received.last?.timeZone == nil)

        await harness.dailyTotalsSource.setReadable(true)
        _ = await harness.engine.sync()

        #expect(await harness.client.received.last?.dailyTotals.count == 3)
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
    }

    @Test func turningOnActiveEnergyLaterSendsItsOlderHistoryWithoutResendingOlderSteps() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let days = Self.consecutiveDays(count: 20, endingOn: today)
        let harness = SyncEngineTests(samples: 0, dailyTotals: days)
        await harness.dailyTotalsSource.setReadable(activeEnergy: false, steps: true)

        _ = await harness.engine.sync()
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: nil, steps: today))
        let firstRunCount = await harness.client.received.count

        await harness.dailyTotalsSource.setReadable(activeEnergy: true, steps: true)
        _ = await harness.engine.sync()

        let secondRunItems = await harness.client.received.dropFirst(firstRunCount).flatMap(\.dailyTotals)
        let sentEnergyDays = secondRunItems.filter { $0.activeEnergyKcal != nil }.map(\.dayStart)
        let sentStepDays = secondRunItems.filter { $0.steps != nil }.map(\.dayStart)

        #expect(sentEnergyDays == days.map { IngestPayload.dayStart($0.dayStart, in: harness.clock.timeZone()) })
        #expect(sentStepDays == days.suffix(8).map { IngestPayload.dayStart($0.dayStart, in: harness.clock.timeZone()) })
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
    }

    @Test func turningOnStepsLaterSendsItsOlderHistoryWithoutResendingOlderActiveEnergy() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let days = Self.consecutiveDays(count: 20, endingOn: today)
        let harness = SyncEngineTests(samples: 0, dailyTotals: days)
        await harness.dailyTotalsSource.setReadable(activeEnergy: true, steps: false)

        _ = await harness.engine.sync()
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: nil))
        let firstRunCount = await harness.client.received.count

        await harness.dailyTotalsSource.setReadable(activeEnergy: true, steps: true)
        _ = await harness.engine.sync()

        let secondRunItems = await harness.client.received.dropFirst(firstRunCount).flatMap(\.dailyTotals)
        let sentStepDays = secondRunItems.filter { $0.steps != nil }.map(\.dayStart)
        let sentEnergyDays = secondRunItems.filter { $0.activeEnergyKcal != nil }.map(\.dayStart)

        #expect(sentStepDays == days.map { IngestPayload.dayStart($0.dayStart, in: harness.clock.timeZone()) })
        #expect(sentEnergyDays == days.suffix(8).map { IngestPayload.dayStart($0.dayStart, in: harness.clock.timeZone()) })
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
    }

    @Test func aMemberWithOnlyStepsDoesNotResendHistoryOlderThanTheLookbackOnLaterWakes() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let days = Self.consecutiveDays(count: 30, endingOn: today).map {
            DailyTotal(dayStart: $0.dayStart, activeEnergyKcal: nil, steps: $0.steps)
        }
        let harness = SyncEngineTests(samples: 0, dailyTotals: days)

        _ = await harness.engine.sync()
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: nil, steps: today))
        let firstRunCount = await harness.client.received.count

        _ = await harness.engine.sync()

        let secondRunItems = await harness.client.received.dropFirst(firstRunCount).flatMap(\.dailyTotals)
        #expect(secondRunItems.map(\.dayStart) == days.suffix(8).map { IngestPayload.dayStart($0.dayStart, in: harness.clock.timeZone()) })
        #expect(secondRunItems.allSatisfy { $0.activeEnergyKcal == nil })
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: nil, steps: today))
    }

    @Test func aHalfFailedChunkedBackfillWithAsymmetricMetricHistoryResumesWithoutLosingOrResendingEarlyDays() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let baseDays = Self.consecutiveDays(count: 1_150, endingOn: today)
        // Steps spans all 1,150 days; active energy only begins in the last 200 days.
        let asymmetricDays = baseDays.enumerated().map { index, day in
            DailyTotal(
                dayStart: day.dayStart,
                activeEnergyKcal: index >= 950 ? day.activeEnergyKcal : nil,
                steps: day.steps
            )
        }
        let harness = SyncEngineTests(samples: 0, dailyTotals: asymmetricDays)
        await harness.client.reply(FakeIngestClient.accept, FakeIngestClient.refuse(.server(status: 500)))

        let failed = await harness.engine.sync()
        #expect(failed == .failed(.ingest(.server(status: 500))))
        #expect(harness.dailyTotalsCursors.load().activeEnergy == nil)
        #expect(harness.dailyTotalsCursors.load().steps != nil)
        let firstRunCount = await harness.client.received.count

        let recovered = await harness.engine.sync()
        guard case .synced = recovered else { Issue.record("expected recovery, got \(recovered)"); return }

        let resumed = await harness.client.received.dropFirst(firstRunCount).flatMap(\.dailyTotals)
        let earlierDayStarts = Set(asymmetricDays[0..<499].map { IngestPayload.dayStart($0.dayStart, in: harness.clock.timeZone()) })
        #expect(resumed.allSatisfy { !earlierDayStarts.contains($0.dayStart) })
        #expect(resumed.filter { $0.activeEnergyKcal != nil }.count == 200)
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
    }

    @Test func partlyRejectedDailyTotalsStillAdvanceTheDailyCursorAndCountRefused() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let harness = SyncEngineTests(samples: 0, dailyTotals: Self.consecutiveDays(count: 2, endingOn: today))
        await harness.client.reply { payload in
            .success(IngestSummary(
                syncedAt: FakeIngestClient.syncedAt,
                received: 0, rejected: 0,
                dailyTotalsReceived: payload.dailyTotals.count, dailyTotalsRejected: 1
            ))
        }

        let outcome = await harness.engine.sync()

        guard case .synced(let counts) = outcome else { Issue.record("expected sync, got \(outcome)"); return }
        #expect(counts.daysSent == 2)
        #expect(counts.daysRefused == 1)
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
    }

    @Test func cancellingTheOnlyCallerMidSendKeepsCursorsAndAllowsNextSync() async {
        let today = CalendarDay(year: 2026, month: 12, day: 24)
        let harness = SyncEngineTests(samples: 2, dailyTotals: Self.consecutiveDays(count: 2, endingOn: today))
        await harness.client.holdNextSend()

        let first = Task { await harness.engine.sync() }
        await harness.client.waitUntilHeld()
        first.cancel()
        let expiredOutcome = await first.value

        #expect(expiredOutcome == .failed(.ingest(.unreachable)))
        #expect(harness.cursors.load() == nil)
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors())

        let recovered = await harness.engine.sync()
        guard case .synced(let counts) = recovered else { Issue.record("expected recovery, got \(recovered)"); return }
        #expect(counts.sent == 2)
        #expect(counts.daysSent == 2)
        #expect(harness.cursors.load() == Data("2".utf8))
        #expect(harness.dailyTotalsCursors.load() == DailyTotalsCursors(activeEnergy: today, steps: today))
    }

    @Test func aFirstSyncCancelledBeforeItStartsReadsAndSendsNothing() async {
        let cancelled = Signal()
        let wake = Task {
            await cancelled.wait()
            return await engine.sync()
        }
        wake.cancel()
        cancelled.signal()

        #expect(await wake.value == .failed(.ingest(.unreachable)))
        #expect(await dailyTotalsSource.reads == 0)
        #expect(await client.received.isEmpty)
        #expect(status.load() == SyncStatus())
    }

    @Test func aSyncCalledOnceTheRunItWaitedForHasEndedStartsAnotherRun() async {
        await client.holdNextSend()
        let first = Task { await engine.sync() }
        await client.waitUntilHeld()
        let waitThenAgain = Task {
            _ = await engine.sync()
            return await engine.sync()
        }
        await joined.wait()
        await client.release()
        _ = await first.value
        _ = await waitThenAgain.value

        #expect(await client.received.count == 3)
    }

    @Test func syncsThatJoinOneRunShareOneMoreRun() async {
        await client.holdNextSend()
        let first = Task { await engine.sync() }
        await client.waitUntilHeld()
        let joiners = (0..<5).map { _ in Task { await engine.sync() } }
        await joined.wait(for: joiners.count)
        await client.release()

        _ = await first.value
        for joiner in joiners { _ = await joiner.value }

        #expect(await client.received.count == 2)
    }
}
