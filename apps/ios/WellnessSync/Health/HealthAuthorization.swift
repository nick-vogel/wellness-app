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
    /// Throws when Health couldn't say, which is not the same as `notRequested`.
    func access() async throws -> HealthAccess
    func request() async throws
}

struct HealthAuthorization: HealthAuthorizing, Sendable {
    let store: HKHealthStore

    private static var readTypes: Set<HKObjectType> {
        Set(BackgroundDeliveryController.observedTypes.map { HKQuantityType($0.type) })
    }

    func access() async throws -> HealthAccess {
        guard HKHealthStore.isHealthDataAvailable() else { return .unavailable }
        let status = try await store.statusForAuthorizationRequest(toShare: [], read: Self.readTypes)
        return status == .unnecessary ? .requested : .notRequested
    }

    func request() async throws {
        try await store.requestAuthorization(toShare: [], read: Self.readTypes)
    }
}
