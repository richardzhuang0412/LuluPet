import CryptoKit
import Foundation

// 噜噜客厅 (groups), wire format v1: docs/group-protocol.md is the spec, relay/spec/group-e2e.mjs the reference and
// relay/spec/group-vectors.json the shared bytes (LuluCoreTests checks this file against them). Nothing here logs; a
// group code or key never reaches a log line (`Redact.groupCode`).

/// The group code: `G1-` + 24 characters of `PairCode.alphabet` (120 bits, system CSPRNG), shown as
/// `G1-XXXXXX-XXXXXX-XXXXXX-XXXXXX`. Same alphabet and generator as `R1-` pair codes; the prefix keeps them apart.
public enum GroupCode {
    public static let prefix = "G1"

    /// "g1-abcd ef…" → the 24 secret characters, or nil (R1 codes and old 24-character codes are not group codes).
    public static func parse(_ raw: String) -> String? {
        let s = raw.uppercased().filter { !$0.isWhitespace && $0 != "-" }
        guard s.hasPrefix(prefix) else { return nil }
        let body = String(s.dropFirst(prefix.count))
        return PairCode.isValid(body) ? body : nil
    }

    public static func isValid(_ raw: String) -> Bool { parse(raw) != nil }

    public static func format(secret: String) -> String {
        let chars = Array(secret)
        let groups = stride(from: 0, to: chars.count, by: 6).map { String(chars[$0..<min($0 + 6, chars.count)]) }
        return ([prefix] + groups).joined(separator: "-")
    }

    public static func normalize(_ raw: String) -> String? { parse(raw).map { format(secret: $0) } }

    public static func generate() -> String { format(secret: PairCode.generate()) }

    /// Settings shows `G1-ABCD •••• WXYZ` (like pair codes).
    public static func masked(_ raw: String) -> String {
        guard let code = normalize(raw) else { return "••••" }
        return code.prefix(prefix.count + 1 + 4) + " •••• " + code.suffix(4)
    }

    /// The first group code inside pasted text (an invite line in a chat: 「来噜噜客厅开黑：G1-…（…）」), normalized.
    public static func find(in text: String) -> String? {
        if let whole = normalize(text) { return whole }
        guard let re = try? NSRegularExpression(pattern: "[Gg]1(?:[\\s-]*[A-Za-z0-9]){24}") else { return nil }
        let ns = text as NSString
        for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            if let code = normalize(ns.substring(with: m.range)) { return code }
        }
        return nil
    }
}

/// Keys of a group (docs/group-protocol.md §1): the routing id is the room on the server, the AES-256-GCM key never
/// leaves the device. Printing / dumping this type shows neither.
public struct GroupKeys: Sendable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public static let routeInfo = "lulupet/group-route/v1"
    public static let keyInfo = "lulupet/group-e2e/v1"
    public static let aadPrefix = "lulupet/group-e2e/v1"

    public let routingId: String
    let key: SymmetricKey

    public init(secret: String) {
        let ikm = SymmetricKey(data: Data(secret.utf8))
        let route = HKDF<SHA256>.deriveKey(inputKeyMaterial: ikm, salt: PairKeys.salt, info: Data(Self.routeInfo.utf8), outputByteCount: 20)
        routingId = route.withUnsafeBytes { Base32.lower(Array($0)) }
        key = HKDF<SHA256>.deriveKey(inputKeyMaterial: ikm, salt: PairKeys.salt, info: Data(Self.keyInfo.utf8), outputByteCount: 32)
    }

    public init?(code: String) {
        guard let secret = GroupCode.parse(code) else { return nil }
        self.init(secret: secret)
    }

    /// The sealer of this group (AAD prefix `lulupet/group-e2e/v1`, paths relative to `/groups/<routingId>/`).
    public var sealer: Sealer { Sealer(routingId: routingId, key: key, aadPrefix: Self.aadPrefix) }

    public func keyMatches(hex: String) -> Bool {
        key.withUnsafeBytes { $0.map { String(format: "%02x", $0) }.joined() } == hex.lowercased()
    }

    public var description: String { "GroupKeys(<redacted>)" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: [], displayStyle: .struct) }
}

