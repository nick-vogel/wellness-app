import Foundation
import Testing
import WebKit
@testable import WellnessSync

// Whose account the phone is connected to (wellness#202): when it keeps its
// place in Apple Health and when it starts over, what a phone connected by an
// earlier build does, and what a second member on the same phone sees.
//
// Limits: the scripts run here against a stand-in for `fetch`. The real cms and
// session behind them are the Simulator check's, in apps/ios/README.md.
@MainActor
@Suite(.serialized)
struct ConnectedAccountTests {
    private nonisolated static let server = URL(string: "https://health.example.org")!
    private nonisolated static let alex = FakeSignedInPage.alex
    private nonisolated static let sam = FakeSignedInPage.sam
    private nonisolated static let lastSync = FakeIngestClient.syncedAt
    private nonisolated static let days = DailyTotalsCursors(
        activeEnergy: CalendarDay(year: 2026, month: 12, day: 20),
        steps: CalendarDay(year: 2026, month: 12, day: 20)
    )

    /// A phone that has sent the first 2 of its 3 weights.
    private static func phone(
        connectedTo member: Member?,
        server: URL = server,
        lastOutcome: SyncOutcome = .synced(SyncCounts(firstSync: false)),
        healthAccess: HealthAccess = .requested
    ) -> HealthModelTests {
        let phone = HealthModelTests(
            tokens: InMemoryTokenStore(),
            samples: 3,
            account: member.map { ConnectedAccount(member: $0, server: server) },
            status: SyncStatus(lastSyncedAt: lastSync, lastOutcome: lastOutcome),
            healthAccess: healthAccess
        )
        phone.cursors.save(Data("2".utf8))
        phone.dailyTotalsCursors.save(days)
        return phone
    }

    private nonisolated static let refused = SyncOutcome.failed(.ingest(.tokenRefused))

    // MARK: Keeping the place, or starting over

    @Test(arguments: [0, 3600])
    func connectingAgainAsTheSameMemberKeepsThePlace(serverIsAheadBy seconds: Double) async {
        let phone = Self.phone(connectedTo: Self.alex, lastOutcome: Self.refused)
        phone.page.lastSyncedAt = Self.lastSync.addingTimeInterval(seconds)
        await phone.model.refresh()

        await phone.model.connect()

        #expect(phone.page.issued.count == 1)
        #expect(await phone.client.sentSamples.count == 1)
        #expect(phone.dailyTotalsCursors.load() == Self.days)
    }

    enum Change: CaseIterable { case member, server, newDatabase, restoredDatabase }

    @Test(arguments: Change.allCases)
    func connectingToAnotherAccountServerOrDatabaseSendsEverythingFromTheStart(change: Change) async {
        let before = change == .server ? URL(string: "https://test.example.org")! : Self.server
        let phone = Self.phone(connectedTo: Self.alex, server: before, lastOutcome: Self.refused)
        switch change {
        case .member: phone.page.member = Self.sam
        case .server: break
        case .newDatabase: phone.page.lastSyncedAt = nil
        case .restoredDatabase: phone.page.lastSyncedAt = Self.lastSync.addingTimeInterval(-86_400)
        }
        await phone.model.refresh()

        await phone.model.connect()

        #expect(await phone.client.sentSamples.count == 3)
        #expect(phone.dailyTotalsCursors.load() == DailyTotalsCursors())
        #expect(phone.accounts.load() == ConnectedAccount(member: phone.page.member, server: Self.server))
    }

    @Test func aServerThatNamesNoMemberStillConnectsAsWhoIsSignedIn() async {
        let phone = HealthModelTests(samples: 1)
        phone.page.namesTheMember = false

        await phone.model.connect()

        #expect(phone.model.isConnected)
        #expect(phone.accounts.load() == ConnectedAccount(member: Self.alex, server: Self.server))
    }

