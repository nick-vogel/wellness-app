import Foundation

/// One weight reading from Apple Health, as the sync sends it.
struct WeightSample: Equatable, Sendable {
    let startDate: Date
    let kilograms: Double
}