/// Member slots `m1`…`m8` (the member id on the wire) and claim keys (§2).
public enum GroupSlot {
    public static let all = (1...8).map { "m\($0)" }
    public static let maxMembers = 8

    public static func isValid(_ s: String?) -> Bool { s.map { all.contains($0) } ?? false }

    /// 16 chars `[a-z2-7]` = 80 random bits (base32 of 10 bytes).
    public static func newClaimKey() -> String {
        var rng = SystemRandomNumberGenerator()
        return Base32.lower((0..<10).map { _ in UInt8.random(in: 0...255, using: &rng) })
    }

    public static func isClaimKey(_ s: String?) -> Bool {
        guard let s, s.count == 16 else { return false }
        return s.allSatisfy { ("a"..."z").contains($0) || ("2"..."7").contains($0) }
    }

    /// What one conditional claim answered (§2 「Joining」): 200 mine; 412 (someone else got it first) or 403 (a
    /// taken slot keeps its claim key) → try the next slot; anything else is an error.
    public enum ClaimStep: Equatable, Sendable { case claimed, next, failed(Int) }

    public static func claimStep(status: Int) -> ClaimStep {
        if (200..<300).contains(status) { return .claimed }
        return status == 412 || status == 403 ? .next : .failed(status)
    }
}

// MARK: - JSON helpers

extension JSONValue {
    /// From a `JSONSerialization` value (NSNumber booleans stay booleans).
    public init?(any v: Any) {
        switch v {
        case is NSNull: self = .null
        case let n as NSNumber:
            if CFGetTypeID(n) == CFBooleanGetTypeID() { self = .bool(n.boolValue) }
            else if CFNumberIsFloatType(n), n.doubleValue != n.doubleValue.rounded() { self = .double(n.doubleValue) }
            else if abs(n.doubleValue) <= Double(OuterValue.maxSafeInteger) { self = .int(n.int64Value) }
            else { self = .double(n.doubleValue) }
        case let s as String: self = .string(s)
        case let a as [Any]: self = .array(a.compactMap(JSONValue.init(any:)))
        case let d as [String: Any]: self = .object(d.compactMapValues(JSONValue.init(any:)))
        default: return nil
        }
    }

    /// For `JSONSerialization`.
    public var any: Any {
        switch self {
        case .null: return NSNull()
        case .bool(let b): return b
        case .int(let n): return NSNumber(value: n)
        case .double(let d): return NSNumber(value: d)
        case .string(let s): return s
        case .array(let a): return a.map(\.any)
        case .object(let o): return o.mapValues(\.any)
        }
    }

    public var string: String? { if case .string(let s) = self { return s }; return nil }
    public var int: Int64? {
        switch self {
        case .int(let n): return n
        case .double(let d) where d == d.rounded() && abs(d) <= Double(OuterValue.maxSafeInteger): return Int64(d)
        default: return nil
        }
    }
    public var double: Double? {
        switch self {
        case .int(let n): return Double(n)
        case .double(let d): return d
        default: return nil
        }
    }
    public var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
}

private func int64(_ v: Any?) -> Int64? {
    guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    guard d == d.rounded(), abs(d) <= Double(OuterValue.maxSafeInteger) else { return nil }
    return n.int64Value
}

private func jsonData(_ v: Any) throws -> Data { try JSONSerialization.data(withJSONObject: v, options: [.sortedKeys, .fragmentsAllowed]) }

// MARK: - Members

/// The 8 member colours (index = `color` on the wire, 0–7). Hex for the UI. Shared with every client: relay/spec/group-room.json.
public enum GroupColors {
    public static let hex = ["#ff9f43", "#3d8bfd", "#ef5da8", "#8e6cf1", "#20b486", "#e5534b", "#c9a227", "#17a2b8"]
    public static let names = ["橙", "蓝", "粉", "紫", "绿", "红", "金", "青"]

    public static func clamp(_ c: Int) -> Int { (0..<hex.count).contains(c) ? c : 0 }

    /// The first colour nobody uses (all taken: the least used one).
    public static func firstFree(used: [Int]) -> Int {
        let counts = (0..<hex.count).map { c in used.filter { $0 == c }.count }
        return counts.firstIndex(of: 0) ?? counts.firstIndex(of: counts.min() ?? 0) ?? 0
    }
}

