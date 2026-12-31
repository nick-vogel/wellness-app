import Foundation

/// Why a batch was not accepted. Each one leaves the cursors where they were,
/// so the next sync sends the batch again.
enum IngestError: Error, Equatable, Codable, Sendable {
    case tokenRefused
    case unreachable
    case server(status: Int)
    case badRequest(message: String?)
    /// A response that is not the ingest's 200, or a 200 whose counts do not
    /// match what was sent, such as a captive portal or proxy page.
    case unexpectedResponse
    /// The batch could not be encoded as JSON. JSONEncoder fails only on a
    /// non-finite number, which HealthKit does not hand out.
    case unencodable

    init(transport error: any Error) {
        self = (error is URLError || error is CancellationError) ? .unreachable : .unexpectedResponse
    }
}

protocol IngestClient: Sendable {
    func send(_ payload: IngestPayload, token: String) async throws(IngestError) -> IngestSummary
}

func makeIngestRequest(serverURL: URL, token: String, payload: IngestPayload) throws -> URLRequest {
    var request = URLRequest(
        url: serverURL.appending(path: "api/health-sync/ingest"),
        // Short enough for a blackholed socket to fail inside a background wake window.
        timeoutInterval: 20
    )
    request.httpMethod = "POST"
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try payload.jsonData()
    return request
}

/// Reads one ingest response. A 200 is accepted only when it accounts for
/// every weight and every daily total sent.
func classify(
    status: Int,
    body: Data,
    sentWeights: Int,
    sentDailyTotals: Int = 0
) -> Result<IngestSummary, IngestError> {
    switch status {
    case 200:
        guard
            let decoded = try? JSONDecoder().decode(IngestResponseBody.self, from: body),
            let syncedAt = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(decoded.syncedAt),
            decoded.weights.received == sentWeights,
            decoded.weights.results.count == sentWeights,
            decoded.dailyTotals.received == sentDailyTotals,
            decoded.dailyTotals.results.count == sentDailyTotals
        else { return .failure(.unexpectedResponse) }
        let weights = decoded.weights
        let daily = decoded.dailyTotals
        return .success(IngestSummary(
            syncedAt: syncedAt,
            received: weights.received,
            created: weights.created,
            updated: weights.updated,
            unchanged: weights.unchanged,
            deleted: weights.deleted,
            rejected: weights.rejected,
            dailyTotalsReceived: daily.received,
            dailyTotalsCreated: daily.created,
            dailyTotalsUpdated: daily.updated,
            dailyTotalsUnchanged: daily.unchanged,
            dailyTotalsRejected: daily.rejected
        ))
    case 401:
        return .failure(.tokenRefused)
    case 400:
        let message = (try? JSONDecoder().decode(IngestErrorBody.self, from: body))?.error
        return .failure(.badRequest(message: message))
    case 500...599:
        return .failure(.server(status: status))
    default:
        return .failure(.unexpectedResponse)
    }
}

struct URLSessionIngestClient: IngestClient {
    let serverURL: URL
    private let session: URLSession

    init(serverURL: URL) {
        self.serverURL = serverURL
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.waitsForConnectivity = false
        session = URLSession(configuration: configuration)
    }

    func send(_ payload: IngestPayload, token: String) async throws(IngestError) -> IngestSummary {
        let request: URLRequest
        do {
            request = try makeIngestRequest(serverURL: serverURL, token: token, payload: payload)
        } catch {
            throw .unencodable
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw IngestError(transport: error)
        }
        guard let http = response as? HTTPURLResponse else { throw .unexpectedResponse }
        return try classify(
            status: http.statusCode,
            body: data,
            sentWeights: payload.weights.count,
            sentDailyTotals: payload.dailyTotals.count
        ).get()
    }
}
