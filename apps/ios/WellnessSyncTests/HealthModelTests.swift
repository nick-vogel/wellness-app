import Foundation
import Synchronization
import Testing
@testable import WellnessSync

// How the app connects to Apple Health and when it offers to, against fakes of
// the token store, Health authorization, the signed-in page and the sync
// (wellness#58, wellness#59, wellness#115). The SwiftUI layout around it has no
// unit test; the Simulator check sees it.
@MainActor
@Suite(.serialized)
struct HealthModelTests {
    let tokens: InMemoryTokenStore
    let client: FakeIngestClient
    let status: InMemoryStatusStore
    let authorization: FakeHealthAuthorization
    let authorizationStore: InMemoryAuthorizationRecordStore
    let registrar: FakeObserverRegistrar
    let backgroundTasks: FakeBackgroundTaskAssertion
    let backgroundDelivery: BackgroundDeliveryController
    let engine: SyncEngine
    let issuer: FakeTokenIssuer
    let offers: InMemoryConnectOfferStore
    let model: HealthModel

    init(
        tokens: InMemoryTokenStore = InMemoryTokenStore(nil),
        samples: Int = 0,
        healthAccess: HealthAccess = .notRequested,
        afterRequest: HealthAccess = .requested,
        authorizationRecorded: Bool = false
    ) {
        self.tokens = tokens
        client = FakeIngestClient()
        status = InMemoryStatusStore()
        authorization = FakeHealthAuthorization(initial: healthAccess, afterRequest: afterRequest)
        authorizationStore = InMemoryAuthorizationRecordStore(requested: authorizationRecorded)
        registrar = FakeObserverRegistrar()
        backgroundTasks = FakeBackgroundTaskAssertion()
        engine = SyncEngine(
            source: FakeWeightSource(count: samples),
            dailyTotalsSource: FakeDailyTotalsSource(),
            client: client,
            cursors: InMemoryCursorStore(),
            dailyTotalsCursors: InMemoryDailyTotalsCursorStore(),
            tokens: tokens,
            status: status,
            clock: FixedSyncClock()
        )
        backgroundDelivery = BackgroundDeliveryController(
            registrar: registrar,
            backgroundTasks: backgroundTasks,
            trigger: engine,
            statusStore: status,
            authorizationStore: authorizationStore
        )
        issuer = FakeTokenIssuer()
        offers = InMemoryConnectOfferStore()
        model = HealthModel(
            engine: engine,
            tokens: tokens,
            statusStore: status,
            authorization: authorization,
            backgroundDelivery: backgroundDelivery,
            issuer: issuer,
            offers: offers
        )
    }

    private static let today = URL(string: "https://health.example.org/")!
    private static let login = URL(string: "https://health.example.org/login")!
    private static let refused = SyncStatus(lastSyncedAt: nil, lastOutcome: .failed(.ingest(.tokenRefused)))

    private static func connected(samples: Int = 0) -> HealthModelTests {
        HealthModelTests(tokens: InMemoryTokenStore(), samples: samples, healthAccess: .requested)
    }

    @Test func connectingMakesATokenSavesItAsksForHealthAndSyncs() async throws {
        let fresh = HealthModelTests(samples: 2)

        await fresh.model.connect()

        #expect(try fresh.tokens.read() == fresh.issuer.issued.first)
        #expect(fresh.issuer.issued.count == 1)
        #expect(fresh.authorization.requestCount == 1)
        #expect(await fresh.client.sentSamples.count == 2)
        #expect(fresh.model.isConnected)
        #expect(fresh.model.outcomeLine == "2 new weights sent.")
    }

    @Test(arguments: [
        (TokenIssueError.signedOut, "Sign in to Wellness first, then connect Apple Health."),
        (.unreachable, "Couldn't reach Wellness. Check your connection and try again."),
        (.unexpected, "Wellness couldn't connect Apple Health. Try again in a minute."),
    ])
    func aTokenThatCouldNotBeMadeSaysWhyAndDoesNotAskForHealth(failure: TokenIssueError, message: String) async {
        issuer.failure = failure

        await model.connect()

        #expect(model.error == message)
        #expect(!model.isConnected)
        #expect(authorization.requestCount == 0)
    }

    @Test func aTokenTheKeychainWouldNotSaveLeavesTheAppDisconnected() async {
        let failing = HealthModelTests(tokens: InMemoryTokenStore(nil, saveFails: true))

        await failing.model.connect()

        #expect(!failing.model.isConnected)
        #expect(failing.model.error != nil)
    }

    @Test func aTokenFromBeforeTheUpdateKeepsSyncingWithNoSetup() async throws {
        let updated = Self.connected(samples: 1)

        await updated.model.opened()
        updated.model.offerIfNeeded(on: Self.today)

        #expect(await updated.client.sentSamples.count == 1)
        #expect(updated.issuer.issued.isEmpty)
        #expect(!updated.model.isPresented)
    }

    @Test func openingTheAppSyncsWithBackgroundTimeToFinish() async {
        let ready = Self.connected(samples: 1)

        await ready.model.opened()

        #expect(await ready.client.received.count == 1)
        #expect(ready.backgroundTasks.beginCount == 1)
        #expect(ready.backgroundTasks.endCount() == 1)
        #expect(!ready.model.isSyncing)
    }

    @Test func openingTheAppBeforeConnectingDoesNotSync() async {
        await model.opened()

        #expect(await client.received.isEmpty)
        #expect(status.load().lastOutcome == nil)
    }

    @Test func aSignedInMemberWhoIsNotConnectedIsOfferedTheConnection() async {
        await model.opened()

        model.offerIfNeeded(on: Self.login)
        #expect(!model.isPresented)

        model.offerIfNeeded(on: Self.today)
        #expect(model.isPresented)
    }

