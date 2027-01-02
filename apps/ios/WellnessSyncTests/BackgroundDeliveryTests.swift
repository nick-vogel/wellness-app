import Foundation
import Synchronization
import Testing
@testable import WellnessSync

// Background observer registration, update frequencies, exact-once completion
// handling across every wake outcome, background task expiration, and unlock
// retry after a locked-device failure (wellness#59 AC1, AC2, AC3).
//
// Limits: real HKObserverQuery wakes and enableBackgroundDelivery do not run
// in the iOS Simulator (Apple's docs); physical device verification is in #60.
struct BackgroundDeliveryTests {
    private struct ObserverQueryError: Error {}

    private final class Counter: Sendable {
        private let value = Mutex(0)
        var count: Int { value.withLock { $0 } }
        func increment() { value.withLock { $0 += 1 } }
    }

    private func makeHarness(
        available: Bool = true,
        authorized: Bool = true,
        samples: Int = 1,
        tokens: InMemoryTokenStore = InMemoryTokenStore(),
        status: InMemoryStatusStore = InMemoryStatusStore(),
        onWait: (@Sendable () -> Void)? = nil
    ) -> (
        registrar: FakeObserverRegistrar,
        backgroundTasks: FakeBackgroundTaskAssertion,
        authorizationStore: InMemoryAuthorizationRecordStore,
        source: FakeWeightSource,
        client: FakeIngestClient,
        cursors: InMemoryCursorStore,
        status: InMemoryStatusStore,
        engine: SyncEngine,
        controller: BackgroundDeliveryController
    ) {
        let registrar = FakeObserverRegistrar(isHealthDataAvailable: available)
        let backgroundTasks = FakeBackgroundTaskAssertion()
        let authorizationStore = InMemoryAuthorizationRecordStore(requested: authorized)
        let source = FakeWeightSource(count: samples)
        let client = FakeIngestClient()
        let cursors = InMemoryCursorStore()
        let engine = SyncEngine(
            source: source,
            dailyTotalsSource: FakeDailyTotalsSource(),
            client: client,
            cursors: cursors,
            dailyTotalsCursors: InMemoryDailyTotalsCursorStore(),
            tokens: tokens,
            accounts: InMemoryConnectedAccountStore(),
            status: status,
            clock: FixedSyncClock(),
            onWait: onWait
        )
        let controller = BackgroundDeliveryController(
            registrar: registrar,
            backgroundTasks: backgroundTasks,
            engine: engine,
            statusStore: status,
            authorizationStore: authorizationStore
        )
        return (registrar, backgroundTasks, authorizationStore, source, client, cursors, status, engine, controller)
    }

