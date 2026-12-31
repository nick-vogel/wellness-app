import Foundation
import Synchronization
@testable import WellnessSync

/// An in-memory Apple Health: an ordered list of weights and deletions whose
/// cursor is the index of the next unread entry, encoded as bytes like a real
/// archived anchor. A deletion counts toward a read's limit and moves the
/// cursor, as HealthKit's deleted objects do, but carries no weight.
actor FakeWeightSource: WeightSource {
    private enum Entry {
        case weight(WeightSample)
        case deletion
    }

    private var entries: [Entry] = []
    private(set) var reads = 0
    private var failure: WeightSourceError?
    private var readable = true

    init(count: Int = 0) {
        entries = Self.weights(from: 0, count: count)
    }

    var samples: [WeightSample] {
        entries.compactMap { if case .weight(let sample) = $0 { sample } else { nil } }
    }

    /// Appends `count` weights, one minute apart, after the existing ones.
    func add(_ count: Int) {
        entries += Self.weights(from: samples.count, count: count)
    }

    private static func weights(from start: Int, count: Int) -> [Entry] {
        (start..<start + count).map {
            .weight(WeightSample(startDate: Date(timeIntervalSince1970: 1_798_000_000 + Double($0) * 60), kilograms: 80))
        }
    }

    func addDeletions(_ count: Int) {
        entries += Array(repeating: .deletion, count: count)
    }

    func failReads(with error: WeightSourceError?) {
        failure = error
    }

    /// While read access is off, a read returns nothing, and its cursor points
    /// past every entry the app could not see. Apple does not say what
    /// `newAnchor` is when reading is not allowed, so this is the worst case:
    /// a store that kept that cursor would never send those weights.
    func setReadable(_ allowed: Bool) {
        readable = allowed
    }

    func weights(after cursor: Data?, limit: Int) async throws(WeightSourceError) -> WeightBatch {
        reads += 1
        if let failure { throw failure }
        guard readable else {
            return WeightBatch(samples: [], cursor: Data(String(entries.count).utf8), returnedCount: 0)
        }
        let from = cursor.flatMap { Int(String(decoding: $0, as: UTF8.self)) } ?? 0
        let page = entries[from..<min(from + limit, entries.count)]
        let weights = page.compactMap { if case .weight(let sample) = $0 { sample } else { nil } }
        return WeightBatch(samples: weights, cursor: Data(String(from + page.count).utf8), returnedCount: page.count)
    }
}

/// An in-memory daily-totals source filtered independently by each metric's
/// requested `[start, end]` window.
actor FakeDailyTotalsSource: DailyTotalsSource {
    struct Query: Equatable, Sendable {
        let activeEnergyStart: Date
        let stepsStart: Date
        let end: Date
        let timeZone: TimeZone
    }

    private var entries: [DailyTotal]
    private var preWindowSpillover: [DailyTotal] = []
    private(set) var queries: [Query] = []
    private var failure: HealthSourceError?
    private var activeEnergyReadable = true
    private var stepsReadable = true

    init(totals: [DailyTotal] = []) {
        entries = totals.sorted { $0.dayStart < $1.dayStart }
    }

    var reads: Int { queries.count }

    func setTotals(_ totals: [DailyTotal]) {
        entries = totals.sorted { $0.dayStart < $1.dayStart }
    }

    /// Simulates HealthKit's `options: []` overlap returning a fragment bucket
    /// for a day before the requested window start.
    func setPreWindowSpillover(_ totals: [DailyTotal]) {
        preWindowSpillover = totals
    }

    func failReads(with error: HealthSourceError?) {
        failure = error
    }

    func setReadable(_ allowed: Bool) {
        activeEnergyReadable = allowed
        stepsReadable = allowed
    }

    func setReadable(activeEnergy: Bool, steps: Bool) {
        activeEnergyReadable = activeEnergy
        stepsReadable = steps
    }

    func dailyTotals(
        activeEnergyFrom activeEnergyStart: Date,
        stepsFrom stepsStart: Date,
        through end: Date,
        timeZone: TimeZone
    ) async throws(HealthSourceError) -> [DailyTotal] {
        queries.append(Query(
            activeEnergyStart: activeEnergyStart,
            stepsStart: stepsStart,
            end: end,
            timeZone: timeZone
        ))
        if let failure { throw failure }
        let inWindow = entries.compactMap { entry -> DailyTotal? in
            guard entry.dayStart <= end else { return nil }
            let energy = (activeEnergyReadable && entry.dayStart >= activeEnergyStart) ? entry.activeEnergyKcal : nil
            let steps = (stepsReadable && entry.dayStart >= stepsStart) ? entry.steps : nil
            guard energy != nil || steps != nil else { return nil }
            return DailyTotal(dayStart: entry.dayStart, activeEnergyKcal: energy, steps: steps)
        }
        return (preWindowSpillover + inWindow).sorted { $0.dayStart < $1.dayStart }
    }
}

