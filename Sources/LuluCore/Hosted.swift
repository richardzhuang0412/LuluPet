import CryptoKit
import Foundation

// 噜噜中转 (hosted relay) + end-to-end encryption, design/hosted/DESIGN.md §1–§2. The reference implementation is
// relay/spec/e2e.mjs (WebCrypto); relay/spec/e2e-vectors.json pins the bytes and LuluCoreTests checks this file
// against it. Nothing here logs: key material (the code, the key) never reaches a log line (`Redact`).

/// Which server a pair talks to. Configs written before the hosted relay have no `server` key: they are `.firebase`.
public enum ServerKind: String, Codable, Sendable, CaseIterable {
    /// 噜噜中转 (the author's relay; end-to-end encrypted, `R1-` pair codes).
    case hosted
    /// The pair's own Firebase Realtime Database (the original setup; wire format unchanged).
    case firebase
}

/// The hosted pair code: `R1-` + 24 characters of `PairCode.alphabet` (120 bits from the system CSPRNG), shown as
/// `R1-XXXXXX-XXXXXX-XXXXXX-XXXXXX`. It contains `1` and `-`, so every released app rejects it (DESIGN §1.1).
public enum HostedCode {
    public static let prefix = "R1"

    /// "r1-abcd ef…" → the 24 secret characters, or nil (an old 24-character code is not a hosted code).
    public static func parse(_ raw: String) -> String? {
        let s = raw.uppercased().filter { !$0.isWhitespace && $0 != "-" }
        guard s.hasPrefix(prefix) else { return nil }
        let body = String(s.dropFirst(prefix.count))
        return PairCode.isValid(body) ? body : nil
    }

    public static func isValid(_ raw: String) -> Bool { parse(raw) != nil }

    /// Whether the person typed / pasted something meant as a hosted code (starts with R1 once cleaned), valid or not:
    /// the server choice follows it.
    public static func looksHosted(_ raw: String) -> Bool {
        raw.uppercased().filter { !$0.isWhitespace && $0 != "-" }.hasPrefix(prefix)
    }

    /// Display form of the 24 secret characters.
    public static func format(secret: String) -> String {
        let chars = Array(secret)
        let groups = stride(from: 0, to: chars.count, by: 6).map { String(chars[$0..<min($0 + 6, chars.count)]) }
        return ([prefix] + groups).joined(separator: "-")
    }

    /// The canonical display form of a valid code, else nil.
    public static func normalize(_ raw: String) -> String? { parse(raw).map { format(secret: $0) } }

    /// A new code (`PairCode.generate` uses `SystemRandomNumberGenerator`, the system CSPRNG).
    public static func generate() -> String { format(secret: PairCode.generate()) }
}

/// What is derived from a hosted code on the device (DESIGN §1.2): the routing id goes to the relay as the pair's
/// room, the AES-256-GCM key never leaves the device. Printing / dumping this type never shows either secret.
public struct PairKeys: Sendable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public static let salt = Data("lulupet-hosted-v1".utf8)
    public static let routeInfo = "lulupet/route/v1"
    public static let keyInfo = "lulupet/e2e/v1"

    /// 32 characters `[a-z2-7]`: base32 (lower case, no padding) of 20 HKDF bytes.
    public let routingId: String
    let key: SymmetricKey

    /// From the 24 secret characters (already upper-cased, without prefix and dashes).
    public init(secret: String) {
        let ikm = SymmetricKey(data: Data(secret.utf8))
        let route = HKDF<SHA256>.deriveKey(inputKeyMaterial: ikm, salt: Self.salt, info: Data(Self.routeInfo.utf8), outputByteCount: 20)
        routingId = route.withUnsafeBytes { Base32.lower(Array($0)) }
        key = HKDF<SHA256>.deriveKey(inputKeyMaterial: ikm, salt: Self.salt, info: Data(Self.keyInfo.utf8), outputByteCount: 32)
    }

    /// From a hosted code in any accepted spelling; nil when it is not one.
    public init?(code: String) {
        guard let secret = HostedCode.parse(code) else { return nil }
        self.init(secret: secret)
    }

    /// Test vectors only: compares the key with a hex string without handing the key bytes out.
    public func keyMatches(hex: String) -> Bool {
        key.withUnsafeBytes { $0.map { String(format: "%02x", $0) }.joined() } == hex.lowercased()
    }

    public var description: String { "PairKeys(<redacted>)" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: [], displayStyle: .struct) }
}