    @Test func aTokenTheKeychainWouldNotSaveLeavesTheAccountAndThePlace() async {
        let phone = HealthModelTests(
            tokens: InMemoryTokenStore(saveFails: true),
            account: ConnectedAccount(member: Self.alex, server: Self.server),
            healthAccess: .requested
        )
        phone.cursors.save(Data("2".utf8))
        phone.page.member = Self.sam
        await phone.model.refresh()

        await phone.model.connect()

        #expect(phone.model.error == "The connection couldn't be saved on this iPhone. Try again.")
        #expect(phone.cursors.load() == Data("2".utf8))
        #expect(phone.accounts.load()?.member == Self.alex)
    }

    @Test func aPhoneWhoseSavedStatusWasBlankedKeepsThePlaceForTheSameMember() async {
        let phone = Self.phone(connectedTo: Self.alex)
        phone.status.save(SyncStatus(lastSyncedAt: nil, lastOutcome: Self.refused))
        await phone.model.refresh()

        await phone.model.connect()

        #expect(await phone.client.sentSamples.count == 1)
        #expect(phone.dailyTotalsCursors.load() == Self.days)
    }

    @Test func aTokenMadeForSomeoneWhoSignedInSinceIsNotKept() async throws {
        let phone = Self.phone(connectedTo: Self.alex, lastOutcome: Self.refused)
        await phone.model.refresh()
        let held = phone.page.holdNextAnswer()
        let connecting = Task { await phone.model.connect() }
        await held.started.wait()
        phone.page.member = Self.sam
        held.released.signal()
        await connecting.value

        #expect(try phone.tokens.read() == InMemoryTokenStore.wellFormed)
        #expect(phone.accounts.load()?.member == Self.alex)
        #expect(phone.cursors.load() == Data("2".utf8))
    }

    // MARK: A sync that runs while the account changes

    @Test func aSyncStillSendingForTheOldAccountSavesNoPlaceOverTheNewOnes() async {
        let phone = Self.phone(connectedTo: Self.alex)
        phone.page.member = Self.sam
        await phone.model.refresh()
        await phone.client.holdNextSend()
        let wake = phone.backgroundDelivery.handleObserverUpdate(error: nil) {}
        await phone.client.waitUntilHeld()

        let connecting = Task { await phone.model.connect() }
        await phone.joined.wait()
        await phone.client.release()
        await wake?.value
        await connecting.value

        #expect(await phone.client.tokens == [InMemoryTokenStore.wellFormed] + phone.page.issued)
        #expect(await phone.client.received.map(\.weights.count) == [1, 3])
    }

    @Test func aSyncStillReadingForTheOldAccountSendsNothingAfterTheChange() async throws {
        let phone = Self.phone(connectedTo: Self.alex)
        let held = await phone.source.holdNextRead()
        let old = Task { await phone.engine.sync() }
        await held.started.wait()

        try await phone.engine.connect(
            token: "wsync_new", account: ConnectedAccount(member: Self.sam, server: Self.server), keepsPlace: false
        )
        held.released.signal()
        _ = await old.value

        #expect(await phone.client.received.isEmpty)
        #expect(phone.cursors.load() == nil)
        #expect(phone.status.load() == SyncStatus())
    }

    @Test func aFailureOfTheOldAccountsSyncIsNotShownToTheNewOne() async throws {
        let phone = Self.phone(connectedTo: Self.alex)
        await phone.client.holdNextSend()
        await phone.client.reply(FakeIngestClient.refuse(.server(status: 500)))
        let old = Task { await phone.engine.sync() }
        await phone.client.waitUntilHeld()

        try await phone.engine.connect(
            token: "wsync_new", account: ConnectedAccount(member: Self.sam, server: Self.server), keepsPlace: false
        )
        await phone.client.release()
        _ = await old.value

        #expect(phone.status.load() == SyncStatus())
    }

    // MARK: A phone connected by a build that kept no account

