import Foundation
import LuluCore

/// v0.18 personal-tool sync between MY devices (spec 2026-10-12 §2.2, upgrade-compat §17):
/// `/pairs/{code}/tools/{seat}/eyedrops`. Only this seat's devices read or write it (TA's app never does). Requests (on 噜噜中转 over the room's socket since v0.29.1),
/// no stream: settings are read at launch / every 10 min / when the 小工具 tab opens, today's check-ins right before a
/// reminder is shown. Every call throws on failure; the caller queues the write in `eyedropsPending`.
/// Hosted relay (DESIGN §2.3): every leaf object (`settings`, `days/{day}/{HHmm}`) is a sealed `{n, c}` bound to its path;
/// a leaf that does not open reads as absent. Self-hosted: unchanged.
public final class ToolsSync: Sendable {
    public let client: FirebaseClient
    public let pair: String
    public let seat: Role
    private let session: URLSession

    /// Writes / settings reads give up after 5 s; the read right before a reminder after 3 s (then the local copy rules).
    public static let timeout: TimeInterval = 5
    public static let dayTimeout: TimeInterval = 3

    public init(client: FirebaseClient, pair: String? = nil, seat: Role, session: URLSession = .shared) {
        self.client = client
        self.pair = pair ?? client.pairCode
        self.seat = seat
        self.session = session
    }

    private var sealer: Sealer? { client.sealer }
    private func leafPath(_ sub: String) -> String { "tools/\(seat.rawValue)/eyedrops/\(sub)" }

    /// Hosted: the leaf at `sub` sealed; self-hosted: as is.
    private func sealed(_ sub: String, _ value: Any) throws -> Any {
        guard let sealer else { return value }
        return try sealer.sealLeaf(path: leafPath(sub), value: value)
    }

    /// Hosted: the leaf at `sub` opened (nil when it does not open); self-hosted: as is.
    private func opened(_ sub: String, _ value: Any?) -> Any? {
        guard let sealer, let value, !(value is NSNull) else { return value }
        guard let v = sealer.openLeaf(path: leafPath(sub), value: value) else { client.droppedEnvelopes.add("tools"); return nil }
        return v
    }

    private func url(_ sub: String, query: String? = nil) throws -> URL {
        try FirebaseClient.url(databaseURL: client.databaseURL, pairCode: pair, path: "tools/\(seat.rawValue)/eyedrops/\(sub)", query: query)
    }

    private func send(_ method: String, _ sub: String, query: String? = nil, body: Any? = nil,
                      timeout: TimeInterval = ToolsSync.timeout) async throws -> Data {
        var req = URLRequest(url: try url(sub, query: query))
        req.httpMethod = method
        req.timeoutInterval = timeout
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data, response: URLResponse
        if session === client.room.session {
            // v0.29.1: through the room like every other request — on 噜噜中转 that is the room's WebSocket (a frame
            // instead of a Worker + Durable Object request each); the gate is checked and noted there.
            (data, response) = try await client.room.exchange(req)
        } else {
            try client.room.gate.check(req.url!)   // v0.25.1: not while the relay holds us off
            (data, response) = try await session.data(for: req)
            client.room.gate.note(response, body: data)
        }
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) { throw FirebaseError.http(http.statusCode) }
        return data
    }

    private static func json(_ data: Data) -> Any? { try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) }

    /// nil = never written (or unreadable: decoding is tolerant, a bad node reads as nothing).
    public func getSettings() async throws -> EyeDropsSettings? {
        EyeDropsSettings(json: opened("settings", Self.json(try await send("GET", "settings"))))
    }

    /// The whole settings object (last writer wins by `at`, decided by the caller).
    public func putSettings(_ s: EyeDropsSettings) async throws {
        _ = try await send("PUT", "settings", body: try sealed("settings", s.json))
    }

    /// Check-ins of one local day (`yyyy-MM-dd`): `HHmm` → done.
    public func getDay(_ day: String) async throws -> [String: EyeDropsMark] {
        var raw = Self.json(try await send("GET", "days/\(day)", timeout: Self.dayTimeout))
        if sealer != nil, let slots = raw as? [String: Any] {
            raw = slots.reduce(into: [String: Any]()) { out, kv in out[kv.key] = opened("days/\(day)/\(kv.key)", kv.value) }
        }
        return EyeDrops.decodeDays(json: [day: raw ?? NSNull()])[day] ?? [:]
    }

    /// One leaf `days/{day}/{HHmm}` = `{"done", "device"}` (idempotent).
    public func putDone(day: String, slot: String, device: String, done: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) async throws {
        _ = try await send("PUT", "days/\(day)/\(slot)", body: try sealed("days/\(day)/\(slot)", ["done": done, "device": device] as [String: Any]))
    }

    /// Undo: removes the leaf (the caller only deletes check-ins this device wrote).
    public func deleteDone(day: String, slot: String) async throws {
        _ = try await send("DELETE", "days/\(day)/\(slot)")
    }

    /// §42: the day keys stored (`GET …/days?shallow=true`: keys only, no check-ins downloaded, nothing to open).
    public func listDays() async throws -> [String] {
        let v = Self.json(try await send("GET", "days", query: "shallow=true"))
        return (v as? [String: Any]).map { Array($0.keys) } ?? []
    }

    /// §42: removes whole days (`PATCH …/days {day: null, …}`, 100 per request). Malformed keys are skipped.
    public func deleteDays(_ days: [String]) async throws {
        let keys = days.filter { LocalClock.parseDay($0) != nil }
        for start in stride(from: 0, to: keys.count, by: 100) {
            let chunk = keys[start..<min(start + 100, keys.count)]
            _ = try await send("PATCH", "days", body: Dictionary(uniqueKeysWithValues: chunk.map { ($0, NSNull()) }))
        }
    }
}