/// A scripted ingest. It records every payload, answers each with the next
/// scripted reply, and accepts everything once the script runs out.
actor FakeIngestClient: IngestClient {
    typealias Reply = @Sendable (IngestPayload) -> Result<IngestSummary, IngestError>

    private(set) var received: [IngestPayload] = []
    private var script: [Reply] = []
    private var held: CheckedContinuation<Void, any Error>?
    private var holdStarted: CheckedContinuation<Void, Never>?
    private var cancelObserved: CheckedContinuation<Void, Never>?
    private var holdNext = false
    private var holdIgnoresCancellation = false
    private var holdCancelled = false
    private var isHolding = false

    static let syncedAt = Date(timeIntervalSince1970: 1_798_124_645)

    static let accept: Reply = { payload in
        .success(IngestSummary(
            syncedAt: syncedAt,
            received: payload.weights.count, created: payload.weights.count,
            updated: 0, unchanged: 0, deleted: 0, rejected: 0,
            dailyTotalsReceived: payload.dailyTotals.count,
            dailyTotalsCreated: payload.dailyTotals.count,
            dailyTotalsUpdated: 0, dailyTotalsUnchanged: 0, dailyTotalsRejected: 0
        ))
    }

    static func refuse(_ error: IngestError) -> Reply {
        { _ in .failure(error) }
    }

    func reply(_ replies: Reply...) {
        script += replies
    }

    /// The next send waits until `release()` or (unless `ignoreCancellation`
    /// is true) task cancellation.
    func holdNextSend(ignoreCancellation: Bool = false) {
        holdNext = true
        holdIgnoresCancellation = ignoreCancellation
        holdCancelled = false
    }

    func waitUntilHeld() async {
        if isHolding { return }
        await withCheckedContinuation { holdStarted = $0 }
    }

    func waitUntilCancelled() async {
        if holdCancelled { return }
        await withCheckedContinuation { cancelObserved = $0 }
    }

    func release() {
        isHolding = false
        held?.resume()
        held = nil
    }

    private func cancelHold() {
        holdCancelled = true
        cancelObserved?.resume()
        cancelObserved = nil
        guard !holdIgnoresCancellation else { return }
        isHolding = false
        held?.resume(throwing: CancellationError())
        held = nil
    }

    var sentSamples: [IngestPayload.Weight] {
        received.flatMap(\.weights)
    }

    var sentDailyTotals: [IngestPayload.DailyTotalItem] {
        received.flatMap(\.dailyTotals)
    }

    private func waitForHold() async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            if !holdIgnoresCancellation && (holdCancelled || Task.isCancelled) {
                continuation.resume(throwing: CancellationError())
            } else {
                isHolding = true
                held = continuation
                holdStarted?.resume()
                holdStarted = nil
            }
        }
    }

    func send(_ payload: IngestPayload, token: String) async throws(IngestError) -> IngestSummary {
        received.append(payload)
        if holdNext {
            holdNext = false
            do {
                try await withTaskCancellationHandler {
                    try await self.waitForHold()
                } onCancel: {
                    Task { await self.cancelHold() }
                }
                if holdCancelled || Task.isCancelled {
                    throw CancellationError()
                }
            } catch {
                throw IngestError(transport: error)
            }
        }
        let next = script.isEmpty ? Self.accept : script.removeFirst()
        return try next(payload).get()
    }
}

final class InMemoryCursorStore: CursorStore {
    private let value = Mutex<Data?>(nil)