public enum Base32 {
    private static let alphabet = Array("abcdefghijklmnopqrstuvwxyz234567")

    /// RFC 4648 base32, lower case, no padding (same as `base32lower` in e2e.mjs).
    public static func lower(_ bytes: [UInt8]) -> String {
        var out = "", acc = 0, bits = 0
        for b in bytes {
            acc = (acc << 8) | Int(b); bits += 8
            while bits >= 5 { out.append(alphabet[(acc >> (bits - 5)) & 31]); bits -= 5 }
            acc &= (1 << bits) - 1
        }
        if bits > 0 { out.append(alphabet[(acc << (5 - bits)) & 31]) }
        return out
    }
}

public enum Base64URL {
    public static func encode(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// nil for anything that is not unpadded base64url.
    public static func decode(_ s: String) -> Data? {
        guard s.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while t.count % 4 != 0 { t += "=" }
        return Data(base64Encoded: t)
    }
}

/// A plaintext field of an envelope (bound into the associated data): a safe integer or a short ASCII token, so
/// Swift and JS produce the same canonical bytes (DESIGN §2.2).
public enum OuterValue: Equatable, Sendable {
    case int(Int64)
    case string(String)

    public static let maxSafeInteger: Int64 = 9_007_199_254_740_991

    /// Token rule of `canonical()` in e2e.mjs: `[A-Za-z0-9._:-]{0,64}`.
    public static func isToken(_ s: String) -> Bool {
        s.utf8.count <= 64 && s.unicodeScalars.allSatisfy { c in
            c.isASCII && (CharacterSet.alphanumerics.contains(c) || ".:_-".unicodeScalars.contains(c))
        }
    }

    var isAllowed: Bool {
        switch self {
        case .int(let n): return abs(n) <= Self.maxSafeInteger
        case .string(let s): return Self.isToken(s)
        }
    }

    var json: Any {
        switch self {
        case .int(let n): return NSNumber(value: n)
        case .string(let s): return s
        }
    }

    /// From a decoded JSON value (an envelope read back); nil for anything an envelope may not carry in plain text.
    init?(json: Any) {
        if let n = json as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() {
            let d = n.doubleValue
            guard d == d.rounded(), abs(d) <= Double(Self.maxSafeInteger) else { return nil }
            self = .int(n.int64Value)
        } else if let s = json as? String {
            self = .string(s)
        } else {
            return nil
        }
    }
}

/// Seals and opens envelopes for one hosted pair (DESIGN §2): AES-256-GCM, random 96-bit nonce, 128-bit tag; the
/// plaintext JSON is padded with spaces to 128 / 256 / … / 4096 bytes; the associated data binds the routing id, the
/// path and the plaintext outer fields. Self-hosted pairs have no sealer at all (their wire format is unchanged).
public struct Sealer: Sendable, CustomStringConvertible, CustomReflectable {
    public enum Failure: Error, Equatable {
        /// An outer field the canonical form cannot carry (would not match the JS side byte for byte).
        case badOuter(String)
        /// Not an envelope (missing / malformed `n`, `c`, not an object).
        case malformed
        /// Authentication failed: wrong key, moved to another path / pair, outer field or bytes changed.
        case auth
        /// Opened, but the plaintext is not JSON or contradicts the outer fields.
        case mismatch
    }

