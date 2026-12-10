import Foundation
import LuluCore

/// The transport of one room on a Firebase-REST-compatible server (噜噜中转 or a self-hosted Firebase Realtime
/// Database): `<databaseURL>/<section>/<id>/<path>.json`, REST requests and SSE streams. A pair is the section
/// `pairs` (id = pair code or routing id), a group `groups` (id = routing id). Sealing is the caller's job (`sealer`
/// is carried for it); this type only moves bytes, so the pair wire format stays exactly what FirebaseClient wrote
/// before it was factored out (SelfHostedWire.golden, HostedWire.golden).
public struct SealedRoom: Sendable {
    public static let pairs = "pairs"
    public static let groups = "groups"

    public let databaseURL: String
    public let section: String
    public let id: String
    /// The room's sealer (hosted pairs, every group); nil = a self-hosted pair (plaintext wire format).
    public let sealer: Sealer?
    let session: URLSession

    public init(databaseURL: String, section: String, id: String, sealer: Sealer?, session: URLSession = .shared) {
        self.databaseURL = databaseURL
        self.section = section
        self.id = id
        self.sealer = sealer
        self.session = session
    }

    /// The answer to a request whose status the caller wants to see (conditional writes: 412).
    public struct Response: Sendable {
        public var status: Int
        public var body: Data
        public var etag: String?
    }

    // MARK: URLs

    /// `<normalized databaseURL>/<section>/<id>/<path>.json?<query>`. `query` must already be percent-encoded.
    public static func url(databaseURL: String, section: String, id: String, path: String, query: String? = nil) throws -> URL {
        var base = databaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        while base.hasSuffix("/") { base.removeLast() }
        let code = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        var s = "\(base)/\(section)/\(code)/\(path).json"
        if let query, !query.isEmpty { s += "?" + query }
        guard base.hasPrefix("https://") || base.hasPrefix("http://"),
              let url = URL(string: s), url.host != nil else { throw FirebaseError.badURL }
        return url
    }

    public func url(_ path: String, query: String? = nil) throws -> URL {
        try Self.url(databaseURL: databaseURL, section: section, id: id, path: path, query: query)
    }

    /// The whole room, `<databaseURL>/<section>/<id>.json` (DELETE = everything of the room).
    public static func rootURL(databaseURL: String, section: String, id: String) throws -> URL {
        let u = try url(databaseURL: databaseURL, section: section, id: id, path: "x")
        guard let root = URL(string: String(u.absoluteString.dropLast("/x.json".count)) + ".json") else { throw FirebaseError.badURL }
        return root
    }

    public func rootURL() throws -> URL { try Self.rootURL(databaseURL: databaseURL, section: section, id: id) }

    // MARK: Requests

    /// Sends `req`; a non-2xx answer throws `FirebaseError.http(status)`.
    public func data(for req: URLRequest) async throws -> Data {
        let (body, response) = try await session.data(for: req)
        try Self.checkStatus(response)
        return body
    }

    /// A JSON request at `path` (nil = the whole room) that hands back any status (no throw on 4xx / 5xx).
    public func send(_ method: String, _ path: String?, query: String? = nil, json: Any? = nil, headers: [String: String] = [:],
                     timeout: TimeInterval = 20) async throws -> Response {
        var req = URLRequest(url: try path.map { try url($0, query: query) } ?? rootURL())
        req.httpMethod = method
        req.timeoutInterval = timeout
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys, .fragmentsAllowed])
        }
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        let (body, response) = try await session.data(for: req)
        let http = response as? HTTPURLResponse
        return Response(status: http?.statusCode ?? 200, body: body, etag: http?.value(forHTTPHeaderField: "ETag"))
    }

    /// Like `send`, but a non-2xx answer throws `FirebaseError.http(status)`; returns the decoded JSON (NSNull for null).
    @discardableResult
    public func request(_ method: String, _ path: String?, query: String? = nil, json: Any? = nil, headers: [String: String] = [:],
                        timeout: TimeInterval = 20) async throws -> Any {
        let r = try await send(method, path, query: query, json: json, headers: headers, timeout: timeout)
        guard (200..<300).contains(r.status) else { throw FirebaseError.http(r.status) }
        return (try? JSONSerialization.jsonObject(with: r.body, options: [.fragmentsAllowed])) ?? NSNull()
    }

    static func checkStatus(_ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else { return }
        guard (200..<300).contains(http.statusCode) else { throw FirebaseError.http(http.statusCode) }
    }

    // MARK: Streams

    /// Server-Sent Events from `url()`: every event (keep-alives too, so callers can detect a silent connection),
    /// passed through `open` when given. Ends with `.cancelled` on `cancel` / `auth_revoked`.
    public func eventStream(open: (@Sendable (SSEEvent) -> SSEEvent)? = nil, url makeURL: @escaping @Sendable () throws -> URL) -> AsyncThrowingStream<SSEEvent, Error> {
        let session = session
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var req = URLRequest(url: try makeURL())
                    req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    req.timeoutInterval = 120
                    let (bytes, response) = try await session.bytes(for: req)
                    try Self.checkStatus(response)
                    var parser = SSEParser()
                    var splitter = SSELineSplitter()   // prelaunch-A: `bytes.lines` would also split on U+2028 / U+2029 / U+0085
                    for try await byte in bytes {
                        guard let line = splitter.feed(byte), let ev = parser.feed(line: line) else { continue }
                        if FirebaseDecode.isAuthRevoked(ev) { throw FirebaseError.cancelled }
                        continuation.yield(open?(ev) ?? ev)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// A stream of `path` (`query` percent-encoded).
    public func eventStream(_ path: String, query: String? = nil, open: (@Sendable (SSEEvent) -> SSEEvent)? = nil) -> AsyncThrowingStream<SSEEvent, Error> {
        let room = self
        return eventStream(open: open) { try room.url(path, query: query) }
    }
}
