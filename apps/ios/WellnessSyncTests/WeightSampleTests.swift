import Foundation
import HealthKit
import Testing
@testable import WellnessSync

// HealthKit to WeightSample: the contract asks for kilograms read with
// HKUnit.gramUnit(with: .kilo) and the sample's startDate as recordedAt.
struct WeightSampleTests {
    @Test func aPoundSampleMapsToKilogramsAndKeepsItsStartDate() {
        let start = Date(timeIntervalSince1970: 1_798_095_731)
        let sample = HKQuantitySample(
            type: HKQuantityType(.bodyMass),
            quantity: HKQuantity(unit: .pound(), doubleValue: 180),
            start: start,
            end: start
        )

        let weight = WeightSample(sample)

        #expect(abs(weight.kilograms - 81.6466) < 1e-4)
        #expect(weight.startDate == start)
    }
}