/// What a person shows in a group (their member record's sealed part, apart from `k` / `joinedAt`).
public struct GroupProfile: Codable, Equatable, Sendable {
    public var nick: String
    public var character: PetCharacter
    public var color: Int
    public var outfit: String?

    public static let maxNickUI = 8
    public static let maxNickWire = 32

    public init(nick: String, character: PetCharacter, color: Int, outfit: String? = nil) {
        self.nick = nick
        self.character = character
        self.color = color
        self.outfit = outfit
    }

    /// Trimmed, ≤ 8 characters (the UI limit; the wire allows 32 UTF-16 units), never empty.
    public static func cleanNick(_ raw: String, fallback: String = "我") -> String {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let s = String(t.prefix(maxNickUI))
        return s.isEmpty ? fallback : s
    }
}

/// `members/<slot>` = `{k, at, n, c}`; inner `{k, nick, character, color, outfit?, joinedAt, app?}` (§2).
public struct GroupMember: Codable, Equatable, Sendable {
    public var slot: String
    public var k: String
    public var at: Int64
    public var profile: GroupProfile
    public var joinedAt: Int64
    public var app: String?

    public init(slot: String, k: String, at: Int64, profile: GroupProfile, joinedAt: Int64, app: String? = nil) {
        self.slot = slot
        self.k = k
        self.at = at
        self.profile = profile
        self.joinedAt = joinedAt
        self.app = app
    }

    public var nick: String { profile.nick }
    public var character: PetCharacter { profile.character }
    public var color: Int { profile.color }
    public var outfit: String? { profile.outfit }

    /// The sealed part, in the reference's field order.
    public var inner: [String: Any] {
        var d: [String: Any] = ["k": k, "nick": WireLimits.clipUTF16(profile.nick, max: GroupProfile.maxNickWire),
                                "character": profile.character.rawValue, "color": GroupColors.clamp(profile.color), "joinedAt": joinedAt]
        if let o = profile.outfit, OuterValue.isToken(o), !o.isEmpty { d["outfit"] = o }
        if let app, !app.isEmpty { d["app"] = String(app.prefix(64)) }
        return d
    }

    public func seal(_ sealer: Sealer, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> [String: Any] {
        try sealer.seal(path: "members/\(slot)", outer: ["k": .string(k), "at": .int(at)], plaintext: try jsonData(inner), nonce: nonce)
    }

    /// A member record as read; nil when it does not open, the claim key is malformed or the inner `k` differs from
    /// the outer one (a record copied from another slot / holder).
    public static func open(slot: String, value: Any, sealer: Sealer) -> GroupMember? {
        guard GroupSlot.isValid(slot), let env = value as? [String: Any], let k = env["k"] as? String, GroupSlot.isClaimKey(k),
              let at = int64(env["at"]),
              let inner = try? sealer.open(path: "members/\(slot)", envelope: env) as? [String: Any],
              inner["k"] as? String == k else { return nil }
        let nick = WireLimits.clipUTF16((inner["nick"] as? String) ?? "", max: GroupProfile.maxNickWire)
        let character = (inner["character"] as? String).flatMap(PetCharacter.init(rawValue:)) ?? .lulu
        let color = GroupColors.clamp(Int(int64(inner["color"]) ?? 0))
        let outfit = (inner["outfit"] as? String).flatMap { OuterValue.isToken($0) && !$0.isEmpty ? $0 : nil }
        return GroupMember(slot: slot, k: k, at: at, profile: GroupProfile(nick: nick.isEmpty ? "?" : nick, character: character, color: color, outfit: outfit),
                           joinedAt: int64(inner["joinedAt"]) ?? at, app: WireLimits.clipped(inner["app"] as? String))
    }
}

// MARK: - Messages

/// A group message (`messages/<key>`, §6). Separate from the pair's `Message` (whose `from` is a seat). Every inner
/// field is kept as read (unknown kinds and fields survive a round trip); the typed accessors read them.
public struct GroupMessage: Codable, Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case text, sticker, poke, emote, gather, gatherReply, join, leave, rename, recode
        case unknown(String)

        public init(raw: String) {
            switch raw {
            case "text": self = .text
            case "sticker": self = .sticker
            case "poke": self = .poke
            case "emote": self = .emote
            case "gather": self = .gather
            case "gatherReply": self = .gatherReply
            case "join": self = .join
            case "leave": self = .leave
            case "rename": self = .rename
            case "recode": self = .recode
            default: self = .unknown(raw)
            }
        }