    public static let padBuckets = [128, 256, 512, 1024, 2048, 4096]
    /// AAD prefix of a pair (`/pairs/<id>/`); groups use `GroupKeys.aadPrefix` (docs/group-protocol.md §1).
    public static let pairAADPrefix = "lulupet/e2e/v1"

    /// The room's routing id (a pair's or a group's), bound into every envelope's AAD.
    public let routingId: String
    /// First line of the AAD: which kind of room this sealer is for. A group envelope can never open as a pair's.
    public let aadPrefix: String
    let key: SymmetricKey

    /// A hosted pair's sealer (unchanged wire format).
    public init(keys: PairKeys) { self.init(routingId: keys.routingId, key: keys.key, aadPrefix: Self.pairAADPrefix) }

    /// Any room: the routing id, key and AAD prefix of its kind (pairs: `pairAADPrefix`, groups: `GroupKeys`).
    init(routingId: String, key: SymmetricKey, aadPrefix: String) {
        self.routingId = routingId
        self.key = key
        self.aadPrefix = aadPrefix
    }

    public var description: String { "Sealer(<redacted>)" }
    public var customMirror: Mirror { Mirror(self, children: [], displayStyle: .struct) }

    /// Sorted keys, no whitespace (`canonical()` in e2e.mjs).
    public static func canonical(_ outer: [String: OuterValue]) throws -> String {
        let parts = try outer.keys.sorted().map { k -> String in
            guard OuterValue.isToken(k), let v = outer[k], v.isAllowed else { throw Failure.badOuter(k) }
            switch v {
            case .int(let n): return "\"\(k)\":\(n)"
            case .string(let s): return "\"\(k)\":\"\(s)\""
            }
        }
        return "{" + parts.joined(separator: ",") + "}"
    }

    public func aad(path: String, outer: [String: OuterValue]) throws -> Data {
        Data("\(aadPrefix)\n\(routingId)\n\(path)\n\(try Self.canonical(outer))".utf8)
    }

    /// Trailing ASCII spaces up to the next bucket (valid JSON whitespace); over 4096 bytes: unpadded.
    public static func padded(_ json: Data) -> Data {
        guard let target = padBuckets.first(where: { $0 >= json.count }) else { return json }
        return json + Data(repeating: 0x20, count: target - json.count)
    }

    /// The envelope `{...outer, n, c}` for `plaintext` (JSON bytes) at `path` (relative to `/pairs/<id>/`).
    public func seal(path: String, outer: [String: OuterValue], plaintext: Data, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> [String: Any] {
        let box = try AES.GCM.seal(Self.padded(plaintext), using: key, nonce: nonce, authenticating: try aad(path: path, outer: outer))
        var env = outer.mapValues(\.json)
        env["n"] = Base64URL.encode(Data(nonce))
        env["c"] = Base64URL.encode(box.ciphertext + box.tag)
        return env
    }

    /// The plaintext bytes (still padded) of an envelope at `path`; throws on any tampering.
    public func openBytes(path: String, envelope: Any) throws -> Data {
        guard var env = envelope as? [String: Any], let n = env.removeValue(forKey: "n") as? String,
              let c = env.removeValue(forKey: "c") as? String,
              let nonceData = Base64URL.decode(n), nonceData.count == 12,
              let ct = Base64URL.decode(c), ct.count >= 16,
              let nonce = try? AES.GCM.Nonce(data: nonceData) else { throw Failure.malformed }
        var outer: [String: OuterValue] = [:]
        for (k, v) in env {
            guard let o = OuterValue(json: v) else { throw Failure.malformed }
            outer[k] = o
        }
        let aad: Data
        do { aad = try self.aad(path: path, outer: outer) } catch { throw Failure.malformed }
        do {
            let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ct.dropLast(16), tag: ct.suffix(16))
            return try AES.GCM.open(box, using: key, authenticating: aad)
        } catch {
            throw Failure.auth
        }
    }

