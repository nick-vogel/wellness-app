import Foundation
import Testing
@testable import WellnessSync

// The request the app sends and how it reads each refusal
// (docs/specs/health-sync-api.md, "POST /api/health-sync/ingest" and
// "Refusals of the whole request"). The real network is covered by the
// Simulator check in apps/ios/README.md, not here.
struct IngestClientTests {
    private let token = "wsync_" + String(repeating: "A", count: 43)

    private struct UnknownTransportError: Error {}

    @Test func theRequestPostsJSONToTheIngestPathWithTheBearerToken() throws {
        let payload = IngestPayload(samples: [WeightSample(startDate: Date(timeIntervalSince1970: 0), kilograms: 80)])

        let request = try makeIngestRequest(
            serverURL: try #require(URL(string: "http://localhost:3101")),
            token: token,
            payload: payload
        )

        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "http://localhost:3101/api/health-sync/ingest")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(request.timeoutInterval == 20)
        let bytes = try #require(request.httpBody)
        let body = try #require(try JSONSerialization.jsonObject(with: bytes) as? [String: [[String: Any]]])
        #expect(body["weights"]?.first?["recordedAt"] as? String == "1970-01-01T00:00:00.000Z")
        #expect(body["weights"]?.first?["weightKg"] as? Double == 80)
    }

    @Test func a401IsARefusedToken() {
        let body = Data(#"{ "error": "Sync token missing, wrong or revoked." }"#.utf8)

        #expect(classify(status: 401, body: body, sentWeights: 1) == .failure(.tokenRefused))
    }

    @Test(arguments: [500, 503])
    func a5xxIsAServerProblem(status: Int) {
        let body = Data(#"{ "error": "Sync failed. Try again." }"#.utf8)

        #expect(classify(status: status, body: body, sentWeights: 1) == .failure(.server(status: status)))
    }

    @Test func a400CarriesTheServersError() {
        let body = Data(#"{ "error": "Send at most 500 weight samples per request." }"#.utf8)

        #expect(
            classify(status: 400, body: body, sentWeights: 501)
                == .failure(.badRequest(message: "Send at most 500 weight samples per request."))
        )
    }

    @Test func a400WithNonJSONBodyHasNoMessage() {
        let body = Data("<html>Bad Request</html>".utf8)

        #expect(classify(status: 400, body: body, sentWeights: 1) == .failure(.badRequest(message: nil)))
    }

    @Test(arguments: [403, 404])
    func anUnexpectedHTTPStatusIsUnexpectedResponse(status: Int) {
        #expect(classify(status: status, body: Data(), sentWeights: 1) == .failure(.unexpectedResponse))
    }

    @Test(arguments: [URLError.Code.cannotConnectToHost, .notConnectedToInternet, .timedOut, .cancelled])
    func aConnectionFailureIsUnreachable(code: URLError.Code) {
        #expect(IngestError(transport: URLError(code)) == .unreachable)
    }

    @Test func cancellationAndUnknownTransportErrorsMapDistinctly() {
        #expect(IngestError(transport: CancellationError()) == .unreachable)
        #expect(IngestError(transport: UnknownTransportError()) == .unexpectedResponse)
    }

    @Test func nonFiniteValuesFailToEncodeARequest() throws {
        let url = try #require(URL(string: "http://localhost:3101"))
        let badWeight = IngestPayload(samples: [WeightSample(startDate: Date(timeIntervalSince1970: 0), kilograms: .nan)])
        let badEnergy = IngestPayload(
            samples: [],
            dailyTotals: [DailyTotal(dayStart: Date(timeIntervalSince1970: 0), activeEnergyKcal: .infinity, steps: nil)],
            timeZone: "UTC"
        )

        #expect(throws: (any Error).self) {
            try makeIngestRequest(serverURL: url, token: token, payload: badWeight)
        }
        #expect(throws: (any Error).self) {
            try makeIngestRequest(serverURL: url, token: token, payload: badEnergy)
        }
    }
}
