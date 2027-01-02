import HealthKit
import OSLog
import Synchronization

struct ObservedTypeRegistration: Equatable, Sendable {
    let type: HKQuantityTypeIdentifier
    let frequency: HKUpdateFrequency
}

protocol ObserverRegistrar: Sendable {
    var isHealthDataAvailable: Bool { get }
    func registerObserver(
        for types: [HKQuantityTypeIdentifier],
        updateHandler: @escaping @Sendable ((any Error)?, @escaping @Sendable () -> Void) -> Void
    )
    func stopObserver()
    func enableBackgroundDelivery(
        for type: HKQuantityTypeIdentifier,
        frequency: HKUpdateFrequency
    ) async throws
}

protocol AuthorizationRecordStore: Sendable {
    func hasRequestedAuthorization() -> Bool
    func markAuthorizationRequested()
}

// Apple: "The UserDefaults class is thread-safe." The SDK does not mark it
// Sendable, so the conformance is asserted here.
struct UserDefaultsAuthorizationRecordStore: AuthorizationRecordStore, @unchecked Sendable {
    let defaults: UserDefaults
    var key = "sync.health.authorizationRequested"

    func hasRequestedAuthorization() -> Bool {
        defaults.bool(forKey: key)
    }

    func markAuthorizationRequested() {
        defaults.set(true, forKey: key)
    }
}

protocol BackgroundTaskAssertion: Sendable {
    /// Begins a named background task and returns a one-shot closure to end it.
    /// `onExpiration` runs if iOS reclaims background execution time.
    func begin(
        name: String,
        onExpiration: @escaping @Sendable () -> Void
    ) -> @Sendable () -> Void
}

/// Calls HealthKit's observer completion handler at most once from any thread,
/// with a `deinit` backstop so a wake can never leave the handler uncalled.
final class OnceCompletion: Sendable {
    private let handler: Mutex<(@Sendable () -> Void)?>

    init(_ handler: @escaping @Sendable () -> Void) {
        self.handler = Mutex(handler)
    }

    func call() {
        let closure = handler.withLock { current -> (@Sendable () -> Void)? in
            defer { current = nil }
            return current
        }
        closure?()
    }

    deinit {
        call()
    }
}

/// Coordinates HealthKit observer query registration, background delivery
/// enablement, exact-once completion handling, background task expiration,
/// and unlock retry after a locked-device failure.
final class BackgroundDeliveryController: Sendable {
    /// iOS caps `stepCount` at `.hourly` transparently (`HKHealthStore.h`).
    /// `activeEnergyBurned` also uses `.hourly` so frequent Apple Watch writes
    /// do not exhaust background wake budgets; `bodyMass` uses `.immediate`.
    static let observedTypes: [ObservedTypeRegistration] = [
        ObservedTypeRegistration(type: .bodyMass, frequency: .immediate),
        ObservedTypeRegistration(type: .activeEnergyBurned, frequency: .hourly),
        ObservedTypeRegistration(type: .stepCount, frequency: .hourly),
    ]

    /// Type and error code only: an error's text could hold a health value.
    private static let log = Logger(
        subsystem: Bundle.main.bundleIdentifier ?? "wellness",
        category: "backgroundDelivery"
    )

    private let registrar: any ObserverRegistrar
    private let backgroundTasks: any BackgroundTaskAssertion
    private let engine: SyncEngine
    private let statusStore: any SyncStatusStore
    private let authorizationStore: any AuthorizationRecordStore
    private let logError: @Sendable (String) -> Void
    private let observerActive = Mutex(false)

    init(
        registrar: any ObserverRegistrar,
        backgroundTasks: any BackgroundTaskAssertion,
        engine: SyncEngine,
        statusStore: any SyncStatusStore,
        authorizationStore: any AuthorizationRecordStore,
        logError: @escaping @Sendable (String) -> Void = { BackgroundDeliveryController.log.error("\($0, privacy: .public)") }
    ) {
        self.registrar = registrar
        self.backgroundTasks = backgroundTasks
        self.engine = engine
        self.statusStore = statusStore
        self.authorizationStore = authorizationStore
        self.logError = logError
    }

