import Foundation
import LuluCore

/// v0.30 自定义提醒 sync between MY devices (docs/upgrade-compat.md §39), like `ToolsSync` for eye drops:
/// `/pairs/{code}/tools/{seat}/reminders/items/{id}` (one reminder each, last writer wins) and `…/occ/{id}` (the latest
/// occurrence: shown / done / snoozed). Only this seat's devices read or write it. Plain REST, no stream. Every call
/// throws on failure. Hosted relay: every leaf is a sealed `{n, c}` bound to its own path; a leaf that does not open
/// reads as absent. Self-hosted: plain JSON (the Firebase rules already allow anything under `pairs/$code`).
public final class CustomRemindersSync: Sendable {
    public let client: FirebaseClient
    public let pair: String
    public let seat: Role
    private let session: URLSession

    public static let timeout: TimeInterval = ToolsSync.timeout
    public static let occTimeout: TimeInterval = ToolsSync.dayTimeout

    public init(client: FirebaseClient, pair: String? = nil, seat: Role, session: URLSession = .shared) {
        self.client = client
        self.pair = pair ?? client.pairCode
        self.seat = seat
        self.session = session
    }

    private var base: String { "tools/\(seat.rawValue)/reminders" }
    private var sealer: Sealer? { client.sealer }

    private func sealed(_ sub: String, _ value: Any) throws -> Any {
        guard let sealer else { return value }
        return try sealer.sealLeaf(path: "\(base)/\(sub)", value: value)
    }

    private func opened(_ sub: String, _ value: Any?) -> Any? {
        guard let sealer, let value, !(value is NSNull) else { return value }
        guard let v = sealer.openLeaf(path: "\(base)/\(sub)", value: value) else { client.droppedEnvelopes.add("tools"); return nil }
        return v
    }

    private func send(_ method: String, _ sub: String?, body: Any? = nil, timeout: TimeInterval = CustomRemindersSync.timeout) async throws -> Data {
        let path = sub.map { "\(base)/\($0)" } ?? base
        var req = URLRequest(url: try FirebaseClient.url(databaseURL: client.databaseURL, pairCode: pair, path: path))
        req.httpMethod = method
        req.timeoutInterval = timeout
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data, response: URLResponse
        if session === client.room.session {
            // Like ToolsSync (v0.29.1): through the room — on 噜噜中转 a frame on the room's WebSocket; gate checked there.
            (data, response) = try await client.room.exchange(req)
        } else {
            try client.room.gate.check(req.url!)
            (data, response) = try await session.data(for: req)
            client.room.gate.note(response, body: data)
        }
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) { throw FirebaseError.http(http.statusCode) }
        return data
    }

    private static func json(_ data: Data) -> Any? { try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) }

    private func openChildren(_ folder: String, _ raw: Any?) -> [String: Any] {
        guard let d = raw as? [String: Any] else { return [:] }
        var out: [String: Any] = [:]
        for (k, v) in d { if let o = opened("\(folder)/\(k)", v), !(o is NSNull) { out[k] = o } }
        return out
    }

    /// The whole list and every occurrence record (leaves opened; absent = empty).
    public func getAll() async throws -> (items: [String: Any], occ: [String: Any]) {
        let root = Self.json(try await send("GET", nil)) as? [String: Any] ?? [:]
        return (openChildren("items", root["items"]), openChildren("occ", root["occ"]))
    }

    public func putItem(_ id: String, _ leaf: [String: Any]) async throws {
        _ = try await send("PUT", "items/\(id)", body: try sealed("items/\(id)", leaf))
    }

    /// Removes a reminder's leaf and its occurrence record (pruning an old tombstone).
    public func deleteItem(_ id: String) async throws {
        _ = try await send("DELETE", "items/\(id)")
        _ = try await send("DELETE", "occ/\(id)")
    }

    /// The occurrence record of one reminder (nil = none); 3 s timeout (the read right before a bubble).
    public func getOcc(_ id: String) async throws -> Any? {
        let v = opened("occ/\(id)", Self.json(try await send("GET", "occ/\(id)", timeout: Self.occTimeout)))
        return v is NSNull ? nil : v
    }

    public func putOcc(_ id: String, _ leaf: [String: Any]) async throws {
        _ = try await send("PUT", "occ/\(id)", body: try sealed("occ/\(id)", leaf))
    }
}
