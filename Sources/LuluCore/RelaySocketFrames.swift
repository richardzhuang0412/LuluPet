import Foundation

/// v0.27 「连接方式升级」: the frames of a room's WebSocket on 噜噜中转 (relay/core/socket.js; goldens:
/// relay/spec/ws-frames.json). Pure helpers: URLs, client frames, server frames, refusals, the fallback decision.
/// The socket itself is `RoomSocket` (LuluSync).
public enum RelaySocketFrames {
    /// The socket of a room: `<base>/<section>/<id>/ws` with http → ws, https → wss. nil = not a relay URL.
    public static func socketURL(databaseURL: String, section: String, id: String) -> URL? {
        var base = databaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        while base.hasSuffix("/") { base.removeLast() }
        if base.hasPrefix("https://") { base = "wss://" + base.dropFirst("https://".count) }
        else if base.hasPrefix("http://") { base = "ws://" + base.dropFirst("http://".count) }
        else { return nil }
        let code = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        guard let url = URL(string: "\(base)/\(section)/\(code)/ws"), url.host != nil else { return nil }
        return url
    }

    /// A REST URL of the room (`<base>/<section>/<id>/<path>.json?<query>`, or `<base>/<section>/<id>.json`) back to
    /// the frame's `path` (decoded, relative to the room; "" = the room) and `query` (as sent, percent-encoded).
    /// nil = not a URL of this room.
    public static func route(_ url: URL, databaseURL: String, section: String, id: String) -> (path: String, query: String?)? {
        var base = databaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        while base.hasSuffix("/") { base.removeLast() }
        let code = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let room = "\(base)/\(section)/\(code)"
        var s = url.absoluteString
        var query: String?
        if let q = s.firstIndex(of: "?") {
            query = String(s[s.index(after: q)...])
            if query?.isEmpty == true { query = nil }
            s = String(s[..<q])
        }
        guard s.hasSuffix(".json") else { return nil }
        s.removeLast(".json".count)
        if s == room { return ("", query) }
        guard s.hasPrefix(room + "/") else { return nil }
        let rest = s.dropFirst(room.count + 1)
        let segs = rest.split(separator: "/", omittingEmptySubsequences: true).map { String($0).removingPercentEncoding ?? String($0) }
        return (segs.joined(separator: "/"), query)
    }

    /// A client frame (sorted keys; relay/core/socket.js). `op`: get / put / patch / post / delete / sub / unsub.
    public static func frame(op: String, id: Int, path: String? = nil, query: String? = nil, body: Any? = nil, hasBody: Bool = false,
                             ifMatch: String? = nil, etag: Bool = false, sub: Int? = nil) throws -> Data {
        var f: [String: Any] = ["op": op, "id": id]
        if let path { f["path"] = path }
        if let query, !query.isEmpty { f["query"] = query }
        if hasBody { f["body"] = body ?? NSNull() }
        if let ifMatch { f["ifMatch"] = ifMatch }
        if etag { f["etag"] = true }
        if let sub { f["sub"] = sub }
        return try JSONSerialization.data(withJSONObject: f, options: [.sortedKeys, .fragmentsAllowed])
    }

    /// The frame for a REST request of the room (method, URL, JSON body, `if-match` / `X-Firebase-ETag` headers).
    public static func frame(for req: URLRequest, id: Int, databaseURL: String, section: String, id roomId: String) throws -> Data? {
        guard let url = req.url, let r = route(url, databaseURL: databaseURL, section: section, id: roomId) else { return nil }
        let method = (req.httpMethod ?? "GET").uppercased()
        guard let op = ["GET": "get", "PUT": "put", "PATCH": "patch", "POST": "post", "DELETE": "delete"][method] else { return nil }
        var body: Any?
        let hasBody = op == "put" || op == "patch" || op == "post"
        if hasBody, let data = req.httpBody, !data.isEmpty {
            guard let b = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else { return nil }
            body = b
        }
        return try frame(op: op, id: id, path: r.path, query: r.query, body: body, hasBody: hasBody,
                         ifMatch: req.value(forHTTPHeaderField: "if-match"),
                         etag: req.value(forHTTPHeaderField: "X-Firebase-ETag") == "true")
    }