    /// Registers the observer query synchronously on launch once Health
    /// authorization has been requested (Apple requires authorization before
    /// executing queries, `HKHealthStore.h`, and launch registration for
    /// background delivery wakes). Idempotent across repeated calls.
    @discardableResult
    func start() -> Task<Void, Never>? {
        guard registrar.isHealthDataAvailable, authorizationStore.hasRequestedAuthorization() else {
            return nil
        }
        let didRegister = observerActive.withLock { active -> Bool in
            if active { return false }
            registerLiveObserver()
            active = true
            return true
        }
        guard didRegister else { return nil }

        return Task { [weak self] in
            await self?.enableDelivery()
        }
    }

    /// Records that Health authorization has been requested, stops any prior
    /// observer query so two queries can never run at once, executes a fresh
    /// observer query, and enables background delivery for all three types.
    func activateAfterAuthorization() async {
        guard registrar.isHealthDataAvailable else { return }
        authorizationStore.markAuthorizationRequested()
        observerActive.withLock { active in
            if active {
                registrar.stopObserver()
            }
            registerLiveObserver()
            active = true
        }
        await enableDelivery()
    }

    /// Starts background delivery if HealthKit already has authorization but
    /// launch registration has not run yet, without churning an active query.
    func ensureStartedIfAuthorized() async {
        guard registrar.isHealthDataAvailable else { return }
        authorizationStore.markAuthorizationRequested()
        await start()?.value
    }

    func enableDelivery() async {
        for registration in Self.observedTypes {
            do {
                try await registrar.enableBackgroundDelivery(
                    for: registration.type,
                    frequency: registration.frequency
                )
            } catch {
                logError("Background delivery of \(registration.type.rawValue) was not enabled, error \((error as NSError).code)")
            }
        }
    }

    private func registerLiveObserver() {
        registrar.registerObserver(for: Self.observedTypes.map(\.type)) { [weak self] error, completion in
            guard let self else {
                completion()
                return
            }
            self.handleObserverUpdate(error: error, completion: completion)
        }
    }

    @discardableResult
    func handleObserverUpdate(
        error: (any Error)?,
        completion: @escaping @Sendable () -> Void
    ) -> Task<Void, Never>? {
        let once = OnceCompletion(completion)
        if let error {
            logError("The Health observer query failed, error \((error as NSError).code)")
            once.call()
            return nil
        }

        return syncWithBackgroundTime(name: "WellnessSync.backgroundDelivery", onEnd: once.call)
    }

    /// Retries once the device unlocks if the last recorded sync failed because
    /// HealthKit's database was locked.
    @discardableResult
    func handleProtectedDataAvailable() -> Task<Void, Never>? {
        guard statusStore.load().lastOutcome == .failed(.healthLocked) else { return nil }
        return syncWithBackgroundTime(name: "WellnessSync.protectedDataAvailable")
    }

    /// Asks for time to finish if the member leaves the app mid-sync. Suspended
    /// instead, the sync would sit unfinished, and the next open would wait on it.
    @discardableResult
    func syncOnOpen() -> Task<Void, Never> {
        syncWithBackgroundTime(name: "WellnessSync.open")
    }

    /// `onEnd` runs before the background task ends, because iOS may suspend the
    /// app after that. It can run twice: when the time runs out and when the sync ends.
    private func syncWithBackgroundTime(
        name: String,
        onEnd: @escaping @Sendable () -> Void = {}
    ) -> Task<Void, Never> {
        let sync = Mutex<(task: Task<Void, Never>?, expired: Bool)>((nil, false))
        let endTaskRef = Mutex<(@Sendable () -> Void)?>(nil)

        let endBackgroundTask = backgroundTasks.begin(name: name) {
            let task = sync.withLock { current -> Task<Void, Never>? in
                current.expired = true
                return current.task
            }
            task?.cancel()
            onEnd()
            endTaskRef.withLock { $0 }?()
        }
        endTaskRef.withLock { $0 = endBackgroundTask }

        let task = Task { [engine] in
            defer {
                onEnd()
                endBackgroundTask()
            }
            guard !Task.isCancelled else { return }
            _ = await engine.sync()
        }
        let alreadyExpired = sync.withLock { current -> Bool in
            current.task = task
            return current.expired
        }
        if alreadyExpired {
            task.cancel()
        }
        return task
    }
}