    /// The decrypted JSON value of an envelope at `path`.
    public func open(path: String, envelope: Any) throws -> Any {
        let pt = try openBytes(path: path, envelope: envelope)
        guard let v = try? JSONSerialization.jsonObject(with: pt, options: [.fragmentsAllowed]) else { throw Failure.mismatch }
        return v
    }

    // MARK: Messages (`messages/<key>`, DESIGN §2.3)

    /// The PUT body of a message: `{from, ts, kind: "sealed", v: 2, p, n, c}`; the inner plaintext is exactly the
    /// self-hosted payload (`Message.firebasePayload`).
    public func sealMessage(_ m: Message, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> Data {
        let outer: [String: OuterValue] = ["from": .string(m.from.rawValue), "ts": .int(m.ts), "kind": .string("sealed"),
                                           "v": .int(2), "p": .string(PushHint.of(m))]
        let env = try seal(path: "messages/\(m.id)", outer: outer, plaintext: m.firebasePayload(), nonce: nonce)
        return try JSONSerialization.data(withJSONObject: env, options: [.sortedKeys])
    }

    /// The inner message object of a sealed child at `messages/<key>`, or nil (not sealed / tampered / inner `from` or
    /// `ts` differ from the outer ones). The result goes to the existing decoder (`Message.decode`).
    public func openMessage(key: String, value: Any) -> [String: Any]? {
        guard let env = value as? [String: Any], env["kind"] as? String == "sealed",
              let inner = try? open(path: "messages/\(key)", envelope: env) as? [String: Any] else { return nil }
        guard let of = env["from"] as? String, inner["from"] as? String == of,
              let ot = OuterValue(json: env["ts"] as Any), let it = inner["ts"].flatMap({ OuterValue(json: $0) }), ot == it
        else { return nil }
        return inner
    }

    // MARK: Presence (`presence/<seat>`)

    /// Plain fields of a hosted presence: `lastSeen`, `device` (when it is a token) and `q` (勿扰 / 专注 until when,
    /// 0 = until turned off; absent when neither is on). Everything else of `payload` is sealed.
    public func sealPresence(seat: Role, payload: [String: Any], nowMs: Int64, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> Data {
        var inner = payload
        var outer: [String: OuterValue] = ["lastSeen": .int((payload["lastSeen"] as? NSNumber)?.int64Value ?? 0)]
        inner["lastSeen"] = nil
        if let device = payload["device"] as? String, OuterValue.isToken(device) {
            outer["device"] = .string(device)
            inner["device"] = nil
        }
        if let q = Self.quietUntil(payload, nowMs: nowMs) { outer["q"] = .int(q) }
        let plaintext = try JSONSerialization.data(withJSONObject: inner, options: [.sortedKeys])
        let env = try seal(path: "presence/\(seat.rawValue)", outer: outer, plaintext: plaintext, nonce: nonce)
        return try JSONSerialization.data(withJSONObject: env, options: [.sortedKeys])
    }

    /// `q` from the payload's `dnd` / `focus`: nil = neither is on; 0 = 勿扰 until turned off; else the later end.
    static func quietUntil(_ payload: [String: Any], nowMs: Int64) -> Int64? {
        var ends: [Int64] = []
        if let d = DNDStatus(json: payload["dnd"]), d.isActive(nowMs: nowMs) {
            if d.untilMs == 0 { return 0 }
            ends.append(d.untilMs)
        }
        if let f = FocusStatus(json: payload["focus"]), f.isActive(nowMs: nowMs) { ends.append(f.until) }
        return ends.max()
    }

    /// The presence object as a self-hosted client would have read it: the opened inner fields plus the plain
    /// `lastSeen` / `device`. An envelope that does not open reads as `lastSeen` (and `device`) only (DESIGN §5);
    /// `opened` says which.
    public func openPresence(seat: Role, value: Any) -> (object: [String: Any], opened: Bool)? {
        guard let env = value as? [String: Any] else { return nil }
        var out: [String: Any] = [:]
        var opened = false
        if env["n"] != nil || env["c"] != nil,
           let inner = try? open(path: "presence/\(seat.rawValue)", envelope: env) as? [String: Any] {
            out = inner
            opened = true
        }
        out["lastSeen"] = env["lastSeen"]
        if let device = env["device"] { out["device"] = device }
        return (out, opened)
    }

    // MARK: Tools (`tools/<seat>/…`: every leaf object is `{n, c}`)

    public func sealLeaf(path: String, value: Any, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> [String: Any] {
        let plaintext = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
        return try seal(path: path, outer: [:], plaintext: plaintext, nonce: nonce)
    }

    public func openLeaf(path: String, value: Any) -> Any? {
        guard let env = value as? [String: Any], env.count == 2 else { return nil }
        return try? open(path: path, envelope: env)
    }
}

/// Push hint `p` of a sealed message (DESIGN §2.3, same decision as `messagePush` in functions/src/rules.js):
/// `m` message (text / sticker / heart / visit), `r` a new reminder, `a` an answer to a reminder, `0` never push.
public enum PushHint {
    public static func of(_ m: Message) -> String {
        switch m.kind {
        case .text: return (m.text?.isEmpty == false) ? "m" : "0"
        case .sticker, .poke, .visit: return "m"
        case .remind:
            if m.ackOf == nil { return m.remind != nil ? "r" : "0" }
            return RemindReply.decode(m) != nil ? "a" : "0"
        default: return "0"
        }
    }
}

/// Where the hosted relay is: the author's relay (Cloudflare Worker + Durable Objects, hosted mode). Tests and people
/// running their own hosted relay override it with the hidden `--relay-url <url>` launch argument or the profile's
/// `relayURL` defaults key.
public enum HostedRelay {
    public static let defaultURL = "https://relay.richzlulupet.com"
    public static let argument = "--relay-url"
    public static let defaultsKey = "relayURL"

    /// The first version that speaks the hosted protocol. A partner whose (decrypted) presence reports an older app
    /// gets the 「叫 TA 升级」 notice (DESIGN §8.4). Kept at the first hosted release so nobody is nagged today.
    public static let minimumAppVersion = "0.23.0"

    /// `--relay-url` beats the defaults key, which beats the config's `relayURL`, which beats the built-in one.
    public static func url(config: AppConfig?, defaults: UserDefaults?, arguments: [String] = CommandLine.arguments) -> String {
        if let i = arguments.firstIndex(of: argument), i + 1 < arguments.count, usable(arguments[i + 1]) { return arguments[i + 1] }
        if let s = defaults?.string(forKey: defaultsKey), usable(s) { return s }
        if let s = config?.relayURL, usable(s) { return s }
        return defaultURL
    }

    /// https anywhere; plain http only for a local test relay.
    public static func usable(_ raw: String) -> Bool {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let u = URL(string: s), let host = u.host, !host.isEmpty else { return false }
        if s.hasPrefix("https://") { return true }
        return s.hasPrefix("http://") && (host == "127.0.0.1" || host == "localhost")
    }

    /// A partner presence that reports a version older than the hosted minimum (nil / unparsable = no notice).
    public static func partnerTooOld(app: String?) -> Bool {
        guard let app, let v = AppVersion(app), let min = AppVersion(minimumAppVersion) else { return false }
        return v < min
    }
}

/// Log helpers for anything pair-related: a pair code (either kind) or key is never printed, only its kind.
public enum Redact {
    public static func code(_ code: String) -> String {
        if HostedCode.looksHosted(code) { return "R1-<redacted>" }
        return code.isEmpty ? "<none>" : "<redacted \(code.count) chars>"
    }

    /// One line describing a config for logs: seat, mode, server; never the code, key or routing id.
    public static func config(_ c: AppConfig) -> String {
        "role=\(c.role.rawValue) mode=\(c.effectiveMode.rawValue) server=\(c.effectiveServer.rawValue) code=\(code(c.pairCode))"
    }
}
