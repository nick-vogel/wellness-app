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

    static func otherAccount(_ other: OtherAccount) -> String {
        let account = other.connectedTo.map { "\($0)'s account" } ?? "another Wellness account"
        return "This iPhone syncs Apple Health to \(account), and you're signed in as \(other.signedInAs). If you connect your account instead, this iPhone stops syncing to \(account) and sends all its weight, active energy and steps to yours. An account syncs from one iPhone at a time."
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
        return "\([weightPart, dayPart].compactMap(\.self).joined(separator: " and ")) sent."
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

/// The phone is connected to one member while another is signed in.
struct OtherAccount: Equatable, Sendable {
    /// Nil for a connection made before the app kept the account.
    let connectedTo: String?
    let signedInAs: String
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

    private let engine: SyncEngine
    private let tokens: any TokenStore
    private let accounts: any ConnectedAccountStore
    private let statusStore: any SyncStatusStore
    private let authorization: any HealthAuthorizing
    private let backgroundDelivery: BackgroundDeliveryController
    private let page: any SignedInPage
    private let server: URL
    private let offers: any ConnectOfferStore
    /// False until the Keychain and Health access have been read, and again once
    /// either can't be, so a connected member is never asked to connect.
    private var isLoaded = false
    private var healthGeneration = 0
    private var tokenGeneration = 0
    private var refreshCount = 0
    private var newestAccess = 0
    private var newestTokenRead = 0
    private var accountReads = 0
    /// The last answer, which says nothing once the phone isn't connected.
    private var mismatch: OtherAccount?
    nonisolated static let connectionUnreadable = "Wellness couldn't read its saved Apple Health connection. Try again."
    private static let accessUnreadable = "Wellness couldn't check its Apple Health access. Try again."

    init(
        engine: SyncEngine,
        tokens: any TokenStore,
        accounts: any ConnectedAccountStore,
        statusStore: any SyncStatusStore,
        authorization: any HealthAuthorizing,
        backgroundDelivery: BackgroundDeliveryController,
        page: any SignedInPage,
        server: URL,
        offers: any ConnectOfferStore
    ) {
        self.engine = engine
        self.tokens = tokens
        self.accounts = accounts
        self.statusStore = statusStore
        self.authorization = authorization
        self.backgroundDelivery = backgroundDelivery
        self.page = page
        self.server = server
        self.offers = offers
        status = statusStore.load()
    }

    var lastSyncedLine: String { SyncMessages.lastSynced(status.lastSyncedAt) }
    var healthLine: String {
        otherAccount.map(SyncMessages.otherAccount) ?? SyncMessages.health(healthAccess, isConnected: isConnected)
    }
    /// Set while the phone is connected to someone other than who is signed in.
    var otherAccount: OtherAccount? { isConnected ? mismatch : nil }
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

    /// A refresh stops once a newer one has an answer, and leaves the result to
    /// it, unless the newer one could not check Health. This one's answer then
    /// completes it.
    func refresh() async {
        refreshCount += 1
        let refresh = refreshCount
        let healthSnapshot = healthGeneration
        let access = try? await authorization.access()
        guard refresh > newestAccess else { return }
        if access != nil { newestAccess = refresh }
        if healthGeneration == healthSnapshot {
            if let access {
                healthAccess = access
                if error == Self.accessUnreadable { error = nil }
            } else {
                error = Self.accessUnreadable
                isLoaded = false
            }
        }
        if access == .requested {
            await backgroundDelivery.ensureStartedIfAuthorized()
        }
        let tokenSnapshot = tokenGeneration
        let tokens = tokens
        do {
            let saved = try await Task.detached { try tokens.read() }.value
            guard refresh > newestTokenRead else { return loadedByNewerRead(access) }
            newestTokenRead = refresh
            if tokenGeneration == tokenSnapshot {
                hasToken = saved != nil
                if error == Self.connectionUnreadable { error = nil }
            }
            if access != nil { isLoaded = true }
        } catch {
            guard refresh > newestTokenRead else { return loadedByNewerRead(access) }
            if tokenGeneration == tokenSnapshot {
                self.error = Self.connectionUnreadable
                isLoaded = false
            }
        }
        status = statusStore.load()
    }

    /// A newer refresh has read the Keychain, but may have failed its Health
    /// check. This one's answer then completes the two.
    private func loadedByNewerRead(_ access: HealthAccess?) {
        guard access != nil, error != Self.connectionUnreadable, error != Self.accessUnreadable else { return }
        isLoaded = true
    }

    /// Opens the connect screen on its own once someone is signed in, unless
    /// they turned it down before. A signed-out page drops the last answer about
    /// who is signed in, and one still on its way.
    func offerIfNeeded(on page: URL?) {
        guard let page else { return }
        guard SiteNavigation.isSignedInPage(page) else {
            accountReads += 1
            mismatch = nil
            return
        }
        guard isLoaded, canConnect, !isConnecting, !offers.isDeclined() else { return }
        isPresented = true
    }

    /// Closing the screen without connecting is a "not now", unless the app
    /// couldn't tell whether it was connected.
    func dismissed() {
        if isLoaded, canConnect { offers.setDeclined(true) }
        error = nil
    }

    /// The token comes before the Health permission, because allowing Health
    /// starts a sync at once. A held token is used again only when it is known to
    /// be this member's: iOS keeps it when the app is deleted, so it can be
    /// another's with nothing else left to say so.
    func connect() async {
        guard !isConnecting else { return }
        isConnecting = true
        error = nil
        defer { isConnecting = false }

        do {
            let reading = try await readAccount()
            if hasToken, !wasRefused, reading.owner == .signedInMember {
                settle(reading)
            } else {
                guard await saveNewToken(reading) else { return }
            }
        } catch {
            self.error = SyncMessages.connectFailed(error)
            return
        }
        if healthAccess != .requested {
            await requestHealth()
            guard healthAccess == .requested else {
                error = "Apple Health wasn't connected. Try again."
                return
            }
        }
        isLoaded = true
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
            await checkAccount()
        case .healthDisconnected:
            await disconnectedOnThePage()
        }
    }

    /// A phone connected before the app kept the account learns it here, from
    /// the first signed-in page that shares its last sync. Until then it syncs
    /// as it did.
    func learnAccount() async {
        guard accounts.load() == nil else { return }
        await checkAccount()
    }

    /// Finds out whether who is signed in is who the phone is connected to. An
    /// answer that a newer question or a new token has overtaken is dropped.
    private func checkAccount() async {
        guard hasToken, !isConnecting else { return }
        accountReads += 1
        let read = accountReads
        let tokenSnapshot = tokenGeneration
        do {
            let reading = try await readAccount()
            guard read == accountReads, tokenSnapshot == tokenGeneration, !isConnecting else { return }
            settle(reading)
        } catch {
            if error == .signedOut, read == accountReads { mismatch = nil }
        }
    }

    /// The signed-in member disconnected their own account, which may not be this
    /// phone's. In doubt the token stays: a dead one is refused at the next sync,
    /// while forgetting a live one would stop another member's sync unnoticed.
    private func disconnectedOnThePage() async {
        let tokenSnapshot = tokenGeneration
        let owner = (try? await readAccount())?.owner
        guard tokenSnapshot == tokenGeneration, !isConnecting, owner != .someoneElse else { return }
        // Offering to connect again would be a nag.
        offers.setDeclined(true)
        if owner == .signedInMember { await forgetToken() }
    }

    private func settle(_ reading: AccountReading) {
        mismatch = nil
        switch reading.owner {
        case .signedInMember:
            if reading.account == nil {
                accounts.save(ConnectedAccount(member: reading.signedIn.member, server: server))
            }
        case .someoneElse:
            mismatch = OtherAccount(
                connectedTo: reading.account?.member.name,
                signedInAs: reading.signedIn.member.name
            )
        case .unknown:
            break
        }
    }

    /// What the phone holds is read first. A sync that finishes while the page
    /// answers then only makes the server's time the later one.
    private func readAccount() async throws(TokenIssueError) -> AccountReading {
        let mark = await engine.quietMark
        let account = accounts.load()
        let status = statusStore.load()
        let signedIn = try await page.signedInMember()
        let markAfter = await engine.quietMark
        return AccountReading(
            signedIn: signedIn, account: account, status: status, wasQuiet: mark != nil && mark == markAfter
        )
    }

    private func saveNewToken(_ reading: AccountReading) async -> Bool {
        let issued: IssuedToken
        do {
            issued = try await page.issueToken()
        } catch {
            self.error = SyncMessages.connectFailed(error)
            return false
        }
        let member = issued.member ?? reading.signedIn.member
        // Someone else signed in between the two answers.
        guard member.id == reading.signedIn.member.id else {
            self.error = SyncMessages.connectFailed(.unexpected)
            return false
        }
        let account = ConnectedAccount(member: member, server: server)
        do {
            try await engine.connect(
                token: issued.token, account: account, keepsPlace: reading.keepsPlace(on: server)
            )
        } catch {
            self.error = "The connection couldn't be saved on this iPhone. Try again."
            return false
        }
        tokenGeneration += 1
        hasToken = true
        mismatch = nil
        status = statusStore.load()
        return true
    }

    private func requestHealth() async {
        try? await authorization.request()
        healthGeneration += 1
        let access = try? await authorization.access()
        if let access { healthAccess = access }
        if access == .requested {
            await backgroundDelivery.activateAfterAuthorization()
        }
    }

    private func forgetToken() async {
        let tokens = tokens
        // A token left behind is refused, which reads as disconnected too.
        try? await Task.detached { try tokens.remove() }.value
        tokenGeneration += 1
        hasToken = false
    }
}