        public var raw: String {
            switch self {
            case .text: return "text"
            case .sticker: return "sticker"
            case .poke: return "poke"
            case .emote: return "emote"
            case .gather: return "gather"
            case .gatherReply: return "gatherReply"
            case .join: return "join"
            case .leave: return "leave"
            case .rename: return "rename"
            case .recode: return "recode"
            case .unknown(let s): return s
            }
        }

        /// System lines (shown grey in the log).
        public var isSystem: Bool { [.join, .leave, .rename, .recode].contains(self) }
        /// Push hint `p` (§6).
        public var pushHint: String { [.text, .sticker, .poke, .gather].contains(self) ? "m" : "0" }
    }

    public enum GatherAnswer: String, Codable, Sendable, CaseIterable { case `in`, later, out }

    /// Gather invitations last 30 minutes.
    public static let gatherMs: Int64 = 30 * 60_000

    /// The message key (`messages/<key>`, a push-style key chosen by the sender).
    public var id: String
    /// The sealed inner object.
    public var fields: [String: JSONValue]

    public init(id: String, fields: [String: JSONValue]) {
        self.id = id
        self.fields = fields
    }

    /// A new message from `member` (copies of nick / character / outfit / colour at send time).
    public static func make(_ kind: Kind, from member: GroupMember, ts: Int64, to: String? = nil, extra: [String: JSONValue] = [:]) -> GroupMessage {
        var f: [String: JSONValue] = ["from": .string(member.slot), "k": .string(member.k), "nick": .string(member.nick), "kind": .string(kind.raw),
                                      "ts": .int(ts), "v": .int(1), "character": .string(member.character.rawValue),
                                      "color": .int(Int64(GroupColors.clamp(member.color)))]
        if let o = member.outfit { f["outfit"] = .string(o) }
        if let to, GroupSlot.isValid(to), to != member.slot { f["to"] = .string(to) }
        for (k, v) in extra { f[k] = v }
        return GroupMessage(id: PushKey.generate(at: ts), fields: f)
    }

    public var from: String { fields["from"]?.string ?? "" }
    public var k: String? { fields["k"]?.string }
    public var nick: String { fields["nick"]?.string.map { WireLimits.clipUTF16($0, max: GroupProfile.maxNickWire) } ?? "?" }
    public var kind: Kind { Kind(raw: fields["kind"]?.string ?? "") }
    public var ts: Int64 { fields["ts"]?.int ?? 0 }
    public var character: PetCharacter { fields["character"]?.string.flatMap(PetCharacter.init(rawValue:)) ?? .lulu }
    public var outfit: String? { fields["outfit"]?.string }
    public var color: Int? { fields["color"]?.int.map { GroupColors.clamp(Int($0)) } }
    /// One slot, or nil = everyone.
    public var to: String? { fields["to"]?.string.flatMap { GroupSlot.isValid($0) ? $0 : nil } }
    public var text: String? { fields["text"]?.string.map { WireLimits.clipUTF16($0, max: WireLimits.maxText) } }
    public var stickerId: String? { fields["stickerId"]?.string.flatMap { $0.count <= 64 && !$0.isEmpty ? $0 : nil } }
    public var emote: String? { fields["emote"]?.string.flatMap { RoomPos.isAction($0) ? $0 : nil } }
    public var until: Int64? { fields["until"]?.int }
    public var of: String? { fields["of"]?.string }
    public var answer: GatherAnswer? { fields["answer"]?.string.flatMap(GatherAnswer.init(rawValue:)) }
    public var name: String? { fields["name"]?.string.map { WireLimits.clipUTF16($0, max: GroupMeta.maxName) } }
    public var replyTo: String? { fields["replyTo"]?.string }
    public var replyPreview: String? { fields["replyPreview"]?.string }

    /// The sealed PUT body: `{from, ts, kind: "sealed", v: 2, p, n, c}`.
    public func seal(_ sealer: Sealer, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> [String: Any] {
        let outer: [String: OuterValue] = ["from": .string(from), "ts": .int(ts), "kind": .string("sealed"), "v": .int(2), "p": .string(kind.pushHint)]
        return try sealer.seal(path: "messages/\(id)", outer: outer, plaintext: try jsonData(fields.mapValues(\.any)), nonce: nonce)
    }

    /// A message as read; nil when it does not open, `from` is not a slot, or the inner `from` / `ts` differ from the
    /// outer ones.
    public static func open(key: String, value: Any, sealer: Sealer) -> GroupMessage? {
        guard let env = value as? [String: Any], env["kind"] as? String == "sealed",
              let of = env["from"] as? String, GroupSlot.isValid(of), let ots = int64(env["ts"]),
              let inner = try? sealer.open(path: "messages/\(key)", envelope: env) as? [String: Any],
              inner["from"] as? String == of, int64(inner["ts"]) == ots, inner["kind"] is String else { return nil }
        guard let fields = JSONValue(any: inner), case .object(let o) = fields else { return nil }
        return GroupMessage(id: key, fields: o)
    }
}

