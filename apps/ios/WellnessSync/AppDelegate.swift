import HealthKit
import Synchronization
import UIKit

/// Wraps UIApplication's background task API so BackgroundDeliveryController
/// can extend background wake time and clean up safely on expiration.
struct UIKitBackgroundTaskAssertion: BackgroundTaskAssertion {
    private struct State {
        var identifier: UIBackgroundTaskIdentifier = .invalid
        var ended = false
    }

    private let application: UIApplication

    @MainActor
    init(application: UIApplication = .shared) {
        self.application = application
    }

    func begin(
        name: String,
        onExpiration: @escaping @Sendable () -> Void
    ) -> @Sendable () -> Void {
        let application = application
        let state = Mutex(State())
        let endTask: @Sendable () -> Void = {
            let current = state.withLock { current -> UIBackgroundTaskIdentifier in
                current.ended = true
                let id = current.identifier
                current.identifier = .invalid
                return id
            }
            if current != .invalid {
                application.endBackgroundTask(current)
            }
        }
        let started = application.beginBackgroundTask(withName: name) {
            onExpiration()
            endTask()
        }
        let shouldEndImmediately = state.withLock { current -> Bool in
            if current.ended {
                return started != .invalid
            }
            current.identifier = started
            return false
        }
        if shouldEndImmediately {
            application.endBackgroundTask(started)
        }
        return endTask
    }
}

/// Shared live dependencies so background wakes (AppDelegate) and the open app
/// (HealthModel) serialize through the same SyncEngine actor.
@MainActor
final class AppContainer {
    static let shared = AppContainer()

    let store: HKHealthStore
    let tokens: KeychainTokenStore
    let accounts: UserDefaultsConnectedAccountStore
    let statusStore: UserDefaultsSyncStatusStore
    let engine: SyncEngine
    let backgroundDelivery: BackgroundDeliveryController
    let authorization: HealthAuthorization
    let web: WebModel
    private(set) lazy var health = HealthModel(
        engine: engine,
        tokens: tokens,
        accounts: accounts,
        statusStore: statusStore,
        authorization: authorization,
        backgroundDelivery: backgroundDelivery,
        page: web,
        server: AppConfig.serverURL,
        offers: UserDefaultsConnectOfferStore(defaults: .standard)
    )

    private init() {
        store = HKHealthStore()
        tokens = KeychainTokenStore()
        accounts = UserDefaultsConnectedAccountStore(defaults: .standard)
        statusStore = UserDefaultsSyncStatusStore(defaults: .standard)
        engine = SyncEngine(
            source: HealthKitWeightSource(store: store),
            dailyTotalsSource: HealthKitDailyTotalsSource(store: store),
            client: URLSessionIngestClient(serverURL: AppConfig.serverURL),
            cursors: UserDefaultsCursorStore(defaults: .standard),
            dailyTotalsCursors: UserDefaultsDailyTotalsCursorStore(defaults: .standard),
            tokens: tokens,
            accounts: accounts,
            status: statusStore,
            onFinish: { outcome in
                Task { @MainActor in AppContainer.shared.syncFinished(outcome) }
            }
        )
        backgroundDelivery = BackgroundDeliveryController(
            registrar: HealthKitObserverRegistrar(store: store),
            backgroundTasks: UIKitBackgroundTaskAssertion(),
            engine: engine,
            statusStore: statusStore,
            authorizationStore: UserDefaultsAuthorizationRecordStore(defaults: .standard)
        )
        authorization = HealthAuthorization(store: store)
        web = WebModel(siteURL: AppConfig.siteURL, serverURL: AppConfig.serverURL)
        web.onSiteMessage = { message in
            Task { await AppContainer.shared.health.received(message) }
        }
    }

    /// Any sync may finish while the app is open, a background wake's too.
    private func syncFinished(_ outcome: SyncOutcome) {
        health.syncFinished()
        if case .synced = outcome { web.tellSiteHealthSynced() }
    }
}

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate {
    // Once Health authorization has been requested, Apple requires observer
    // queries to be executed synchronously inside didFinishLaunchingWithOptions
    // so background wakes find them registered before any scene activates. On a
    // fresh install before authorization, start() waits for HealthModel.connect().
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let backgroundDelivery = AppContainer.shared.backgroundDelivery
        backgroundDelivery.start()
        _ = NotificationCenter.default.addObserver(
            forName: UIApplication.protectedDataDidBecomeAvailableNotification,
            object: nil,
            queue: .main
        ) { _ in
            backgroundDelivery.handleProtectedDataAvailable()
        }
        return true
    }
}