    @Test func aPhoneFromAnEarlierBuildLearnsItsMemberAndKeepsItsTokenAndPlace() async {
        let phone = Self.phone(connectedTo: nil)

        await phone.model.opened()
        await phone.model.learnAccount()

        #expect(phone.accounts.load() == ConnectedAccount(member: Self.alex, server: Self.server))
        #expect(phone.model.isConnected)
        #expect(phone.model.otherAccount == nil)
        #expect(phone.page.issued.isEmpty)
        #expect(await phone.client.sentSamples.count == 1)
    }

    @Test(arguments: [TokenIssueError.signedOut, .unreachable, .unexpected])
    func aPhoneFromAnEarlierBuildThatCannotLearnItsMemberKeepsSyncing(failure: TokenIssueError) async {
        let phone = Self.phone(connectedTo: nil)
        phone.page.failure = failure

        await phone.model.opened()
        await phone.model.learnAccount()

        #expect(phone.accounts.load() == nil)
        #expect(phone.model.isConnected)
        #expect(phone.model.otherAccount == nil)
        #expect(await phone.client.sentSamples.count == 1)
    }

    @Test func aPhoneFromAnEarlierBuildIsNotTakenForTheOtherMembers() async {
        let phone = Self.phone(connectedTo: nil)
        phone.page.member = Self.sam
        phone.page.lastSyncedAt = Self.lastSync.addingTimeInterval(60)

        await phone.model.opened()
        await phone.model.learnAccount()

        #expect(phone.accounts.load() == nil)
        #expect(phone.model.otherAccount == OtherAccount(connectedTo: nil, signedInAs: "Sam"))
        #expect(phone.model.healthLine.hasPrefix(
            "This iPhone syncs Apple Health to another Wellness account, and you're signed in as Sam."
        ))
    }

    // The server's time is ahead of the phone's while the answer is on its way.
    @Test func aSyncThatIsRunningIsNotTakenForSomeoneElsesAccount() async {
        let phone = Self.phone(connectedTo: nil)
        await phone.model.refresh()
        await phone.client.holdNextSend()
        let sync = Task { await phone.engine.sync() }
        await phone.client.waitUntilHeld()
        phone.page.lastSyncedAt = Self.lastSync.addingTimeInterval(60)

        await phone.model.learnAccount()

        #expect(phone.model.otherAccount == nil)
        await phone.client.release()
        _ = await sync.value
    }

    @Test func aPhoneFromAnEarlierBuildThatWasDisconnectedKeepsItsPlaceForTheSameMember() async {
        let phone = Self.phone(connectedTo: nil, lastOutcome: Self.refused)
        await phone.model.refresh()

        await phone.model.connect()

        #expect(await phone.client.sentSamples.count == 1)
        #expect(phone.accounts.load()?.member == Self.alex)
    }

    @Test func aPhoneFromAnEarlierBuildStartsOverForAnotherMember() async {
        let phone = Self.phone(connectedTo: nil, lastOutcome: Self.refused)
        phone.page.member = Self.sam
        phone.page.lastSyncedAt = nil
        await phone.model.refresh()

        await phone.model.connect()

        #expect(await phone.client.sentSamples.count == 3)
        #expect(phone.dailyTotalsCursors.load() == DailyTotalsCursors())
        #expect(phone.accounts.load()?.member == Self.sam)
    }

    @Test func aPhoneFromAnEarlierBuildWhoseLastSyncFailedIsNotCalledSomeoneElses() async {
        let phone = Self.phone(connectedTo: nil, lastOutcome: .failed(.ingest(.unreachable)))
        phone.page.lastSyncedAt = Self.lastSync.addingTimeInterval(60)
        await phone.model.refresh()

        await phone.model.learnAccount()

        #expect(phone.model.otherAccount == nil)
        #expect(phone.accounts.load() == nil)
    }

    // The build before wellness#202 cleared the outcome, not the time, when it
    // connected another member.
    @Test(arguments: [nil, SyncOutcome.failed(.ingest(.unreachable))])
    func aLastSyncFromBeforeAChangeOfMemberDoesNotNameTheOwner(lastOutcome: SyncOutcome?) async {
        let phone = Self.phone(connectedTo: nil)
        phone.status.save(SyncStatus(lastSyncedAt: Self.lastSync, lastOutcome: lastOutcome))
        await phone.model.refresh()

        await phone.model.learnAccount()

        #expect(phone.accounts.load() == nil)
    }

    // MARK: A second member on the same phone

    @Test func theScreenSaysWhoseAccountThePhoneSyncsToAndConnectsThisOneInstead() async throws {
        let phone = Self.phone(connectedTo: Self.alex)
        phone.page.member = Self.sam
        await phone.model.refresh()

        await phone.model.received(.openHealth)

        #expect(phone.model.healthLine.contains("to Alex's account, and you're signed in as Sam"))
        #expect(phone.model.healthLine.contains("If you connect your account instead"))

        await phone.model.connect()

        #expect(phone.model.otherAccount == nil)
        #expect(try phone.tokens.read() == phone.page.issued.first)
        #expect(await phone.client.sentSamples.count == 3)
        #expect(phone.accounts.load()?.member == Self.sam)
    }

    @Test func theMemberThePhoneIsConnectedToSeesTheUsualScreen() async {
        let phone = Self.phone(connectedTo: Self.alex)
        await phone.model.refresh()

        await phone.model.received(.openHealth)
        await phone.model.connect()

        #expect(phone.model.otherAccount == nil)
        #expect(phone.page.issued.isEmpty)
    }

    @Test func aSecondMemberIsNotOfferedTheChangeUnaskedAndClosingItIsNotANotNow() async {
        let phone = Self.phone(connectedTo: Self.alex)
        phone.page.member = Self.sam
        await phone.model.refresh()
        phone.model.offerIfNeeded(on: Self.server)
        #expect(!phone.model.isPresented)

        await phone.model.received(.openHealth)
        phone.model.isPresented = false
        phone.model.dismissed()

        #expect(!phone.offers.isDeclined())
    }

    /// Alex's phone, after Sam looked at the Apple Health screen and signed out
    /// and Alex signed in.
    private static func phoneAfterSamLooked() async -> HealthModelTests {
        let phone = phone(connectedTo: alex)
        phone.page.member = sam
        await phone.model.refresh()
        await phone.model.received(.openHealth)
        phone.model.offerIfNeeded(on: server.appending(path: "login"))
        phone.page.member = alex
        phone.model.offerIfNeeded(on: server)
        return phone
    }

    @Test(arguments: [TokenIssueError.unreachable, .unexpected])
    func theScreenDoesNotNameWhoSignedOutWhenItCannotAsk(failure: TokenIssueError) async {
        let phone = await Self.phoneAfterSamLooked()
        phone.page.failure = failure

        await phone.model.received(.openHealth)

        #expect(!phone.model.healthLine.contains("Sam"))
    }

    @Test func theScreenDoesNotNameWhoSignedOutWhileItAsks() async {
        let phone = await Self.phoneAfterSamLooked()
        let held = phone.page.holdNextAnswer()
        let opening = Task { await phone.model.received(.openHealth) }
        await held.started.wait()

        #expect(!phone.model.healthLine.contains("Sam"))

        held.released.signal()
        await opening.value
    }

    @Test func aChangeThatCouldNotReachWellnessSaysSoAndChangesNothing() async throws {
        let phone = Self.phone(connectedTo: Self.alex)
        phone.page.member = Self.sam
        await phone.model.refresh()
        await phone.model.received(.openHealth)
        phone.page.failure = .unreachable

        await phone.model.connect()

        #expect(phone.model.error == "Couldn't reach Wellness. Check your connection and try again.")
        #expect(phone.model.otherAccount?.connectedTo == "Alex")
        #expect(try phone.tokens.read() == InMemoryTokenStore.wellFormed)
        #expect(phone.cursors.load() == Data("2".utf8))
    }

    @Test func allowingHealthAccessOnAnotherMembersConnectionConnectsWhoIsSignedIn() async throws {
        let phone = Self.phone(connectedTo: Self.alex, healthAccess: .notRequested)
        phone.page.member = Self.sam
        await phone.model.refresh()

        await phone.model.connect()

        #expect(try phone.tokens.read() == phone.page.issued.first)
        #expect(phone.accounts.load()?.member == Self.sam)
    }

    /// What a phone holds after the app was deleted and installed again: iOS
    /// keeps the Keychain item and clears everything else.
    private static func reinstalled(account: ConnectedAccount? = nil) -> HealthModelTests {
        HealthModelTests(tokens: InMemoryTokenStore(), samples: 3, account: account)
    }

    @Test func connectingOverATokenNobodyIsKnownToOwnMakesOneForWhoIsSignedIn() async {
        let phone = Self.reinstalled()
        phone.page.member = Self.sam
        await phone.model.refresh()

        await phone.model.connect()

        #expect(phone.page.issued.count == 1)
        #expect(await phone.client.tokens == phone.page.issued)
        #expect(phone.accounts.load()?.member == Self.sam)
    }

    @Test func connectingWhenThePageCannotSayWhoIsSignedInSendsNothing() async {
        let phone = Self.reinstalled(account: ConnectedAccount(member: Self.alex, server: Self.server))
        phone.page.member = Self.sam
        phone.page.failure = .unreachable
        await phone.model.refresh()

        await phone.model.connect()

        #expect(await phone.client.received.isEmpty)
        #expect(phone.model.error == "Couldn't reach Wellness. Check your connection and try again.")
    }

    @Test(arguments: [(sam, true), (alex, false)])
    func onlyTheConnectedMembersDisconnectForgetsTheToken(signedIn: Member, staysConnected: Bool) async throws {
        let phone = Self.phone(connectedTo: Self.alex)
        phone.page.member = signedIn
        await phone.model.refresh()

        await phone.model.received(.healthDisconnected)

        #expect(try (phone.tokens.read() != nil) == staysConnected)
        #expect(phone.model.isConnected == staysConnected)
    }

    @Test(arguments: [TokenIssueError.signedOut, .unreachable, .unexpected])
    func aDisconnectKeepsTheTokenWhenThePageCannotSayWhoseItWas(failure: TokenIssueError) async throws {
        let phone = Self.phone(connectedTo: Self.alex)
        phone.page.member = Self.sam
        await phone.model.refresh()
        phone.page.failure = failure

        await phone.model.received(.healthDisconnected)

        #expect(try phone.tokens.read() == InMemoryTokenStore.wellFormed)
    }

    @Test func aDisconnectKeepsTheTokenOfAPhoneThatHasNotLearnedItsMember() async throws {
        let phone = Self.phone(connectedTo: nil, lastOutcome: .failed(.ingest(.unreachable)))
        phone.page.member = Self.sam
        phone.page.lastSyncedAt = Self.lastSync.addingTimeInterval(-3600)
        await phone.model.refresh()

        await phone.model.received(.healthDisconnected)

        #expect(try phone.tokens.read() == InMemoryTokenStore.wellFormed)
    }

    @Test func aLateAnswerToAnOldDisconnectDoesNotForgetTheTokenMadeSince() async throws {
        let phone = Self.phone(connectedTo: Self.alex)
        await phone.model.refresh()
        let held = phone.page.holdNextAnswer()
        let disconnected = Task { await phone.model.received(.healthDisconnected) }
        await held.started.wait()

        await phone.client.reply(FakeIngestClient.refuse(.tokenRefused))
        await phone.model.syncNow()
        await phone.model.connect()
        held.released.signal()
        await disconnected.value

        #expect(try phone.tokens.read() == phone.page.issued.first)
        #expect(phone.model.isConnected)
    }

    @Test func anOlderAnswerAboutWhoIsSignedInDoesNotReplaceANewerOne() async {
        let phone = Self.phone(connectedTo: Self.alex)
        await phone.model.refresh()
        phone.page.member = Self.sam
        let held = phone.page.holdNextAnswer()
        let older = Task { await phone.model.received(.openHealth) }
        await held.started.wait()

        phone.page.member = Self.alex
        await phone.model.received(.openHealth)
        held.released.signal()
        await older.value

        #expect(phone.model.otherAccount == nil)
    }

    // MARK: What is kept, and what the page answers

    @Test func theAccountAndAClearedPlaceSurviveARelaunch() throws {
        let defaults = try #require(UserDefaults(suiteName: "ConnectedAccountTests.\(UUID().uuidString)"))
        let accounts = UserDefaultsConnectedAccountStore(defaults: defaults)
        let cursors = UserDefaultsCursorStore(defaults: defaults)
        #expect(accounts.load() == nil)
        cursors.save(Data("2".utf8))

        let account = ConnectedAccount(member: Self.sam, server: Self.server)
        accounts.save(account)
        cursors.clear()

        #expect(UserDefaultsConnectedAccountStore(defaults: defaults).load() == account)
        #expect(UserDefaultsCursorStore(defaults: defaults).load() == nil)
    }

    // One for all the cases, because each new one starts a web process.
    private static let webView = WKWebView()

    /// Runs one of the app's scripts in a web view whose `fetch` answers `body`.
    private func run(_ script: String, status: Int, body: String) async throws -> Any? {
        try await Self.webView.callAsyncJavaScript(
            "const fetch = async () => new Response(body, { status });\n" + script,
            arguments: ["url": "https://health.example.org/api", "status": status, "body": body],
            contentWorld: .world(name: "wellness-app")
        )
    }

    private nonisolated static let token = InMemoryTokenStore.wellFormed

    @Test(arguments: [
        (#"{"token":"\#(token)","createdAt":"2027-01-01T00:00:00.000Z","member":{"id":2,"name":"Sam"}}"#, sam),
        (#"{"token":"\#(token)","createdAt":"2027-01-01T00:00:00.000Z"}"#, nil),
    ])
    func theTokenScriptGivesTheTokenAndItsMemberWhenTheServerNamesOne(body: String, member: Member?) async throws {
        let reply = try await run(WebBridge.issueTokenScript, status: 201, body: body)

        #expect(try issuedToken(fromReply: reply) == IssuedToken(token: Self.token, member: member))
    }

    @Test(arguments: [
        (#"{"lastSyncedAt":"2026-12-24T15:04:05.000Z"}"#, lastSync),
        (#"{"lastSyncedAt":null}"#, nil),
        ("null", nil),
    ])
    func theSignedInScriptGivesTheMemberAndTheirLastSync(syncToken: String, lastSyncedAt: Date?) async throws {
        let body = #"{"user":{"id":2,"name":"Sam","syncToken":\#(syncToken)},"message":"Account"}"#

        let reply = try await run(WebBridge.signedInMemberScript, status: 200, body: body)

        #expect(try signedInMember(fromReply: reply) == SignedInMember(member: Self.sam, lastSyncedAt: lastSyncedAt))
    }

    @Test(arguments: [(200, TokenIssueError.signedOut), (503, .unexpected)])
    func aPageWithNoMemberIsSignedOutAndAFailureIsNot(status: Int, error: TokenIssueError) async throws {
        let reply = try await run(WebBridge.signedInMemberScript, status: status, body: #"{"user":null}"#)

        #expect(throws: error) { try signedInMember(fromReply: reply) }
    }
}