/// `meta/name` = `{at, n, c}`; inner `{name, by, nick, at}`.
public struct GroupMeta: Equatable, Sendable {
    public static let maxName = 24
    public var name: String
    public var by: String
    public var nick: String
    public var at: Int64

    public init(name: String, by: String, nick: String, at: Int64) {
        self.name = name
        self.by = by
        self.nick = nick
        self.at = at
    }

    public func seal(_ sealer: Sealer, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> [String: Any] {
        let inner: [String: Any] = ["at": at, "name": WireLimits.clipUTF16(name, max: Self.maxName), "by": by, "nick": nick]
        return try sealer.seal(path: "meta/name", outer: ["at": .int(at)], plaintext: try jsonData(inner), nonce: nonce)
    }

    public static func open(value: Any, sealer: Sealer) -> GroupMeta? {
        guard let env = value as? [String: Any], let at = int64(env["at"]),
              let inner = try? sealer.open(path: "meta/name", envelope: env) as? [String: Any],
              let name = inner["name"] as? String else { return nil }
        return GroupMeta(name: WireLimits.clipUTF16(name, max: maxName), by: (inner["by"] as? String) ?? "", nick: (inner["nick"] as? String) ?? "", at: at)
    }
}

// MARK: - Presence and room positions

/// A position in the shared room (`presence/<slot>/room`, §4). Validated like the spec's `isRoomPos`.
public struct RoomPos: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double?
    /// "l" | "r".
    public var facing: String
    public var action: String
    public var at: Int64
    public var dur: Int64?

    public static let maxDur: Int64 = 60_000

    public init(x: Double, y: Double? = nil, facing: String, action: String, at: Int64, dur: Int64? = nil) {
        self.x = x
        self.y = y
        self.facing = facing
        self.action = action
        self.at = at
        self.dur = dur
    }

    public static func isAction(_ s: String) -> Bool { !s.isEmpty && s.count <= 24 && OuterValue.isToken(s) }

    public init?(json: Any?) {
        guard let d = json as? [String: Any] else { return nil }
        func unit(_ v: Any?) -> Double? {
            guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
            let x = n.doubleValue
            return x.isFinite && x >= 0 && x <= 1 ? x : nil
        }
        guard let x = unit(d["x"]) else { return nil }
        var y: Double?
        if d["y"] != nil { guard let v = unit(d["y"]) else { return nil }; y = v }
        guard let facing = d["facing"] as? String, facing == "l" || facing == "r",
              let action = d["action"] as? String, !action.isEmpty, action.count <= 24,
              let at = int64(d["at"]) else { return nil }
        var dur: Int64?
        if d["dur"] != nil {
            guard let v = int64(d["dur"]), v >= 0, v <= Self.maxDur else { return nil }
            dur = v
        }
        self.init(x: x, y: y, facing: facing, action: action, at: at, dur: dur)
    }

    public var json: [String: Any] {
        var d: [String: Any] = ["x": x, "facing": facing, "action": action, "at": at]
        if let y { d["y"] = y }
        if let dur { d["dur"] = dur }
        return d
    }

