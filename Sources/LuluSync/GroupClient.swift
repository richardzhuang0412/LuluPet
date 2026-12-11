import Foundation
import LuluCore

/// REST + SSE for one group (`/groups/<routingId>/…`, docs/group-protocol.md §3), on 噜噜中转 or a self-hosted
/// Firebase: the same sealed format on both. Every write is sealed with the group key, every read opened; envelopes
/// that do not open are dropped and counted. Thread-safe (no state besides the counter).
public final class GroupClient: Sendable {
    public let room: SealedRoom
    public let sealer: Sealer
    public let server: ServerKind
    public let dropped = DropCounter()

    /// v0.27: a group on 噜噜中转 uses the room's WebSocket (`RoomSocketPool.forSession`: the app's shared session);
    /// a self-hosted group stays on REST + SSE.
    public init(databaseURL: String, keys: GroupKeys, server: ServerKind, session: URLSession = .shared) {
        sealer = keys.sealer
        self.server = server
        room = SealedRoom(databaseURL: databaseURL, section: SealedRoom.groups, id: keys.routingId, sealer: sealer, session: session,
                          sockets: server == .hosted ? RoomSocketPool.forSession(session) : nil)
    }

    /// Where a group lives: 噜噜中转 (`HostedRelay.url`: `--relay-url`, the profile's `relayURL`, the built-in one) or
    /// its own Firebase (`databaseURL`).
    public static func url(server: ServerKind, databaseURL: String?, defaults: UserDefaults?) -> String {
        server == .hosted ? HostedRelay.url(config: nil, defaults: defaults) : (databaseURL ?? "")
    }

    public static func forConfig(_ c: GroupConfig, defaults: UserDefaults?, session: URLSession = .shared) -> GroupClient? {
        guard let keys = c.keys else { return nil }
        return GroupClient(databaseURL: url(server: c.server, databaseURL: c.databaseURL, defaults: defaults), keys: keys, server: c.server, session: session)
    }

    public static let timeout: TimeInterval = 15

    // MARK: Errors people see

    /// A sentence for an error of a group request (nil = a passing network problem, retried quietly).
    public static func problem(_ error: Error, server: ServerKind) -> String? {
        guard case FirebaseError.http(let code) = error else {
            return (error as? FirebaseError) == .badURL ? "群的服务器地址不对" : nil
        }
        switch (code, server) {
        case (404, .hosted): return "中转还不支持群（中转版本太旧）"
        case (404, .firebase): return "找不到这个 Firebase 数据库，检查一下地址"
        case (401, .firebase), (403, .firebase): return "你们的 Firebase 还没加「群」的规则（见 docs/firebase-setup.md 的 groups 段）"
        case (401, .hosted), (403, .hosted): return "中转拒绝了这个群（可能换了新群码）"
        default: return code >= 500 || code == 429 ? nil : "服务器回了 \(code)"   // v0.25.1: 429 = busy, retried quietly
        }
    }

    // MARK: Members

    /// Slots that have a member record (`members.json?shallow=true`; an optimization only).
    public func takenSlots() async throws -> Set<String> {
        let v = try await room.request("GET", "members", query: "shallow=true", timeout: Self.timeout)
        return Set(((v as? [String: Any]) ?? [:]).keys.filter(GroupSlot.isValid))
    }

    /// Every member that opens (slot → member). Records that do not open are dropped and counted.
    public func members() async throws -> [String: GroupMember] {
        let v = try await room.request("GET", "members", timeout: Self.timeout)
        var out: [String: GroupMember] = [:]
        for (slot, value) in (v as? [String: Any]) ?? [:] {
            if let m = GroupMember.open(slot: slot, value: value, sealer: sealer) { out[slot] = m } else { dropped.add("group member") }
        }
        return out
    }