    func load() -> Data? { value.withLock { $0 } }
    func save(_ cursor: Data) { value.withLock { $0 = cursor } }
}

final class InMemoryDailyTotalsCursorStore: DailyTotalsCursorStore {
    private let value: Mutex<DailyTotalsCursors>

    init(_ initial: DailyTotalsCursors = DailyTotalsCursors()) {
        value = Mutex(initial)
    }

    func load() -> DailyTotalsCursors { value.withLock { $0 } }
    func save(_ cursors: DailyTotalsCursors) { value.withLock { $0 = cursors } }
}

final class FixedSyncClock: SyncClock {
    private let state: Mutex<(Date, TimeZone)>

    init(
        now: Date = Date(timeIntervalSince1970: 1_798_124_645),
        timeZone: TimeZone = TimeZone(identifier: "America/New_York")!
    ) {
        state = Mutex((now, timeZone))
    }

    func set(now: Date, timeZone: TimeZone? = nil) {
        state.withLock { current in
            current.0 = now
            if let timeZone { current.1 = timeZone }
        }
    }

    func now() -> Date { state.withLock(\.0) }
    func timeZone() -> TimeZone { state.withLock(\.1) }
}

final class InMemoryTokenStore: TokenStore {
    static let wellFormed = "wsync_" + String(repeating: "A", count: 43)

    struct RemoveFailed: Error {}
    struct ReadFailed: Error {}
    struct SaveFailed: Error {}

    private let value: Mutex<String?>
    private let removeFails: Bool
    private let saveFails: Bool
    private let readFails = Mutex(false)
    private let heldRead = Mutex<HeldRead?>(nil)

    /// A read that has taken its result and waits to return it.
    final class HeldRead: Sendable {
        fileprivate let began = DispatchSemaphore(value: 0)
        fileprivate let resume = DispatchSemaphore(value: 0)

        func started() async {
            let began = began
            await withCheckedContinuation { finished in
                DispatchQueue.global().async {
                    began.wait()
                    finished.resume()
                }
            }
        }

        func release() {
            resume.signal()
        }
    }

    init(_ token: String? = wellFormed, removeFails: Bool = false, saveFails: Bool = false) {
        value = Mutex(token)
        self.removeFails = removeFails
        self.saveFails = saveFails
    }

    /// Stands in for a Keychain read that fails, such as a securityd error,
    /// as against a missing item, which reads as nil.
    func failReads(_ fails: Bool) {
        readFails.withLock { $0 = fails }
    }

    func holdNextRead() -> HeldRead {
        let held = HeldRead()
        heldRead.withLock { $0 = held }
        return held
    }

    func read() throws -> String? {
        let held = heldRead.withLock { held in
            defer { held = nil }
            return held
        }
        let fails = readFails.withLock { $0 }
        let token = value.withLock { $0 }
        if let held {
            held.began.signal()
            held.resume.wait()
        }
        if fails { throw ReadFailed() }
        return token
    }

    func save(_ token: String) throws {
        if saveFails { throw SaveFailed() }
        value.withLock { $0 = token }
    }

    func remove() throws {
        if removeFails { throw RemoveFailed() }
        value.withLock { $0 = nil }
    }
}

final class InMemoryStatusStore: SyncStatusStore {
    private let value: Mutex<SyncStatus>

    init(_ initial: SyncStatus = SyncStatus()) {
        value = Mutex(initial)
    }

    func load() -> SyncStatus { value.withLock { $0 } }
    func save(_ status: SyncStatus) { value.withLock { $0 = status } }
}

final class InMemoryAuthorizationRecordStore: AuthorizationRecordStore {
    private let requested: Mutex<Bool>

    init(requested: Bool = false) {
        self.requested = Mutex(requested)
    }

    func hasRequestedAuthorization() -> Bool { requested.withLock { $0 } }
    func markAuthorizationRequested() { requested.withLock { $0 = true } }
}

final class FakeObserverRegistrar: ObserverRegistrar {
    struct EnableCall: Equatable, Sendable {
        let type: ObservedHealthType
        let frequency: BackgroundDeliveryFrequency
    }

    typealias UpdateHandler = @Sendable ((any Error)?, @escaping @Sendable () -> Void) -> Void

