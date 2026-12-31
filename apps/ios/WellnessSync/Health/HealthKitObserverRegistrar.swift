import HealthKit
import Synchronization

/// Registers a multi-descriptor HKObserverQuery and enables HealthKit
/// background delivery for weight, active energy and steps. Background wakes
/// do not fire in the iOS Simulator (Apple's docs); real-device verification is
/// tracked in wellness#60.
final class HealthKitObserverRegistrar: ObserverRegistrar, Sendable {
    let store: HKHealthStore
    private let activeQuery = Mutex<HKObserverQuery?>(nil)

    init(store: HKHealthStore) {
        self.store = store
    }

    var isHealthDataAvailable: Bool {
        HKHealthStore.isHealthDataAvailable()
    }

    func registerObserver(
        for types: [ObservedHealthType],
        updateHandler: @escaping @Sendable ((any Error)?, @escaping @Sendable () -> Void) -> Void
    ) {
        let descriptors = types.map { HKQueryDescriptor(sampleType: $0.sampleType, predicate: nil) }
        let query = HKObserverQuery(queryDescriptors: descriptors) { _, _, completionHandler, error in
            // HKObserverQueryCompletionHandler lacks NS_SWIFT_SENDABLE in the
            // iOS 27.2 SDK header, although Apple's docs require calling it
            // once async background work completes.
            nonisolated(unsafe) let finish = completionHandler
            updateHandler(error) { finish() }
        }
        let previous = activeQuery.withLock { current -> HKObserverQuery? in
            let old = current
            current = query
            return old
        }
        if let previous {
            store.stop(previous)
        }
        store.execute(query)
    }

    func stopObserver() {
        let previous = activeQuery.withLock { current -> HKObserverQuery? in
            defer { current = nil }
            return current
        }
        if let previous {
            store.stop(previous)
        }
    }

    func enableBackgroundDelivery(
        for type: ObservedHealthType,
        frequency: BackgroundDeliveryFrequency
    ) async throws {
        try await store.enableBackgroundDelivery(for: type.sampleType, frequency: frequency.hkFrequency)
    }
}

private extension ObservedHealthType {
    var sampleType: HKQuantityType {
        switch self {
        case .bodyMass: HKQuantityType(.bodyMass)
        case .activeEnergyBurned: HKQuantityType(.activeEnergyBurned)
        case .stepCount: HKQuantityType(.stepCount)
        }
    }
}

private extension BackgroundDeliveryFrequency {
    var hkFrequency: HKUpdateFrequency {
        switch self {
        case .immediate: .immediate
        case .hourly: .hourly
        }
    }
}