    public func seal(slot: String, _ sealer: Sealer, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> [String: Any] {
        try sealer.seal(path: "presence/\(slot)/room", outer: [:], plaintext: try jsonData(json), nonce: nonce)
    }

    public static func open(slot: String, value: Any, sealer: Sealer) -> RoomPos? {
        guard let env = value as? [String: Any], env.count == 2 else { return nil }
        return RoomPos(json: try? sealer.open(path: "presence/\(slot)/room", envelope: env))
    }
}

/// `presence/<slot>` (§3): outer `{lastSeen, device?, n, c, room?}`, inner = the presence object (character, outfit,
/// pose, dnd, focus, app, … — no `place` in groups) + `roomOpen` (+ `activeAt`, the last input on that device, used
/// to pick the member's active device).
public struct GroupPresence: Equatable, Sendable {
    public var lastSeen: Int64
    public var device: String?
    public var info: PresenceInfo
    public var roomOpen: Bool
    public var activeAt: Int64?
    /// `at` of the member record when this heartbeat was written: newer than the record a receiver has = the person
    /// changed nick / colour / character / outfit, read `members/<slot>` again (§3).
    public var memberAt: Int64?
    public var room: RoomPos?
    /// False when the heartbeat envelope did not open (only `lastSeen` / `device` are known).
    public var opened: Bool

    public init(lastSeen: Int64, device: String? = nil, info: PresenceInfo = PresenceInfo(lastSeen: nil), roomOpen: Bool = false,
                activeAt: Int64? = nil, memberAt: Int64? = nil, room: RoomPos? = nil, opened: Bool = true) {
        self.lastSeen = lastSeen
        self.device = device
        self.info = info
        self.roomOpen = roomOpen
        self.activeAt = activeAt
        self.memberAt = memberAt
        self.room = room
        self.opened = opened
    }

    /// Online = `now − lastSeen < 120 s` on the receiver's clock (§4).
    public static let onlineMs: Int64 = 120_000
    public static let heartbeatInterval: TimeInterval = 45
    /// v0.25.1: with no input since the last write, the keep-alive is `heartbeatInterval ×` this (90 s < 120 s).
    public static let idleKeepAliveFactor: Double = 2

    public func isOnline(now: Int64) -> Bool { lastSeen > 0 && now - lastSeen < Self.onlineMs && lastSeen - now < WireLimits.futureSlackMs }

    /// The inner object of a heartbeat.
    public static func inner(character: PetCharacter, outfit: String?, pose: PetPose?, dnd: DNDStatus?, focus: FocusStatus?, app: String?,
                             roomOpen: Bool, activeAt: Int64?, memberAt: Int64? = nil) -> [String: Any] {
        var d = PresenceInfo.payload(lastSeen: 0, dnd: dnd, focus: focus, character: character, app: app, look: PresenceLook(outfit: outfit, pose: pose))
        d["lastSeen"] = nil
        d["roomOpen"] = roomOpen
        if let activeAt { d["activeAt"] = activeAt }
        if let memberAt { d["memberAt"] = memberAt }
        return d
    }

