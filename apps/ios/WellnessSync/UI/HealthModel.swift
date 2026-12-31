import Foundation
import Observation

/// The words for each state the screen shows. Pure, so the copy has tests.
enum SyncMessages {
    /// Where read access is changed, checked on the iOS 27.2 Simulator. The
    /// Health app's own Apps list showed "None" for this read-only app.
    static let readAccessPath = "Open Settings, then Privacy & Security, then Health, then Wellness"
    private static let nothingLost = "Nothing was lost. The next sync sends everything since the last good one."

    static let backgroundRefreshOff = "Background App Refresh is off, so Wellness syncs only while it's open. To sync on its own, open Settings, then General, then Background App Refresh, and turn on Wellness."

    static func health(_ access: HealthAccess, isConnected: Bool) -> String {
        switch access {
        case .unavailable:
            "Apple Health isn't available on this device."
        case .requested where isConnected:
            "Your weight, active energy and steps sync on their own. If your data doesn't arrive, open Settings, then Privacy & Security, then Health, then Wellness, and turn on Weight, Active Energy and Steps."
        case .requested, .notRequested:
            "Wellness can read your weight, active energy and steps from Apple Health and add them to your account. After you connect, it syncs on its own."
        }
    }

    static func outcome(_ outcome: SyncOutcome) -> String {
        switch outcome {
        case .synced(let counts):
            synced(counts)
        case .failed(.noToken):
            "Connect Apple Health first."
        case .failed(let failure):
            "\(cause(failure)) \(nothingLost)"
        }
    }

    static func connectFailed(_ error: TokenIssueError) -> String {
        switch error {
        case .signedOut:
            "Sign in to Wellness first, then connect Apple Health."
        case .unreachable:
            "Couldn't reach Wellness. Check your connection and try again."
        case .unexpected:
            "Wellness couldn't connect Apple Health. Try again in a minute."
        }
    }

    static func lastSynced(_ date: Date?) -> String {
        guard let date else { return "Not synced yet" }
        return "Last synced \(date.formatted(date: .abbreviated, time: .shortened))"
    }

    private static func synced(_ counts: SyncCounts) -> String {
        let totalSent = counts.sent + counts.daysSent
        let totalRefused = counts.refused + counts.daysRefused
        if totalRefused > 0 {
            return "\(totalSent) sent, \(totalRefused) refused by Wellness."
        }
        if totalSent == 0 {
            if counts.firstSync {
                return "No health data found in Apple Health. If you have some, Wellness may not be allowed to read it. \(readAccessPath)."
            }
            return "No new health data."
        }
        let weightPart = counts.sent == 0 ? nil : (counts.sent == 1 ? "1 new weight" : "\(counts.sent) new weights")
        let dayPart = counts.daysSent == 0 ? nil : (counts.daysSent == 1 ? "1 day of activity" : "\(counts.daysSent) days of activity")
        switch (weightPart, dayPart) {
        case (let w?, let d?):
            return "\(w) and \(d) sent."
        case (let w?, nil):
            return "\(w) sent."
        case (nil, let d?):
            return "\(d) sent."
        case (nil, nil):
            return "No new health data."
        }
    }

    private static func cause(_ failure: SyncFailure) -> String {
        switch failure {
        case .noToken:
            "Connect Apple Health first."
        case .tokenUnreadable:
            HealthModel.connectionUnreadable
        case .healthLocked:
            "Apple Health is locked. Unlock your iPhone and try again."
        case .healthUnreadable:
            "Apple Health couldn't be read. Try again."
        case .ingest(.tokenRefused):
            "Apple Health was disconnected from your account. Connect it again to keep syncing."
        case .ingest(.unreachable):
            "Couldn't reach Wellness. Check your connection and try again."
        case .ingest(.server):
            "Wellness had a problem saving. Try again in a minute."
        case .ingest(.unexpectedResponse):
            "Wellness sent back something unexpected. Try again."
        case .ingest(.badRequest(let message?)):
            "Wellness refused the request: \(message)"
        case .ingest(.badRequest(nil)):
            "Wellness refused the request."
        case .ingest(.unencodable):
            "Wellness couldn't prepare the health data to send. Try again."
        }
    }
}

/// Whether the member turned the connection down. It is offered on its own only
/// until then; the Account page always has the button.
protocol ConnectOfferStore: Sendable {
    func isDeclined() -> Bool
    func setDeclined(_ declined: Bool)
}

// Apple: "The UserDefaults class is thread-safe." The SDK does not mark it
// Sendable, so the conformance is asserted here.
struct UserDefaultsConnectOfferStore: ConnectOfferStore, @unchecked Sendable {
    let defaults: UserDefaults
    var key = "health.connectOffer.declined"

    func isDeclined() -> Bool { defaults.bool(forKey: key) }
    func setDeclined(_ declined: Bool) { defaults.set(declined, forKey: key) }
}

@MainActor
@Observable
final class HealthModel {
    private(set) var healthAccess: HealthAccess = .notRequested
    private(set) var hasToken = false
    private(set) var isConnecting = false
    private(set) var isSyncing = false
    private(set) var error: String?
    private(set) var status: SyncStatus
    var isPresented = false