    @Test func nothingIsOfferedBeforeTheSavedConnectionWasRead() {
        model.offerIfNeeded(on: Self.today)

        #expect(!model.isPresented)
    }

    @Test func anUnreadableKeychainIsNotTakenForAMissingConnection() async {
        let locked = Self.connected()
        locked.tokens.failReads(true)

        await locked.model.opened()
        locked.model.offerIfNeeded(on: Self.today)

        #expect(!locked.model.isPresented)
        #expect(locked.model.error == HealthModel.connectionUnreadable)
    }

    @Test func notNowIsRememberedUntilTheMemberConnects() async {
        await model.opened()
        model.offerIfNeeded(on: Self.today)

        model.isPresented = false
        model.dismissed()
        model.offerIfNeeded(on: Self.today)
        #expect(!model.isPresented)

        await model.connect()
        #expect(!offers.isDeclined())
    }

    @Test func aRefusedTokenIsReplacedOnlyWhenTheMemberConnectsAgain() async throws {
        let refused = Self.connected(samples: 1)
        refused.status.save(Self.refused)

        await refused.model.opened()
        refused.model.offerIfNeeded(on: Self.today)
        #expect(refused.model.isPresented)
        #expect(refused.issuer.issued.isEmpty)

        await refused.model.connect()
        #expect(try refused.tokens.read() == refused.issuer.issued.first)
        #expect(refused.authorization.requestCount == 0)
        #expect(await refused.client.sentSamples.count == 1)
        #expect(refused.model.isConnected)
    }

    @Test func disconnectingOnTheAccountPageForgetsTheTokenAndStopsOffering() async throws {
        let ready = Self.connected()
        await ready.model.opened()

        await ready.model.received(.healthDisconnected)
        ready.model.offerIfNeeded(on: Self.today)

        #expect(try ready.tokens.read() == nil)
        #expect(ready.model.canConnect)
        #expect(!ready.model.isPresented)

        await ready.model.received(.openHealth)
        #expect(ready.model.isPresented)
    }

    @Test func aRefreshThatReadBeforeConnectingDoesNotHideTheNewToken() async {
        let held = tokens.holdNextRead()
        let refreshing = Task { await model.refresh() }
        await held.started()

        await model.connect()
        held.release()
        await refreshing.value

        #expect(model.isConnected)
    }

    @Test func aReadErrorFromBeforeConnectingDoesNotReportTheNewTokenUnreadable() async {
        tokens.failReads(true)
        let held = tokens.holdNextRead()
        let refreshing = Task { await model.refresh() }
        await held.started()

        tokens.failReads(false)
        await model.connect()
        held.release()
        await refreshing.value

        #expect(model.isConnected)
        #expect(model.error == nil)
    }

    // wellness#100
    @Test func aWakeFromBeforeConnectingLeavesNoStaleLineOnceConnected() async {
        _ = await engine.sync()
        await model.refresh()
        #expect(model.outcomeLine == "Connect Apple Health first.")

        try? tokens.save(InMemoryTokenStore.wellFormed)
        await model.refresh()

        #expect(model.outcomeLine == nil)
    }

    @Test func connectingRegistersObserverAndEnablesDeliveryAfterAuthorizationOnFreshInstall() async {
        let fresh = HealthModelTests(tokens: InMemoryTokenStore(), samples: 1, healthAccess: .notRequested)

        // Simulate AppDelegate.didFinishLaunchingWithOptions on a fresh install
        // before authorization has ever been requested.
        await fresh.backgroundDelivery.start()?.value
        #expect(fresh.registrar.liveObserverCount == 0)
        #expect(fresh.registrar.enableCalls.isEmpty)

        await fresh.model.connect()

        #expect(fresh.model.healthAccess == .requested)
        #expect(fresh.authorization.requestCount == 1)
        #expect(fresh.authorizationStore.hasRequestedAuthorization())
        #expect(fresh.registrar.liveObserverCount == 1)
        #expect(fresh.registrar.registeredTypes == [[.bodyMass, .activeEnergyBurned, .stepCount]])
        #expect(fresh.registrar.enableCalls == [
            .init(type: .bodyMass, frequency: .immediate),
            .init(type: .activeEnergyBurned, frequency: .hourly),
            .init(type: .stepCount, frequency: .hourly),
        ])

        // A wake delivered in the same process runs sync and completes once.
        let wakeFinished = Mutex<(count: Int, waiter: CheckedContinuation<Void, Never>?)>((0, nil))
        await withCheckedContinuation { continuation in
            wakeFinished.withLock { $0.waiter = continuation }
            fresh.registrar.simulateWake {
                let waiter = wakeFinished.withLock { state -> CheckedContinuation<Void, Never>? in
                    state.count += 1
                    defer { state.waiter = nil }
                    return state.waiter
                }
                waiter?.resume()
            }
        }
        #expect(wakeFinished.withLock(\.count) == 1)
        #expect(await fresh.client.received.count == 2)
    }

    @Test func refreshStartsBackgroundDeliveryWhenAlreadyAuthorizedWithoutDuplicatingALiveObserver() async {
        let ready = HealthModelTests(tokens: InMemoryTokenStore(), healthAccess: .requested, authorizationRecorded: false)

        await ready.model.refresh()
        #expect(ready.registrar.liveObserverCount == 1)
        #expect(ready.authorizationStore.hasRequestedAuthorization())

        await ready.model.refresh()
        #expect(ready.registrar.liveObserverCount == 1)
        #expect(ready.registrar.registeredTypes.count == 1)
    }
}