    @Test func startRegistersAllThreeTypesEnablesFrequenciesAndIsIdempotent() async {
        let h = makeHarness(authorized: true)

        await h.controller.start()?.value
        let second = h.controller.start()

        #expect(second == nil)
        #expect(h.registrar.liveObserverCount == 1)
        #expect(h.registrar.registeredTypes == [[.bodyMass, .activeEnergyBurned, .stepCount]])
        #expect(h.registrar.enableCalls == [
            .init(type: .bodyMass, frequency: .immediate),
            .init(type: .activeEnergyBurned, frequency: .hourly),
            .init(type: .stepCount, frequency: .hourly),
        ])
    }

    @Test func startWaitsUntilAuthorizationHasBeenRequestedOnFreshInstall() async {
        let h = makeHarness(authorized: false)

        let launchTask = h.controller.start()
        #expect(launchTask == nil)
        #expect(h.registrar.liveObserverCount == 0)
        #expect(h.registrar.enableCalls.isEmpty)

        await h.controller.activateAfterAuthorization()
        #expect(h.authorizationStore.hasRequestedAuthorization())
        #expect(h.registrar.liveObserverCount == 1)
        #expect(h.registrar.registeredTypes == [[.bodyMass, .activeEnergyBurned, .stepCount]])
        #expect(h.registrar.enableCalls == [
            .init(type: .bodyMass, frequency: .immediate),
            .init(type: .activeEnergyBurned, frequency: .hourly),
            .init(type: .stepCount, frequency: .hourly),
        ])
    }

    @Test func activatingAfterAuthorizationTwiceStopsThePriorQueryAndLeavesOneLiveObserver() async {
        let h = makeHarness(authorized: false)

        await h.controller.activateAfterAuthorization()
        await h.controller.activateAfterAuthorization()

        #expect(h.registrar.liveObserverCount == 1)
        #expect(h.registrar.stopCount == 1)
        #expect(h.registrar.registeredTypes.count == 2)
    }

    @Test func authorizationRecordStorePersistsFlagInUserDefaults() throws {
        let defaults = try #require(UserDefaults(suiteName: "BackgroundDeliveryTests.\(UUID().uuidString)"))
        let store = UserDefaultsAuthorizationRecordStore(defaults: defaults)
        #expect(!store.hasRequestedAuthorization())

        store.markAuthorizationRequested()
        #expect(store.hasRequestedAuthorization())
    }

    @Test func startDoesNothingWhenHealthIsUnavailable() async {
        let h = makeHarness(available: false)

        let task = h.controller.start()

        #expect(task == nil)
        #expect(h.registrar.registeredTypes.isEmpty)
        #expect(h.registrar.enableCalls.isEmpty)
    }

    @Test func enableDeliveryEnablesAllThreeTypesEvenWhenOneThrows() async {
        let h = makeHarness()
        h.registrar.setEnableFailure(ObserverQueryError())

        await h.controller.enableDelivery()

        #expect(h.registrar.enableCalls.count == 3)
    }

    // The errors carry a weight, as a stand-in for any health value one might hold.
    @Test func failuresToStartBackgroundSyncAreLoggedByTypeAndCodeAlone() async {
        func failure(_ code: Int) -> NSError {
            NSError(domain: "test", code: code, userInfo: [NSLocalizedDescriptionKey: "81.4 kg"])
        }
        let h = makeHarness()
        h.registrar.setEnableFailure(failure(71_401))
        let lines = Mutex<[String]>([])
        let controller = BackgroundDeliveryController(
            registrar: h.registrar,
            backgroundTasks: h.backgroundTasks,
            engine: h.engine,
            statusStore: h.status,
            authorizationStore: h.authorizationStore,
            logError: { line in lines.withLock { $0.append(line) } }
        )

        await controller.enableDelivery()
        controller.handleObserverUpdate(error: failure(71_402)) {}

        #expect(lines.withLock { $0 } == [
            "Background delivery of HKQuantityTypeIdentifierBodyMass was not enabled, error 71401",
            "Background delivery of HKQuantityTypeIdentifierActiveEnergyBurned was not enabled, error 71401",
            "Background delivery of HKQuantityTypeIdentifierStepCount was not enabled, error 71401",
            "The Health observer query failed, error 71402",
        ])
    }

    @Test func completionHandlerRunsOnceOnSuccessfulWake() async {
        let h = makeHarness()
        let calls = Counter()

        await h.controller.handleObserverUpdate(error: nil) { calls.increment() }?.value

        #expect(calls.count == 1)
        #expect(h.backgroundTasks.beginCount == 1)
        #expect(h.backgroundTasks.endCount() == 1)
        #expect(await h.client.received.count == 1)
    }

    @Test(arguments: [IngestError.unreachable, .tokenRefused, .server(status: 500), .unexpectedResponse])
    func completionHandlerRunsOnceOnFailedPostAndCursorStaysPut(error: IngestError) async {
        let h = makeHarness()
        await h.client.reply(FakeIngestClient.refuse(error))
        let calls = Counter()

        await h.controller.handleObserverUpdate(error: nil) { calls.increment() }?.value

        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount() == 1)
        #expect(h.cursors.load() == nil)
        #expect(h.status.load().lastOutcome == .failed(.ingest(error)))
    }

    @Test func completionHandlerRunsOnceWithNoTokenAndPersistsNoToken() async {
        let h = makeHarness(tokens: InMemoryTokenStore(nil))
        let calls = Counter()

        await h.controller.handleObserverUpdate(error: nil) { calls.increment() }?.value

        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount() == 1)
        #expect(h.status.load().lastOutcome == .failed(.noToken))
    }

    @Test(arguments: [HealthSourceError.locked, .unreadable])
    func completionHandlerRunsOnceOnHealthKitReadError(error: HealthSourceError) async {
        let h = makeHarness()
        await h.source.failReads(with: error)
        let calls = Counter()

        await h.controller.handleObserverUpdate(error: nil) { calls.increment() }?.value

        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount() == 1)
        #expect(h.cursors.load() == nil)
        #expect(h.status.load().lastOutcome == .failed(error == .locked ? .healthLocked : .healthUnreadable))
    }

    @Test func completionHandlerRunsOnceOnObserverQueryErrorWithoutStartingSync() async {
        let h = makeHarness()
        let calls = Counter()

        let task = h.controller.handleObserverUpdate(error: ObserverQueryError()) { calls.increment() }

        #expect(task == nil)
        #expect(calls.count == 1)
        #expect(h.backgroundTasks.beginCount == 0)
        #expect(await h.client.received.isEmpty)
    }

    @Test func aWakeForNewDataDuringASyncSendsItBeforeItsOneCompletionCall() async {
        let secondJoined = Signal()
        let h = makeHarness(onWait: { secondJoined.signal() })
        await h.client.holdNextSend()
        let firstCalls = Counter()
        let secondCalls = Counter()

        let first = h.controller.handleObserverUpdate(error: nil) { firstCalls.increment() }
        await h.client.waitUntilHeld()
        await h.source.add(1)
        let second = h.controller.handleObserverUpdate(error: nil) { secondCalls.increment() }
        await secondJoined.wait()
        await h.client.release()

        await first?.value
        await second?.value

        #expect(firstCalls.count == 1)
        #expect(secondCalls.count == 1)
        #expect(await h.client.received.map(\.weights.count) == [1, 1])
        #expect(h.backgroundTasks.endCount(at: 0) == 1)
        #expect(h.backgroundTasks.endCount(at: 1) == 1)
    }

    @Test func aWakeThatJoinsAnExpiredRunStillSendsItsData() async {
        let joined = Signal()
        let h = makeHarness(onWait: { joined.signal() })
        await h.client.holdNextSend(ignoreCancellation: true)

        let first = h.controller.handleObserverUpdate(error: nil) {}
        await h.client.waitUntilHeld()
        h.backgroundTasks.expire(at: 0)
        await h.client.waitUntilCancelled()
        let second = h.controller.handleObserverUpdate(error: nil) {}
        await joined.wait()
        await h.client.release()
        await first?.value
        await second?.value

        #expect(h.cursors.load() == Data("1".utf8))
        #expect(h.status.load().lastOutcome != .failed(.ingest(.unreachable)))
    }

    @Test func aWakeThatExpiresWhileItWaitsForARunningSyncStartsNoneOfItsOwn() async {
        let joined = Signal()
        let h = makeHarness(onWait: { joined.signal() })
        await h.client.holdNextSend(ignoreCancellation: true)
        let firstCalls = Counter()
        let secondCalls = Counter()

        let first = h.controller.handleObserverUpdate(error: nil) { firstCalls.increment() }
        await h.client.waitUntilHeld()
        let second = h.controller.handleObserverUpdate(error: nil) { secondCalls.increment() }
        await joined.wait()
        h.backgroundTasks.expire(at: 0)
        h.backgroundTasks.expire(at: 1)
        #expect(secondCalls.count == 1)
        await h.client.waitUntilCancelled()
        await h.client.release()
        await first?.value
        await second?.value

        #expect(await h.client.received.count == 1)
        #expect(firstCalls.count == 1)
        #expect(secondCalls.count == 1)
        #expect(h.backgroundTasks.endCount(at: 0) == 1)
        #expect(h.backgroundTasks.endCount(at: 1) == 1)
    }

    // Nothing signals a cancel that never comes, so one on its way gets time to land.
    private func letAnyCancelLand() async {
        for _ in 0..<200 { await Task.yield() }
    }

    @Test func aWakeThatExpiresAfterItsRunEndedLeavesTheNextRunAlone() async {
        let joined = Signal()
        let h = makeHarness(onWait: { joined.signal() })
        let calls = Counter()
        await h.client.holdNextSend()
        let wake = h.controller.handleObserverUpdate(error: nil) { calls.increment() }
        await h.client.waitUntilHeld()
        await h.source.add(1)
        let foreground = Task { await h.engine.sync() }
        await joined.wait()
        await h.client.holdNextSend()
        await h.client.release()
        await h.client.waitUntilHeld()

        h.backgroundTasks.expire(at: 0)
        await letAnyCancelLand()
        await h.client.release()

        let outcome = await foreground.value
        await wake?.value
        #expect(outcome != .failed(.ingest(.unreachable)))
        #expect(h.cursors.load() == Data("2".utf8))
        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount() == 1)
    }

    @Test func aWakeThatExpiresWhileItWaitsCompletesAtOnceAndLeavesTheForegroundSyncRunning() async {
        let joined = Signal()
        let h = makeHarness(onWait: { joined.signal() })
        let calls = Counter()
        await h.client.holdNextSend()
        let foreground = Task { await h.engine.sync() }
        await h.client.waitUntilHeld()
        let wake = h.controller.handleObserverUpdate(error: nil) { calls.increment() }
        await joined.wait()

        h.backgroundTasks.expire(at: 0)
        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount() == 1)
        await letAnyCancelLand()
        await h.client.release()

        let outcome = await foreground.value
        await wake?.value
        #expect(outcome != .failed(.ingest(.unreachable)))
        #expect(h.cursors.load() == Data("1".utf8))
        #expect(await h.client.received.count == 1)
        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount() == 1)
    }

    @Test func aWakeThatExpiresInASharedRunCompletesAtOnceAndTheOtherCallerStillSyncs() async {
        let joined = Signal()
        let h = makeHarness(onWait: { joined.signal() })
        let calls = Counter()
        await h.client.holdNextSend()
        let first = Task { await h.engine.sync() }
        await h.client.waitUntilHeld()
        await h.source.add(1)
        let wake = h.controller.handleObserverUpdate(error: nil) { calls.increment() }
        let foreground = Task { await h.engine.sync() }
        await joined.wait(for: 2)
        await h.client.holdNextSend()
        await h.client.release()
        await h.client.waitUntilHeld()

        h.backgroundTasks.expire(at: 0)
        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount() == 1)
        await letAnyCancelLand()
        await h.client.release()

        _ = await first.value
        let outcome = await foreground.value
        await wake?.value
        #expect(outcome != .failed(.ingest(.unreachable)))
        #expect(h.cursors.load() == Data("2".utf8))
        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount() == 1)
    }

    @Test func backgroundExpirationMidPostCallsCompletionOnceCancelsSyncAndKeepsCursors() async {
        let h = makeHarness()
        await h.client.holdNextSend(ignoreCancellation: true)
        let calls = Counter()

        let wake = h.controller.handleObserverUpdate(error: nil) { calls.increment() }
        await h.client.waitUntilHeld()
        h.backgroundTasks.expire(at: 0)

        // The expiration handler itself must call HealthKit's completion handler
        // immediately, even if the in-flight send has not unwound yet.
        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount(at: 0) == 1)

        await h.client.waitUntilCancelled()
        await h.client.release()
        await wake?.value

        #expect(calls.count == 1)
        #expect(h.backgroundTasks.endCount(at: 0) == 1)
        #expect(h.cursors.load() == nil)
        #expect(h.status.load().lastOutcome == .failed(.ingest(.unreachable)))

        // Next wake retries and succeeds without losing the data.
        let retryCalls = Counter()
        await h.controller.handleObserverUpdate(error: nil) { retryCalls.increment() }?.value
        #expect(retryCalls.count == 1)
        #expect(h.cursors.load() == Data("1".utf8))
    }

    @Test(arguments: [true, false])
    func theCompletionHandlerRunsBeforeTheBackgroundTaskEnds(expires: Bool) async {
        let h = makeHarness()
        await h.client.holdNextSend()
        let tasksEndedAtCompletion = Mutex<Int?>(nil)

        let wake = h.controller.handleObserverUpdate(error: nil) { [tasks = h.backgroundTasks] in
            tasksEndedAtCompletion.withLock { $0 = tasks.endCount() }
        }
        await h.client.waitUntilHeld()
        if expires { h.backgroundTasks.expire() } else { await h.client.release() }
        await wake?.value

        #expect(tasksEndedAtCompletion.withLock { $0 } == 0)
        #expect(h.backgroundTasks.endCount() == 1)
    }

    @Test func protectedDataAvailableRetriesOnlyWhenLastFailureWasHealthLocked() async {
        let lockedStatus = InMemoryStatusStore(SyncStatus(lastSyncedAt: nil, lastOutcome: .failed(.healthLocked)))
        let hLocked = makeHarness(status: lockedStatus)

        await hLocked.controller.handleProtectedDataAvailable()?.value
        #expect(await hLocked.client.received.count == 1)

        let okStatus = InMemoryStatusStore(SyncStatus(lastSyncedAt: nil, lastOutcome: .synced(SyncCounts(firstSync: false))))
        let hOk = makeHarness(status: okStatus)
        #expect(hOk.controller.handleProtectedDataAvailable() == nil)
        #expect(await hOk.client.received.isEmpty)
    }
}