    let isHealthDataAvailable: Bool
    private let state = Mutex<(
        registeredTypes: [[ObservedHealthType]],
        liveHandlers: [UpdateHandler],
        stopCount: Int,
        enableCalls: [EnableCall],
        enableFailure: (any Error)?
    )>(([], [], 0, [], nil))

    init(isHealthDataAvailable: Bool = true) {
        self.isHealthDataAvailable = isHealthDataAvailable
    }

    var registeredTypes: [[ObservedHealthType]] { state.withLock(\.registeredTypes) }
    var liveObserverCount: Int { state.withLock { $0.liveHandlers.count } }
    var stopCount: Int { state.withLock(\.stopCount) }
    var enableCalls: [EnableCall] { state.withLock(\.enableCalls) }

    func setEnableFailure(_ error: (any Error)?) {
        state.withLock { $0.enableFailure = error }
    }

    func registerObserver(
        for types: [ObservedHealthType],
        updateHandler: @escaping UpdateHandler
    ) {
        state.withLock {
            $0.registeredTypes.append(types)
            $0.liveHandlers.append(updateHandler)
        }
    }

    func stopObserver() {
        state.withLock {
            if !$0.liveHandlers.isEmpty {
                $0.liveHandlers.removeAll()
                $0.stopCount += 1
            }
        }
    }

    func enableBackgroundDelivery(
        for type: ObservedHealthType,
        frequency: BackgroundDeliveryFrequency
    ) async throws {
        let failure = state.withLock { state -> (any Error)? in
            state.enableCalls.append(EnableCall(type: type, frequency: frequency))
            return state.enableFailure
        }
        if let failure { throw failure }
    }

    func simulateWake(error: (any Error)? = nil, completion: @escaping @Sendable () -> Void) {
        let handlers = state.withLock(\.liveHandlers)
        for handler in handlers {
            handler(error, completion)
        }
    }
}

final class FakeBackgroundTaskAssertion: BackgroundTaskAssertion {
    struct Record: Sendable {
        let name: String
        var endCount = 0
        let onExpiration: @Sendable () -> Void
    }

    private let records = Mutex<[Record]>([])

    var beginCount: Int { records.withLock(\.count) }

    func endCount(at index: Int = 0) -> Int {
        records.withLock { $0[index].endCount }
    }

    func expire(at index: Int = 0) {
        let handler = records.withLock { $0[index].onExpiration }
        handler()
    }

    func begin(
        name: String,
        onExpiration: @escaping @Sendable () -> Void
    ) -> @Sendable () -> Void {
        let index = records.withLock { list -> Int in
            list.append(Record(name: name, onExpiration: onExpiration))
            return list.count - 1
        }
        let ended = Mutex(false)
        return {
            let first = ended.withLock { already -> Bool in
                if already { return false }
                already = true
                return true
            }
            guard first else { return }
            self.records.withLock { $0[index].endCount += 1 }
        }
    }
}

final class FakeHealthAuthorization: HealthAuthorizing {
    private let current: Mutex<HealthAccess>
    private let afterRequest: HealthAccess
    private let requestCountStorage = Mutex(0)

    init(initial: HealthAccess = .notRequested, afterRequest: HealthAccess = .requested) {
        current = Mutex(initial)
        self.afterRequest = afterRequest
    }

    var requestCount: Int { requestCountStorage.withLock { $0 } }

    func access() async -> HealthAccess {
        current.withLock { $0 }
    }

    func request() async throws {
        requestCountStorage.withLock { $0 += 1 }
        current.withLock { $0 = afterRequest }
    }
}

/// Stands in for the signed-in page. Each call hands out a different token, as
/// the cms does.
@MainActor
final class FakeTokenIssuer: SyncTokenIssuing {
    private(set) var issued: [String] = []
    var failure: TokenIssueError?

    func issueToken() async throws(TokenIssueError) -> String {
        if let failure { throw failure }
        let digit = String(issued.count + 1)
        let token = "wsync_" + String(repeating: digit, count: 43)
        issued.append(token)
        return token
    }
}

final class InMemoryConnectOfferStore: ConnectOfferStore {
    private let declined = Mutex(false)

    func isDeclined() -> Bool { declined.withLock { $0 } }
    func setDeclined(_ value: Bool) { declined.withLock { $0 = value } }
}