    /// The heartbeat PATCH body `{lastSeen, device?, n, c}` (the `room` child stays).
    public static func sealHeartbeat(slot: String, lastSeen: Int64, device: String?, inner: [String: Any], _ sealer: Sealer,
                                     nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> [String: Any] {
        var outer: [String: OuterValue] = ["lastSeen": .int(lastSeen)]
        var inner = inner
        if let device, OuterValue.isToken(device) { outer["device"] = .string(device) } else if let device { inner["device"] = device }
        return try sealer.seal(path: "presence/\(slot)", outer: outer, plaintext: try jsonData(inner), nonce: nonce)
    }

    /// One slot's presence node as read (heartbeat fields + optional `room` child). An envelope that does not open
    /// reads as `lastSeen` / `device` only (`opened` false); a node without `lastSeen` is nil.
    public static func open(slot: String, value: Any, sealer: Sealer) -> GroupPresence? {
        guard var env = value as? [String: Any] else { return nil }
        let roomEnv = env.removeValue(forKey: "room")
        guard let lastSeen = int64(env["lastSeen"]) else { return nil }
        var obj: [String: Any] = [:]
        var opened = false
        if env["n"] != nil || env["c"] != nil, let inner = try? sealer.open(path: "presence/\(slot)", envelope: env) as? [String: Any] {
            obj = inner
            opened = true
        }
        obj["lastSeen"] = lastSeen
        if let d = env["device"] as? String { obj["device"] = d }
        let info = (try? JSONSerialization.data(withJSONObject: obj)).flatMap(PresenceInfo.decode) ?? PresenceInfo(lastSeen: lastSeen)
        return GroupPresence(lastSeen: lastSeen, device: info.device, info: info, roomOpen: (obj["roomOpen"] as? Bool) ?? false,
                             activeAt: int64(obj["activeAt"]), memberAt: int64(obj["memberAt"]), room: roomEnv.flatMap { RoomPos.open(slot: slot, value: $0, sealer: sealer) }, opened: opened)
    }
}

/// `read/<slot>` = plaintext `{ts, device?, at?}` (a member's newest seen message, shared by their devices).
public enum GroupRead {
    public static func payload(ts: Int64, device: String?, at: Int64) -> [String: Any] {
        var d: [String: Any] = ["ts": ts, "at": at]
        if let device, device.count <= 64 { d["device"] = device }
        return d
    }
}

// MARK: - Config (UserDefaults `groupConfig`, never inside `config`)

/// This person's group on this device. Kept under its own UserDefaults key (`groupConfig`) so an older app that
/// rewrites `config` cannot drop it (upgrade-compat §24).
public struct GroupConfig: Codable, Equatable, Sendable {
    public static let defaultsKey = "groupConfig"

    /// The `G1-` code (display form).
    public var code: String
    /// 噜噜中转 or the group's own Firebase.
    public var server: ServerKind
    /// Self-hosted Firebase only.
    public var databaseURL: String?
    public var slot: String
    public var k: String
    public var joinedAt: Int64
    public var profile: GroupProfile
    /// The group name as last read (meta/name), for the UI before the first read.
    public var name: String?

    public init(code: String, server: ServerKind, databaseURL: String? = nil, slot: String, k: String, joinedAt: Int64,
                profile: GroupProfile, name: String? = nil) {
        self.code = code
        self.server = server
        self.databaseURL = databaseURL
        self.slot = slot
        self.k = k
        self.joinedAt = joinedAt
        self.profile = profile
        self.name = name
    }

    public var keys: GroupKeys? { GroupKeys(code: code) }

    public var isComplete: Bool {
        guard GroupCode.isValid(code), GroupSlot.isValid(slot), GroupSlot.isClaimKey(k) else { return false }
        if server == .firebase { return databaseURL.map { $0.hasPrefix("https://") || $0.hasPrefix("http://") } ?? false }
        return true
    }

    /// My member record (as written when joining / editing the profile).
    public func member(at: Int64, app: String?) -> GroupMember {
        GroupMember(slot: slot, k: k, at: at, profile: profile, joinedAt: joinedAt, app: app)
    }

    public static func load(_ defaults: UserDefaults) -> GroupConfig? {
        defaults.data(forKey: defaultsKey).flatMap { try? JSONDecoder().decode(GroupConfig.self, from: $0) }
    }

    public static func save(_ config: GroupConfig?, _ defaults: UserDefaults) {
        if let config, let d = try? JSONEncoder().encode(config) { defaults.set(d, forKey: defaultsKey) } else { defaults.removeObject(forKey: defaultsKey) }
    }
}

/// The invite line people paste into a chat (§1.5), and reading it back.
public enum GroupInvite {
    public static func text(code: String, server: ServerKind, databaseURL: String?) -> String {
        var s = "来噜噜客厅开黑：\(code)（打开噜噜桌宠 → 设置 → 群 → 加入）"
        if server == .firebase, let u = databaseURL, !u.isEmpty { s += " 数据库：\(u)" }
        return s
    }

    /// (code, database URL if the text carries one).
    public static func parse(_ text: String) -> (code: String, databaseURL: String?)? {
        guard let code = GroupCode.find(in: text) else { return nil }
        var url: String?
        if let re = try? NSRegularExpression(pattern: "https?://[A-Za-z0-9.:_/-]+") {
            let ns = text as NSString
            url = re.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range) }
        }
        return (code, url)
    }
}

/// Log helper: a group code is never printed.
extension Redact {
    public static func groupCode(_ code: String) -> String { code.isEmpty ? "<none>" : "G1-<redacted>" }
}