    private let engine: any SyncTrigger
    private let tokens: any TokenStore
    private let statusStore: any SyncStatusStore
    private let authorization: any HealthAuthorizing
    private let backgroundDelivery: any BackgroundDeliveryEnabling
    private let issuer: any SyncTokenIssuing
    private let offers: any ConnectOfferStore
    /// False until the first read of the Keychain and Health access, so a
    /// connected member is never asked to connect while the app starts.
    private var isLoaded = false
    private var healthGeneration = 0
    private var tokenGeneration = 0
    nonisolated static let connectionUnreadable = "Wellness couldn't read its saved Apple Health connection. Try again."

    init(
        engine: any SyncTrigger,
        tokens: any TokenStore,
        statusStore: any SyncStatusStore,
        authorization: any HealthAuthorizing,
        backgroundDelivery: any BackgroundDeliveryEnabling,
        issuer: any SyncTokenIssuing,
        offers: any ConnectOfferStore
    ) {
        self.engine = engine
        self.tokens = tokens
        self.statusStore = statusStore
        self.authorization = authorization
        self.backgroundDelivery = backgroundDelivery
        self.issuer = issuer
        self.offers = offers
        status = statusStore.load()
    }

    var lastSyncedLine: String { SyncMessages.lastSynced(status.lastSyncedAt) }
    var healthLine: String { SyncMessages.health(healthAccess, isConnected: isConnected) }
    var isConnected: Bool { hasToken && !wasRefused && healthAccess == .requested }
    var canConnect: Bool { !isConnected && healthAccess != .unavailable }

    /// A wake that ran before the member connected leaves "connect first"
    /// behind, which is no longer true once they have.
    var outcomeLine: String? {
        if hasToken, status.lastOutcome == .failed(.noToken) { return nil }
        return status.lastOutcome.map(SyncMessages.outcome)
    }

    private var wasRefused: Bool { status.lastOutcome == .failed(.ingest(.tokenRefused)) }

    /// The app came to the front: read what may have changed, then sync.
    func opened() async {
        await refresh()
        guard isConnected else { return }
        isSyncing = true
        await backgroundDelivery.syncOnOpen().value
        isSyncing = false
        status = statusStore.load()
    }

    func refresh() async {
        let healthSnapshot = healthGeneration
        let access = await authorization.access()
        if healthGeneration == healthSnapshot {
            healthAccess = access
        }
        if access == .requested {
            await backgroundDelivery.ensureStartedIfAuthorized()
        }
        let tokenSnapshot = tokenGeneration
        let tokens = tokens
        do {
            let saved = try await Task.detached { try tokens.read() }.value
            if tokenGeneration == tokenSnapshot {
                hasToken = saved != nil
                if error == Self.connectionUnreadable { error = nil }
            }
            isLoaded = true
        } catch {
            if tokenGeneration == tokenSnapshot { self.error = Self.connectionUnreadable }
        }
        status = statusStore.load()
    }

    /// Opens the connect screen on its own once someone is signed in, unless
    /// they turned it down before.
    func offerIfNeeded(on page: URL?) {
        guard
            let page, SiteNavigation.isSignedInPage(page),
            isLoaded, canConnect, !isConnecting, !offers.isDeclined()
        else { return }
        isPresented = true
    }

    /// Closing the screen without connecting is a "not now".
    func dismissed() {
        if canConnect { offers.setDeclined(true) }
        error = nil
    }

    /// The token comes before the Health permission, because allowing Health
    /// starts a sync at once.
    func connect() async {
        guard !isConnecting else { return }
        isConnecting = true
        error = nil
        defer { isConnecting = false }

        if !hasToken || wasRefused {
            guard await saveNewToken() else { return }
        }
        if healthAccess != .requested {
            await requestHealth()
            guard healthAccess == .requested else {
                error = "Apple Health wasn't connected. Try again."
                return
            }
        }
        offers.setDeclined(false)
        isConnecting = false
        await syncNow()
    }

    func syncNow() async {
        guard hasToken, healthAccess == .requested else { return }
        isSyncing = true
        _ = await engine.sync()
        status = statusStore.load()
        isSyncing = false
    }

    func syncFinished() {
        status = statusStore.load()
    }

    func received(_ message: WebBridge.SiteMessage) async {
        switch message {
        case .openHealth:
            isPresented = true
        case .healthDisconnected:
            await forgetToken()
        }
    }

    private func saveNewToken() async -> Bool {
        let token: String
        do {
            token = try await issuer.issueToken()
        } catch {
            self.error = SyncMessages.connectFailed(error)
            return false
        }
        let tokens = tokens
        do {
            try await Task.detached { try tokens.save(token) }.value
        } catch {
            self.error = "The connection couldn't be saved on this iPhone. Try again."
            return false
        }
        tokenGeneration += 1
        hasToken = true
        // The refusal was the old token's.
        status.lastOutcome = nil
        statusStore.save(status)
        return true
    }

    private func requestHealth() async {
        try? await authorization.request()
        healthGeneration += 1
        let expected = healthGeneration
        let access = await authorization.access()
        if healthGeneration == expected {
            healthAccess = access
        }
        if access == .requested {
            await backgroundDelivery.activateAfterAuthorization()
        }
    }

    /// The member disconnected on the Account page, so the server already
    /// refuses the token, and offering to connect again would be a nag.
    private func forgetToken() async {
        offers.setDeclined(true)
        let tokens = tokens
        // A token left behind is refused, which reads as disconnected too.
        try? await Task.detached { try tokens.remove() }.value
        tokenGeneration += 1
        hasToken = false
    }
}