    /// Claims the first free slot with `if-match: null_etag` (§2): 200 → mine; 412 / 403 → somebody holds it, next.
    /// nil = the group is full.
    public func claimSlot(profile: GroupProfile, k: String, joinedAt: Int64, app: String?) async throws -> GroupMember? {
        let taken = try await takenSlots()
        for slot in GroupSlot.all where !taken.contains(slot) {
            let m = GroupMember(slot: slot, k: k, at: joinedAt, profile: profile, joinedAt: joinedAt, app: app)
            let r = try await room.send("PUT", "members/\(slot)", json: try m.seal(sealer), headers: ["if-match": "null_etag"], timeout: Self.timeout)
            switch GroupSlot.claimStep(status: r.status) {
            case .claimed: return m
            case .next: continue
            case .failed(let s): throw FirebaseError.http(s)
            }
        }
        return nil
    }

    /// Rewrites my own record (profile change; same slot, same `k`).
    public func putMember(_ m: GroupMember) async throws {
        try await room.request("PUT", "members/\(m.slot)", json: try m.seal(sealer), timeout: Self.timeout)
    }

    // MARK: Meta

    public func meta() async throws -> GroupMeta? {
        let v = try await room.request("GET", "meta/name", timeout: Self.timeout)
        if v is NSNull { return nil }
        guard let m = GroupMeta.open(value: v, sealer: sealer) else { dropped.add("group meta"); return nil }
        return m
    }

    public func putMeta(_ m: GroupMeta) async throws {
        try await room.request("PUT", "meta/name", json: try m.seal(sealer), timeout: Self.timeout)
    }

    /// `meta/closed` = `{at}` once the group moved to a new code (nil = open).
    public func closedAt() async throws -> Int64? {
        let v = try await room.request("GET", "meta/closed", timeout: Self.timeout)
        return ((v as? [String: Any])?["at"] as? NSNumber)?.int64Value
    }

    public func close(at: Int64) async throws {
        try await room.request("PUT", "meta/closed", json: ["at": at], timeout: Self.timeout)
    }

    // MARK: Presence

    /// The heartbeat: a PATCH of `presence/<slot>` with `{lastSeen, device?, n, c}` (the `room` child stays).
    public func heartbeat(slot: String, lastSeen: Int64, device: String?, inner: [String: Any], timeout: TimeInterval = GroupClient.timeout) async throws {
        let body = try GroupPresence.sealHeartbeat(slot: slot, lastSeen: lastSeen, device: device, inner: inner, sealer)
        try await room.request("PATCH", "presence/\(slot)", json: body, timeout: timeout)
    }

    public func putRoom(slot: String, _ pos: RoomPos) async throws {
        try await room.request("PUT", "presence/\(slot)/room", json: try pos.seal(slot: slot, sealer), timeout: Self.timeout)
    }

    /// Opens one slot's presence node of the presence stream / a GET.
    public func presence(slot: String, value: Any) -> GroupPresence? {
        guard GroupSlot.isValid(slot), !(value is NSNull) else { return nil }
        guard let p = GroupPresence.open(slot: slot, value: value, sealer: sealer) else { dropped.add("group presence"); return nil }
        if !p.opened { dropped.add("group presence") }
        return p
    }

    public func allPresence() async throws -> [String: GroupPresence] {
        let v = try await room.request("GET", "presence", timeout: Self.timeout)
        var out: [String: GroupPresence] = [:]
        for (slot, value) in (v as? [String: Any]) ?? [:] { if let p = presence(slot: slot, value: value) { out[slot] = p } }
        return out
    }

    /// The whole `presence` node as a stream (heartbeats as `patch` at `/<slot>`, positions as `put` at
    /// `/<slot>/room`, leaves as `put` null). Events are raw; `presence(slot:value:)` opens a node.
    public func presenceStream() -> AsyncThrowingStream<SSEEvent, Error> { room.eventStream("presence") }

    // MARK: Messages

    public func putMessage(_ m: GroupMessage) async throws {
        try await room.request("PUT", "messages/\(m.id)", json: try m.seal(sealer), timeout: Self.timeout)
    }

    /// Messages with `ts > since`, as a stream: the first `put` (path "/") is the backlog.
    public func messageStream(since ts: Int64) -> AsyncThrowingStream<SSEEvent, Error> {
        room.eventStream("messages", query: "orderBy=%22ts%22&startAt=\(ts + 1)")
    }

