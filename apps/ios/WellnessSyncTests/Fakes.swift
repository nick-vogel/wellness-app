import Foundation
import HealthKit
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
    private var failure: HealthSourceError?
    private var readable = true
    private var held: (started: Signal, released: Signal)?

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

    func failReads(with error: HealthSourceError?) {
        failure = error
    }

    /// While read access is off, a read returns nothing, and its cursor points
    /// past every entry the app could not see. Apple does not say what
    /// `newAnchor` is when reading is not allowed, so this is the worst case:
    /// a store that kept that cursor would never send those weights.
    func setReadable(_ allowed: Bool) {
        readable = allowed
    }

    func holdNextRead() -> (started: Signal, released: Signal) {
        let held = (started: Signal(), released: Signal())
        self.held = held
        return held
    }

    func weights(after cursor: Data?, limit: Int) async throws(HealthSourceError) -> WeightBatch {
        reads += 1
        if let held {
            self.held = nil
            held.started.signal()
            await held.released.wait()
        }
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
/// requested window, from the start of its first day as the HealthKit source is.
actor FakeDailyTotalsSource: DailyTotalsSource {
    private var entries: [DailyTotal]
    private(set) var reads = 0
    private var failure: HealthSourceError?
    private var activeEnergyReadable = true
    private var stepsReadable = true

    init(totals: [DailyTotal] = []) {
        entries = totals.sorted { $0.dayStart < $1.dayStart }
    }

    func setTotals(_ totals: [DailyTotal]) {
        entries = totals.sorted { $0.dayStart < $1.dayStart }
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
        reads += 1
        if let failure { throw failure }
        let calendar = DailyTotalsWindow.calendar(for: timeZone)
        let energyWindowStart = calendar.startOfDay(for: activeEnergyStart)
        let stepsWindowStart = calendar.startOfDay(for: stepsStart)
        return entries.compactMap { entry -> DailyTotal? in
            guard entry.dayStart <= end else { return nil }
            let energy = (activeEnergyReadable && entry.dayStart >= energyWindowStart) ? entry.activeEnergyKcal : nil
            let steps = (stepsReadable && entry.dayStart >= stepsWindowStart) ? entry.steps : nil
            guard energy != nil || steps != nil else { return nil }
            return DailyTotal(dayStart: entry.dayStart, activeEnergyKcal: energy, steps: steps)
        }
    }
}

/// Lets a test wait until something has happened a number of times.
final class Signal: Sendable {
    private typealias Waiter = (count: Int, continuation: CheckedContinuation<Void, Never>)
    private let state = Mutex<(count: Int, waiters: [Waiter])>((0, []))

    func signal() {
        let ready = state.withLock { current -> [Waiter] in
            current.count += 1
            let count = current.count
            defer { current.waiters.removeAll { $0.count <= count } }
            return current.waiters.filter { $0.count <= count }
        }
        for waiter in ready { waiter.continuation.resume() }
    }

    func wait(for count: Int = 1) async {
        await withCheckedContinuation { continuation in
            let reached = state.withLock { current -> Bool in
                if current.count >= count { return true }
                current.waiters.append((count, continuation))
                return false
            }
            if reached { continuation.resume() }
        }
    }
}

/// A scripted ingest. It records every payload, answers each with the next
/// scripted reply, and accepts everything once the script runs out.
actor FakeIngestClient: IngestClient {
    typealias Reply = @Sendable (IngestPayload) -> Result<IngestSummary, IngestError>

    private(set) var received: [IngestPayload] = []
    private(set) var tokens: [String] = []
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
            received: payload.weights.count, rejected: 0,
            dailyTotalsReceived: payload.dailyTotals.count, dailyTotalsRejected: 0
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
        tokens.append(token)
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
    func clear() { value.withLock { $0 = nil } }
}

final class InMemoryDailyTotalsCursorStore: DailyTotalsCursorStore {
    private let value: Mutex<DailyTotalsCursors>

    init(_ initial: DailyTotalsCursors = DailyTotalsCursors()) {
        value = Mutex(initial)
    }

    func load() -> DailyTotalsCursors { value.withLock { $0 } }
    func save(_ cursors: DailyTotalsCursors) { value.withLock { $0 = cursors } }
}

struct FixedSyncClock: SyncClock {
    var date = Date(timeIntervalSince1970: 1_798_124_645)
    var zone = TimeZone(identifier: "America/New_York")!

    func now() -> Date { date }
    func timeZone() -> TimeZone { zone }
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

final class InMemoryConnectedAccountStore: ConnectedAccountStore {
    private let value: Mutex<ConnectedAccount?>

    init(_ account: ConnectedAccount? = nil) {
        value = Mutex(account)
    }

    func load() -> ConnectedAccount? { value.withLock { $0 } }
    func save(_ account: ConnectedAccount) { value.withLock { $0 = account } }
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
    typealias UpdateHandler = @Sendable ((any Error)?, @escaping @Sendable () -> Void) -> Void

    let isHealthDataAvailable: Bool
    private let state = Mutex<(
        registeredTypes: [[HKQuantityTypeIdentifier]],
        liveHandlers: [UpdateHandler],
        stopCount: Int,
        enableCalls: [ObservedTypeRegistration],
        enableFailure: (any Error)?
    )>(([], [], 0, [], nil))

    init(isHealthDataAvailable: Bool = true) {
        self.isHealthDataAvailable = isHealthDataAvailable
    }

    var registeredTypes: [[HKQuantityTypeIdentifier]] { state.withLock(\.registeredTypes) }
    var liveObserverCount: Int { state.withLock { $0.liveHandlers.count } }
    var stopCount: Int { state.withLock(\.stopCount) }
    var enableCalls: [ObservedTypeRegistration] { state.withLock(\.enableCalls) }

    func setEnableFailure(_ error: (any Error)?) {
        state.withLock { $0.enableFailure = error }
    }

    func registerObserver(
        for types: [HKQuantityTypeIdentifier],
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
        for type: HKQuantityTypeIdentifier,
        frequency: HKUpdateFrequency
    ) async throws {
        let failure = state.withLock { state -> (any Error)? in
            state.enableCalls.append(ObservedTypeRegistration(type: type, frequency: frequency))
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
            list.append(Record(onExpiration: onExpiration))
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
    struct AccessFailed: Error {}

    /// A check that has taken its result and waits to return it.
    struct HeldAccess {
        let started = Signal()
        let released = Signal()
    }

    private let accessFails = Mutex(false)
    private let heldAccess = Mutex<HeldAccess?>(nil)
    private let current: Mutex<HealthAccess>
    private let afterRequest: HealthAccess
    private let requestCountStorage = Mutex(0)

    init(initial: HealthAccess = .notRequested, afterRequest: HealthAccess = .requested) {
        current = Mutex(initial)
        self.afterRequest = afterRequest
    }

    var requestCount: Int { requestCountStorage.withLock { $0 } }

    func failAccess(_ fails: Bool) {
        accessFails.withLock { $0 = fails }
    }

    func holdNextAccess() -> HeldAccess {
        let held = HeldAccess()
        heldAccess.withLock { $0 = held }
        return held
    }

    func access() async throws -> HealthAccess {
        let held = heldAccess.withLock { held in
            defer { held = nil }
            return held
        }
        let fails = accessFails.withLock { $0 }
        let access = current.withLock { $0 }
        if let held {
            held.started.signal()
            await held.released.wait()
        }
        if fails { throw AccessFailed() }
        return access
    }

    func request() async throws {
        requestCountStorage.withLock { $0 += 1 }
        current.withLock { $0 = afterRequest }
    }
}

/// Stands in for the signed-in page. Each call hands out a different token, as
/// the cms does.
@MainActor
final class FakeSignedInPage: SignedInPage {
    nonisolated static let alex = Member(id: 1, name: "Alex")
    nonisolated static let sam = Member(id: 2, name: "Sam")

    private(set) var issued: [String] = []
    var failure: TokenIssueError?
    var member = alex
    /// The signed-in member's `syncToken.lastSyncedAt`, as `FakeIngestClient`
    /// leaves it.
    var lastSyncedAt: Date? = FakeIngestClient.syncedAt
    /// A server older than wellness#202 answers with the token alone.
    var namesTheMember = true
    private var held: (started: Signal, released: Signal)?

    /// The next answer to who is signed in is taken, and waits to be returned.
    func holdNextAnswer() -> (started: Signal, released: Signal) {
        let held = (started: Signal(), released: Signal())
        self.held = held
        return held
    }

    func signedInMember() async throws(TokenIssueError) -> SignedInMember {
        if let failure { throw failure }
        let answer = SignedInMember(member: member, lastSyncedAt: lastSyncedAt)
        if let held {
            self.held = nil
            held.started.signal()
            await held.released.wait()
        }
        return answer
    }

    func issueToken() async throws(TokenIssueError) -> IssuedToken {
        if let failure { throw failure }
        let digit = String(issued.count + 1)
        let token = "wsync_" + String(repeating: digit, count: 43)
        issued.append(token)
        return IssuedToken(token: token, member: namesTheMember ? member : nil)
    }
}

final class InMemoryConnectOfferStore: ConnectOfferStore {
    private let declined = Mutex(false)

    func isDeclined() -> Bool { declined.withLock { $0 } }
    func setDeclined(_ value: Bool) { declined.withLock { $0 = value } }
}
