import Foundation
import HealthKit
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
    let accounts: InMemoryConnectedAccountStore
    let source: FakeWeightSource
    let cursors = InMemoryCursorStore()
    let dailyTotalsCursors = InMemoryDailyTotalsCursorStore()
    let authorization: FakeHealthAuthorization
    let authorizationStore: InMemoryAuthorizationRecordStore
    let registrar: FakeObserverRegistrar
    let backgroundTasks: FakeBackgroundTaskAssertion
    let backgroundDelivery: BackgroundDeliveryController
    let engine: SyncEngine
    let joined = Signal()
    let page: FakeSignedInPage
    let offers: InMemoryConnectOfferStore
    let model: HealthModel

    init(
        tokens: InMemoryTokenStore = InMemoryTokenStore(nil),
        samples: Int = 0,
        account: ConnectedAccount? = nil,
        status: SyncStatus = SyncStatus(),
        healthAccess: HealthAccess = .notRequested,
        afterRequest: HealthAccess = .requested
    ) {
        self.tokens = tokens
        client = FakeIngestClient()
        source = FakeWeightSource(count: samples)
        self.status = InMemoryStatusStore(status)
        accounts = InMemoryConnectedAccountStore(account)
        authorization = FakeHealthAuthorization(initial: healthAccess, afterRequest: afterRequest)
        authorizationStore = InMemoryAuthorizationRecordStore()
        registrar = FakeObserverRegistrar()
        backgroundTasks = FakeBackgroundTaskAssertion()
        engine = SyncEngine(
            source: source,
            dailyTotalsSource: FakeDailyTotalsSource(),
            client: client,
            cursors: cursors,
            dailyTotalsCursors: dailyTotalsCursors,
            tokens: tokens,
            accounts: accounts,
            status: self.status,
            clock: FixedSyncClock(),
            onWait: { [joined] in joined.signal() }
        )
        backgroundDelivery = BackgroundDeliveryController(
            registrar: registrar,
            backgroundTasks: backgroundTasks,
            engine: engine,
            statusStore: self.status,
            authorizationStore: authorizationStore
        )
        page = FakeSignedInPage()
        offers = InMemoryConnectOfferStore()
        model = HealthModel(
            engine: engine,
            tokens: tokens,
            accounts: accounts,
            statusStore: self.status,
            authorization: authorization,
            backgroundDelivery: backgroundDelivery,
            page: page,
            server: Self.server,
            offers: offers
        )
    }

    private static let today = URL(string: "https://health.example.org/")!
    private static let login = URL(string: "https://health.example.org/login")!
    private static let server = URL(string: "https://health.example.org")!
    private static let refused = SyncStatus(lastSyncedAt: nil, lastOutcome: .failed(.ingest(.tokenRefused)))

    private static func connected(samples: Int = 0) -> HealthModelTests {
        HealthModelTests(tokens: InMemoryTokenStore(), samples: samples, healthAccess: .requested)
    }

    @Test func connectingMakesATokenSavesItAsksForHealthAndSyncs() async throws {
        let fresh = HealthModelTests(samples: 2)

        await fresh.model.connect()

        #expect(try fresh.tokens.read() == fresh.page.issued.first)
        #expect(fresh.page.issued.count == 1)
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
        page.failure = failure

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
        #expect(updated.page.issued.isEmpty)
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

    @Test func closingTheScreenBeforeTheConnectionCouldBeReadIsNotANotNow() async {
        let ready = Self.connected()
        ready.tokens.failReads(true)
        await ready.model.opened()
        await ready.model.received(.openHealth)
        ready.model.isPresented = false
        ready.model.dismissed()

        ready.tokens.failReads(false)
        ready.status.save(Self.refused)
        await ready.model.refresh()
        ready.model.offerIfNeeded(on: Self.today)

        #expect(ready.model.isPresented)
    }

    // A subclass, because Health in the Simulator doesn't fail this check on request.
    private final class UncheckableHealthStore: HKHealthStore, @unchecked Sendable {
        override func getRequestStatusForAuthorization(
            toShare typesToShare: Set<HKSampleType>,
            read typesToRead: Set<HKObjectType>,
            completion: @escaping @Sendable (HKAuthorizationRequestStatus, (any Error)?) -> Void
        ) {
            completion(.unknown, HKError(.errorDatabaseInaccessible))
        }
    }

    @Test func aHealthCheckThatFailsIsNotTakenForAMissingConnection() async {
        let ready = Self.connected()
        let model = HealthModel(
            engine: ready.engine,
            tokens: ready.tokens,
            accounts: ready.accounts,
            statusStore: ready.status,
            authorization: HealthAuthorization(store: UncheckableHealthStore()),
            backgroundDelivery: ready.backgroundDelivery,
            page: ready.page,
            server: Self.server,
            offers: ready.offers
        )

        await model.opened()
        model.offerIfNeeded(on: Self.today)
        #expect(!model.isPresented)
        #expect(model.error == "Wellness couldn't check its Apple Health access. Try again.")

        model.dismissed()
        #expect(!ready.offers.isDeclined())
    }

    enum ConnectionCheck { case keychain, health }

    private func fail(_ check: ConnectionCheck, _ fails: Bool) {
        switch check {
        case .keychain: tokens.failReads(fails)
        case .health: authorization.failAccess(fails)
        }
    }

    @Test(arguments: [ConnectionCheck.keychain, .health])
    func aCheckThatFailsAfterAnEarlierOneWorkedOffersNothingAndSavesNoNotNow(check: ConnectionCheck) async {
        let refused = Self.connected()
        await refused.model.refresh()
        refused.status.save(Self.refused)

        refused.fail(check, true)
        await refused.model.refresh()
        refused.model.offerIfNeeded(on: Self.today)
        #expect(!refused.model.isPresented)
        await refused.model.received(.openHealth)
        refused.model.isPresented = false
        refused.model.dismissed()

        refused.fail(check, false)
        await refused.model.refresh()
        refused.model.offerIfNeeded(on: Self.today)
        #expect(refused.model.isPresented)
    }

    @Test func anOlderRefreshWhoseKeychainReadFailsLeavesTheResultOfANewerOne() async {
        let ready = Self.connected()
        ready.tokens.failReads(true)
        let held = ready.tokens.holdNextRead()
        let older = Task { await ready.model.refresh() }
        await held.started()

        ready.tokens.failReads(false)
        await ready.model.refresh()
        held.release()
        await older.value

        #expect(ready.model.error == nil)
    }

    @Test func anOlderRefreshWhoseHealthCheckFailsLeavesTheResultOfANewerOne() async {
        let ready = Self.connected()
        ready.authorization.failAccess(true)
        let held = ready.authorization.holdNextAccess()
        let older = Task { await ready.model.refresh() }
        await held.started.wait()

        ready.authorization.failAccess(false)
        await ready.model.refresh()
        held.released.signal()
        await older.value

        #expect(ready.model.error == nil)
    }

    @Test func openingStillSyncsWhenOnlyTheNewerHealthCheckFails() async {
        let ready = Self.connected(samples: 1)
        let held = ready.authorization.holdNextAccess()
        let older = Task { await ready.model.opened() }
        await held.started.wait()

        ready.authorization.failAccess(true)
        await ready.model.opened()
        held.released.signal()
        await older.value

        #expect(ready.model.isConnected)
        #expect(ready.model.error == nil)
        #expect(await ready.client.sentSamples.count == 1)
    }

    @Test func openingStillOffersToConnectWhenOnlyTheNewerHealthCheckFails() async {
        let fresh = HealthModelTests()
        let held = fresh.authorization.holdNextAccess()
        let older = Task {
            await fresh.model.opened()
            fresh.model.offerIfNeeded(on: Self.today)
        }
        await held.started.wait()

        fresh.authorization.failAccess(true)
        await fresh.model.opened()
        fresh.model.offerIfNeeded(on: Self.today)
        #expect(!fresh.model.isPresented)

        held.released.signal()
        await older.value

        #expect(fresh.model.error == nil)
        #expect(fresh.model.isPresented)
    }

    @Test(arguments: [ConnectionCheck.keychain, .health], [true, false])
    func connectingByHandAfterAFailedCheckStillOffersAReconnectOnceRefused(
        check: ConnectionCheck, firstCheckWorked: Bool
    ) async {
        let member = HealthModelTests(samples: 1, healthAccess: .requested)
        if firstCheckWorked { await member.model.refresh() }
        member.fail(check, true)
        await member.model.refresh()
        member.fail(check, false)

        await member.model.received(.openHealth)
        await member.model.connect()
        member.model.isPresented = false
        member.model.dismissed()
        #expect(member.model.isConnected)

        await member.client.reply(FakeIngestClient.refuse(.tokenRefused))
        _ = await member.engine.sync()
        member.model.syncFinished()
        member.model.offerIfNeeded(on: Self.today)
        #expect(member.model.isPresented)
    }

    @Test(arguments: [TokenIssueError.unreachable, nil])
    func aFailedConnectAfterAFailedCheckStillSavesNoNotNow(tokenFailure: TokenIssueError?) async {
        let member = HealthModelTests(afterRequest: .notRequested)
        member.page.failure = tokenFailure
        member.fail(.health, true)
        await member.model.refresh()
        member.fail(.health, false)

        await member.model.received(.openHealth)
        await member.model.connect()
        member.model.isPresented = false
        member.model.dismissed()

        #expect(!member.model.isConnected)
        #expect(!member.offers.isDeclined())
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
        #expect(refused.page.issued.isEmpty)

        await refused.model.connect()
        #expect(try refused.tokens.read() == refused.page.issued.first)
        #expect(refused.authorization.requestCount == 0)
        #expect(await refused.client.sentSamples.count == 1)
        #expect(refused.model.isConnected)
    }

    @Test func connectingWhileASyncWithTheOldTokenRunsSyncsAgainWithTheNewOne() async {
        let refused = Self.connected(samples: 1)
        refused.status.save(Self.refused)
        await refused.model.refresh()
        await refused.client.holdNextSend()
        await refused.client.reply(FakeIngestClient.refuse(.tokenRefused))
        let wake = refused.backgroundDelivery.handleObserverUpdate(error: nil) {}
        await refused.client.waitUntilHeld()

        let connecting = Task { await refused.model.connect() }
        await refused.joined.wait()
        await refused.client.release()
        await wake?.value
        await connecting.value

        #expect(await refused.client.tokens == [InMemoryTokenStore.wellFormed] + refused.page.issued)
        #expect(refused.model.isConnected)
        #expect(refused.model.outcomeLine == "1 new weight sent.")
    }

    @Test func aRefusalOfTheReplacedTokenNeverShowsAsDisconnected() async {
        let refused = Self.connected(samples: 1)
        refused.status.save(Self.refused)
        await refused.model.refresh()
        await refused.client.holdNextSend()
        await refused.client.reply(FakeIngestClient.refuse(.tokenRefused))
        let wake = refused.backgroundDelivery.handleObserverUpdate(error: nil) {}
        await refused.client.waitUntilHeld()

        let connecting = Task { await refused.model.connect() }
        await refused.joined.wait()
        await refused.client.holdNextSend()
        await refused.client.release()
        await wake?.value
        await refused.client.waitUntilHeld()
        refused.model.syncFinished()
        #expect(refused.model.isConnected)
        #expect(refused.model.outcomeLine == nil)

        await refused.client.release()
        await connecting.value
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

    @Test func aTokenTheKeychainWouldNotRemoveStillReadsAsDisconnected() async {
        let ready = HealthModelTests(tokens: InMemoryTokenStore(removeFails: true), healthAccess: .requested)
        await ready.model.opened()

        await ready.model.received(.healthDisconnected)
        ready.model.offerIfNeeded(on: Self.today)

        #expect(!ready.model.isConnected)
        #expect(!ready.model.isPresented)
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
        let ready = HealthModelTests(tokens: InMemoryTokenStore(), healthAccess: .requested)

        await ready.model.refresh()
        #expect(ready.registrar.liveObserverCount == 1)
        #expect(ready.authorizationStore.hasRequestedAuthorization())

        await ready.model.refresh()
        #expect(ready.registrar.liveObserverCount == 1)
        #expect(ready.registrar.registeredTypes.count == 1)
    }
}