    public func allMessages(since ts: Int64) async throws -> [GroupMessage] {
        let v = try await room.request("GET", "messages", query: "orderBy=%22ts%22&startAt=\(ts + 1)", timeout: Self.timeout)
        return open(children: (v as? [String: Any]) ?? [:])
    }

    func open(children: [String: Any]) -> [GroupMessage] {
        var out: [GroupMessage] = []
        for (key, value) in children where !(value is NSNull) {   // null = deleted (old messages cleaned on own Firebase)
            if let m = GroupMessage.open(key: key, value: value, sealer: sealer) { out.append(m) } else { dropped.add("group message") }
        }
        return out.sorted { $0.ts == $1.ts ? $0.id < $1.id : $0.ts < $1.ts }
    }

    /// The messages of one message-stream event, and whether it is the backlog (the first `put` at "/").
    public func messages(from ev: SSEEvent) -> (messages: [GroupMessage], backlog: Bool)? {
        guard ev.event == "put" || ev.event == "patch",
              let obj = (try? JSONSerialization.jsonObject(with: Data(ev.data.utf8))) as? [String: Any],
              let path = obj["path"] as? String else { return nil }
        let parts = path.split(separator: "/").map(String.init)
        let data = obj["data"] ?? NSNull()
        switch (parts.count, data) {
        case (0, let d as [String: Any]): return (open(children: d), ev.event == "put")
        case (1, let d as [String: Any]): return (open(children: [parts[0]: d]), false)
        default: return nil   // deletions and nested field writes: nothing to show
        }
    }

    /// Own-Firebase housekeeping (group-protocol §7; the relay does it server-side): deletes messages with
    /// `ts ≤ before`, oldest first, `limit` per round (`orderBy="ts"&endAt=…&limitToFirst=…`, then one PATCH of nulls).
    /// Only the outer `ts` is read, nothing is opened. Returns how many went.
    @discardableResult
    public func deleteMessages(before: Int64, limit: Int = 200, rounds: Int = 5) async throws -> Int {
        var n = 0
        for _ in 0..<rounds {
            let v = try await room.request("GET", "messages", query: "orderBy=%22ts%22&endAt=\(before)&limitToFirst=\(limit)", timeout: Self.timeout)
            let keys = ((v as? [String: Any]) ?? [:]).compactMap { key, value -> String? in
                guard let ts = ((value as? [String: Any])?["ts"] as? NSNumber)?.int64Value, ts <= before else { return nil }
                return key
            }
            if keys.isEmpty { break }
            var body: [String: Any] = [:]
            for k in keys { body[k] = NSNull() }
            try await room.request("PATCH", "messages", json: body, timeout: Self.timeout)
            n += keys.count
            if keys.count < limit { break }
        }
        return n
    }

    // MARK: Read cursor, leaving, deleting

    /// `read/<slot>`: moves forward only (read-modify-write, as pairs do).
    public func advanceRead(slot: String, ts: Int64, device: String?) async throws {
        let v = try await room.request("GET", "read/\(slot)", timeout: Self.timeout)
        let remote = ((v as? [String: Any])?["ts"] as? NSNumber)?.int64Value
        guard remote.map({ ts > $0 }) ?? true else { return }
        try await room.request("PUT", "read/\(slot)", json: GroupRead.payload(ts: ts, device: device, at: Int64(Date().timeIntervalSince1970 * 1000)),
                               timeout: Self.timeout)
    }

    /// Leaving (§2): presence, read cursor, then the member record (messages stay).
    public func removeMember(slot: String) async throws {
        try await room.request("DELETE", "presence/\(slot)", timeout: Self.timeout)
        try await room.request("DELETE", "read/\(slot)", timeout: Self.timeout)
        try await room.request("DELETE", "members/\(slot)", timeout: Self.timeout)
    }

    /// 「删除我们群的数据」: `DELETE /groups/<id>.json` (everything; any member may).
    public func deleteGroup() async throws {
        try await room.request("DELETE", nil, timeout: Self.timeout)
    }
}
