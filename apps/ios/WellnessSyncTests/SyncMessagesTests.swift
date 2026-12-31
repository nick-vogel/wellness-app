import Foundation
import Testing
@testable import WellnessSync

// The words the app shows for each sync outcome (wellness#58 AC3, wellness#59).
// Every failure says nothing was lost, because the cursors stayed put.
// The layout around them has no test; the Simulator check sees it.
struct SyncMessagesTests {
    private static let nothingLost = " Nothing was lost. The next sync sends everything since the last good one."

    @Test(arguments: [
        (SyncFailure.ingest(.tokenRefused), "Apple Health was disconnected from your account. Connect it again to keep syncing."),
        (.ingest(.unreachable), "Couldn't reach Wellness. Check your connection and try again."),
        (.ingest(.server(status: 503)), "Wellness had a problem saving. Try again in a minute."),
        (.ingest(.unexpectedResponse), "Wellness sent back something unexpected. Try again."),
        (.ingest(.badRequest(message: "weights must be an array.")), "Wellness refused the request: weights must be an array."),
        (.ingest(.badRequest(message: nil)), "Wellness refused the request."),
        (.ingest(.unencodable), "Wellness couldn't prepare the health data to send. Try again."),
        (.healthLocked, "Apple Health is locked. Unlock your iPhone and try again."),
        (.healthUnreadable, "Apple Health couldn't be read. Try again."),
        (.tokenUnreadable, "Wellness couldn't read its saved Apple Health connection. Try again."),
    ])
    func eachFailureNamesItsCauseAndSaysNothingWasLost(failure: SyncFailure, cause: String) {
        #expect(SyncMessages.outcome(.failed(failure)) == cause + Self.nothingLost)
    }

    @Test func noTokenAsksToConnect() {
        #expect(SyncMessages.outcome(.failed(.noToken)) == "Connect Apple Health first.")
    }

    @Test func onlyAConnectedPhoneIsToldItSyncsOnItsOwn() {
        #expect(SyncMessages.health(.requested, isConnected: true).contains("sync on their own"))
        #expect(
            SyncMessages.health(.requested, isConnected: false)
                == SyncMessages.health(.notRequested, isConnected: false)
        )
    }

    @Test func oneSentWeightIsSingular() {
        #expect(SyncMessages.outcome(.synced(SyncCounts(sent: 1, created: 1, firstSync: false))) == "1 new weight sent.")
    }

    @Test func severalSentWeightsArePlural() {
        #expect(SyncMessages.outcome(.synced(SyncCounts(sent: 2, created: 2, firstSync: true))) == "2 new weights sent.")
    }

    @Test func activityDaysUseSingularAndPluralCopy() {
        #expect(SyncMessages.outcome(.synced(SyncCounts(daysSent: 1, daysCreated: 1, firstSync: false))) == "1 day of activity sent.")
        #expect(SyncMessages.outcome(.synced(SyncCounts(daysSent: 3, daysCreated: 3, firstSync: false))) == "3 days of activity sent.")
    }

    @Test func weightsAndActivityDaysCombineCleanly() {
        #expect(
            SyncMessages.outcome(.synced(SyncCounts(sent: 2, created: 2, daysSent: 1, daysCreated: 1, firstSync: true)))
                == "2 new weights and 1 day of activity sent."
        )
        #expect(
            SyncMessages.outcome(.synced(SyncCounts(sent: 1, created: 1, daysSent: 2, daysCreated: 2, firstSync: false)))
                == "1 new weight and 2 days of activity sent."
        )
    }

    @Test func refusedWeightsAreCountedApart() {
        #expect(
            SyncMessages.outcome(.synced(SyncCounts(sent: 3, created: 2, refused: 1, firstSync: false)))
                == "3 sent, 1 refused by Wellness."
        )
    }

    @Test func refusedDailyTotalsAreIncludedInTheRefusedCount() {
        #expect(
            SyncMessages.outcome(.synced(SyncCounts(sent: 1, created: 1, daysSent: 2, daysCreated: 1, daysRefused: 1, firstSync: false)))
                == "3 sent, 1 refused by Wellness."
        )
    }

    @Test func aLaterSyncWithNothingNewSaysSo() {
        #expect(SyncMessages.outcome(.synced(SyncCounts(firstSync: false))) == "No new health data.")
    }

    @Test func aFirstSyncThatFindsNothingPointsAtTheHealthPermission() {
        #expect(
            SyncMessages.outcome(.synced(SyncCounts(firstSync: true)))
                == "No health data found in Apple Health. If you have some, Wellness may not be allowed to read it. Open Settings, then Privacy & Security, then Health, then Wellness."
        )
    }

    @Test func neverSyncedSaysSo() {
        #expect(SyncMessages.lastSynced(nil) == "Not synced yet")
    }
}
