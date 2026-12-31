import Foundation
import HealthKit

extension HealthSourceError {
    static func classify(_ error: any Error) -> HealthSourceError {
        if let hkError = error as? HKError, hkError.code == .errorDatabaseInaccessible {
            return .locked
        }
        return .unreadable
    }
}

/// Weights from Apple Health through an anchored object query, `limit` at a
/// time. Apple's batch example on HKAnchoredObjectQueryDescriptor continues
/// from each result's `newAnchor`, which is what the engine stores as the
/// cursor. It has no unit test: it needs a Health store, so the Simulator
/// check in apps/ios/README.md drives it.
struct HealthKitWeightSource: WeightSource {
    let store: HKHealthStore

    func weights(after cursor: Data?, limit: Int) async throws(HealthSourceError) -> WeightBatch {
        do {
            let anchor = try cursor.flatMap { try AnchorArchive.unarchive($0) }
            let descriptor = HKAnchoredObjectQueryDescriptor(
                predicates: [.quantitySample(type: HKQuantityType(.bodyMass))],
                anchor: anchor,
                limit: limit
            )
            let result = try await descriptor.result(for: store)
            return WeightBatch(
                samples: result.addedSamples.map(WeightSample.init),
                cursor: try AnchorArchive.archive(result.newAnchor),
                returnedCount: result.addedSamples.count + result.deletedObjects.count
            )
        } catch {
            throw HealthSourceError.classify(error)
        }
    }
}

extension WeightSample {
    init(_ sample: HKQuantitySample) {
        self.init(
            startDate: sample.startDate,
            kilograms: sample.quantity.doubleValue(for: .gramUnit(with: .kilo))
        )
    }
}

/// HKQueryAnchor to and from the bytes the cursor store keeps. Apple: "you can
/// save the most recent anchor and use it the next time your app launches"
/// (HKQueryAnchor conforms to NSSecureCoding).
enum AnchorArchive {
    static func archive(_ anchor: HKQueryAnchor) throws -> Data {
        try NSKeyedArchiver.archivedData(withRootObject: anchor, requiringSecureCoding: true)
    }

    static func unarchive(_ data: Data) throws -> HKQueryAnchor? {
        try NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data)
    }
}
