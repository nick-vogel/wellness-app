import HealthKit

/// What the app can say about its Health access. Apple never tells an app
/// whether reading was allowed, only whether the permission sheet would still
/// be shown (HKHealthStore.statusForAuthorizationRequest).
enum HealthAccess: Equatable, Sendable {
    case unavailable
    case notRequested
    case requested
}

protocol HealthAuthorizing: Sendable {
    func access() async -> HealthAccess
    func request() async throws
}

struct HealthAuthorization: HealthAuthorizing, Sendable {
    let store: HKHealthStore

    private static var readTypes: Set<HKObjectType> {
        [HKQuantityType(.bodyMass), HKQuantityType(.activeEnergyBurned), HKQuantityType(.stepCount)]
    }

    func access() async -> HealthAccess {
        guard HKHealthStore.isHealthDataAvailable() else { return .unavailable }
        let status = try? await store.statusForAuthorizationRequest(toShare: [], read: Self.readTypes)
        return status == .unnecessary ? .requested : .notRequested
    }

    func request() async throws {
        try await store.requestAuthorization(toShare: [], read: Self.readTypes)
    }
}