    /// A frame from the relay.
    public enum ServerFrame: Equatable {
        /// The answer to frame `id`: `body` is its JSON text ("null" when there is none).
        case ack(id: Int, status: Int, body: String, etag: String?, retryAfter: Int?)
        /// A subscription's event; `data` is the JSON text of `{path, data}` (what an SSE `data:` line carries).
        case event(sub: Int, event: String, data: String)
        case pong
    }

    public static func parse(_ text: String) -> ServerFrame? {
        guard let obj = (try? JSONSerialization.jsonObject(with: Data(text.utf8), options: [])) as? [String: Any] else { return nil }
        if obj["op"] as? String == "pong" { return .pong }
        if let sub = (obj["sub"] as? NSNumber)?.intValue, let ev = obj["ev"] as? String {
            // The relay writes {"sub":N,"ev":"…","data":<data>}: keep the data's own bytes when the frame has that shape.
            let prefix = "{\"sub\":\(sub),\"ev\":\(jsonString(ev)),\"data\":"
            if text.hasPrefix(prefix), text.hasSuffix("}") {
                return .event(sub: sub, event: ev, data: String(text.dropFirst(prefix.count).dropLast()))
            }
            return .event(sub: sub, event: ev, data: json(obj["data"] ?? NSNull()))
        }
        if let id = (obj["id"] as? NSNumber)?.intValue, let status = (obj["status"] as? NSNumber)?.intValue {
            return .ack(id: id, status: status, body: json(obj["body"] ?? NSNull()), etag: obj["etag"] as? String,
                        retryAfter: (obj["retryAfter"] as? NSNumber)?.intValue)
        }
        return nil
    }

    private static func json(_ v: Any) -> String {
        guard let d = try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed, .withoutEscapingSlashes]) else { return "null" }
        return String(decoding: d, as: UTF8.self)
    }
    private static func jsonString(_ s: String) -> String { json(s) }

    /// A socket the relay closed right after opening it with 4000 + HTTP status (it refused the socket): the status
    /// and `retryAfter` from the reason (JSON `{"retryAfter": s}`). nil = an ordinary close.
    public static func refusal(closeCode: Int, reason: String?) -> (status: Int, retryAfter: Int?)? {
        guard (4000...4999).contains(closeCode) else { return nil }
        var ra: Int?
        if let reason, let d = reason.data(using: .utf8),
           let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] {
            ra = (o["retryAfter"] as? NSNumber)?.intValue
        }
        return (closeCode - 4000, ra)
    }

    /// What a failed socket open means.
    public enum OpenVerdict: Equatable {
        /// This relay has no sockets (an older relay: 404 / 426 / 400 / 403 / 405 / 501): REST + SSE for this run.
        case noSockets
        /// The relay answered busy (429 / 5xx): its hold applies (RelayGate); try the socket again later.
        case busy
        /// The socket could not be opened but REST works (a proxy that blocks WebSockets) twice in a row: REST + SSE
        /// for this run.
        case blocked
        /// Unknown yet (network down, or the first blocked open): this request goes over REST, try again later.
        case retryLater
    }

    /// `status` = the HTTP status of a refused upgrade (nil = none, the connection failed); `probeUp` = whether a
    /// plain `GET /_relay/health` worked right after (nil = not asked); `failedWhileUp` = such opens in a row so far.
    /// Returns the verdict and the new count.
    public static func afterFailedOpen(status: Int?, probeUp: Bool?, failedWhileUp: Int) -> (OpenVerdict, Int) {
        if let s = status {
            if [400, 403, 404, 405, 426, 501].contains(s) { return (.noSockets, 0) }
            if s == 429 || s >= 500 { return (.busy, failedWhileUp) }
        }
        guard probeUp == true else { return (.retryLater, failedWhileUp) }
        let n = failedWhileUp + 1
        return (n >= 2 ? .blocked : .retryLater, n)
    }

    /// Liveness: a protocol ping only after this long without hearing anything (acks, events, pongs)…
    public static let pingAfterSilence: TimeInterval = 60
    /// …and the socket is dead when no pong came within this.
    public static let pongTimeout: TimeInterval = 15
    /// Subscriptions get a synthesized `keep-alive` at most this often while the socket is heard (their 90 s
    /// watchdogs stay as they are).
    public static let keepAliveEvery: TimeInterval = 20
    /// An unused socket (no subscription, nothing pending) is closed after this.
    public static let idleClose: TimeInterval = 120
    /// A request waits at most this long for a socket that is still opening, then goes over REST.
    public static let restAfter: TimeInterval = 3
}
