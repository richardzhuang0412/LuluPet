import CryptoKit
import Foundation
import LuluCore

// 噜噜中转 + end-to-end encryption (design/hosted/DESIGN.md §1–§2): the LuluCore crypto layer against the shared
// vectors in relay/spec/e2e-vectors.json (WebCrypto, relay/spec/e2e.mjs) and relay/spec/vectors-swift-extra.json.

private let repoRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

private func jsonObject(_ d: Data) -> Any? { try? JSONSerialization.jsonObject(with: d, options: [.fragmentsAllowed]) }

func runHostedCoreTests() {
    // MARK: HostedCode
    let gen = HostedCode.generate()
    check(gen.hasPrefix("R1-") && gen.count == 3 + 24 + 3 && HostedCode.isValid(gen), "hosted code: generate → R1-XXXXXX-… (\(gen.count))")
    check(HostedCode.generate() != HostedCode.generate(), "hosted code: random")
    check(HostedCode.parse("r1-testve-ctqrst uvwxyz-234567") == "TESTVECTQRSTUVWXYZ234567", "hosted code: case, spaces, dashes")
    check(HostedCode.parse("R1TESTVECTQRSTUVWXYZ234567") == "TESTVECTQRSTUVWXYZ234567", "hosted code: no dashes")
    check(HostedCode.parse("TESTVECTQRSTUVWXYZ234567") == nil, "hosted code: an old 24-char code is not hosted")
    check(HostedCode.parse("R1-TESTVE-CTQRST-UVWXYZ-23456") == nil, "hosted code: 23 chars rejected")
    check(HostedCode.parse("R1-TESTVE-CTQRST-UVWXYZ-2345670") == nil, "hosted code: 0 rejected")
    check(HostedCode.parse("R1-TESTVE-CTQRST-UVWXYZ-23456O") == nil, "hosted code: O rejected")
    check(HostedCode.format(secret: "TESTVECTQRSTUVWXYZ234567") == "R1-TESTVE-CTQRST-UVWXYZ-234567", "hosted code: display form")
    check(HostedCode.looksHosted(" r1-abc") && !HostedCode.looksHosted("ABCDEFGHJKLMNPQRSTUVWXYZ"), "hosted code: looksHosted")
    // Old apps: an R1 code never passes the self-hosted check (24 chars of the alphabet), dashes or not.
    check(!PairCode.isValid(PairCode.normalize(gen)) && !PairCode.isValid(PairCode.normalize(gen.replacingOccurrences(of: "-", with: ""))),
          "hosted code: rejected by the self-hosted check (old apps)")

    // MARK: Masked pairing code (Mac Settings, same as the web)
    check(PairCode.masked("R1-TESTVE-CTQRST-UVWXYZ-234567") == "R1-TEST •••• 4567", "masked: hosted code → R1-XXXX •••• XXXX")
    check(PairCode.masked("r1testvectqrstuvwxyz234567") == "R1-TEST •••• 4567", "masked: hosted code in any spelling → display form")
    check(PairCode.masked("TESTVABCDEFGHJKLMNPQRSTU") == "TEST •••• RSTU", "masked: self-hosted code → XXXX •••• XXXX")
    check(PairCode.masked(" testv abcdefghjklmnpqrstu ") == "TEST •••• RSTU", "masked: self-hosted code normalised first")
    check(PairCode.masked("") == "••••" && PairCode.masked("ABCDEFG") == "••••" && PairCode.masked("R1-ABCDEFGHJK") == "••••",
          "masked: too short to hide anything → all dots")
    for c in [gen, PairCode.generate()] {
        let m = PairCode.masked(c)
        let hidden = (HostedCode.parse(c) ?? c).dropFirst(4).dropLast(4)
        check(m.contains(" •••• ") && !m.contains(String(hidden)) && m.count <= 17, "masked: the middle of \(c.prefix(2))… is hidden (\(m.count) chars)")
    }

    // MARK: Config
    let hostedCfg = AppConfig(role: .lulu, pairCode: gen, databaseURL: "", server: .hosted)
    check(hostedCfg.isComplete && hostedCfg.isHosted, "config: hosted with an R1 code is complete")
    check(!AppConfig(role: .lulu, pairCode: PairCode.generate(), databaseURL: "", server: .hosted).isComplete,
          "config: hosted needs an R1 code")
    check(AppConfig(role: .lulu, pairCode: gen, databaseURL: "").effectiveServer == .hosted, "config: no server key + R1 code → hosted")
    check(AppConfig(role: .lulu, pairCode: PairCode.generate(), databaseURL: "https://x.firebaseio.com").effectiveServer == .firebase,
          "config: no server key + old code → firebase")
    check(!AppConfig(role: .lulu, pairCode: gen, databaseURL: "https://x.firebaseio.com", server: .firebase).isComplete,
          "config: firebase with an R1 code is incomplete")
    do {
        // An old config (no server / relayURL keys) round-trips byte for byte; a hosted one keeps its keys.
        let old = AppConfig(role: .lumei, pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", databaseURL: "https://x.firebaseio.com")
        let enc = JSONEncoder(); enc.outputFormatting = [.sortedKeys]
        let oldJSON = String(decoding: try enc.encode(old), as: UTF8.self)
        check(oldJSON == #"{"databaseURL":"https:\/\/x.firebaseio.com","pairCode":"ABCDEFGHJKLMNPQRSTUVWXYZ","role":"lumei"}"#,
              "config: old config encodes without new keys → \(oldJSON)")
        let back = try JSONDecoder().decode(AppConfig.self, from: try enc.encode(hostedCfg))
        check(back == hostedCfg && back.server == .hosted, "config: hosted round-trip")
        let noURL = try JSONDecoder().decode(AppConfig.self, from: Data(#"{"role":"lulu","pairCode":"R1-AAAAAA-AAAAAA-AAAAAA-AAAAAA","server":"hosted"}"#.utf8))
        check(noURL.databaseURL == "" && noURL.isComplete, "config: hosted without databaseURL decodes")
        let future = try JSONDecoder().decode(AppConfig.self, from: Data(#"{"role":"lulu","pairCode":"ABCDEFGHJKLMNPQRSTUVWXYZ","databaseURL":"https://x.firebaseio.com","server":"mars"}"#.utf8))
        check(future.server == nil && future.effectiveServer == .firebase, "config: unknown server reads as nil")
    } catch { check(false, "config hosted coding \(error)") }

    // MARK: Relay URL
    check(HostedRelay.url(config: nil, defaults: nil, arguments: []) == HostedRelay.defaultURL, "relay url: built-in placeholder")
    check(HostedRelay.defaultURL == "https://relay.richzlulupet.com", "relay url: the author's relay")
    check(HostedRelay.url(config: nil, defaults: nil, arguments: ["x", "--relay-url", "http://127.0.0.1:8787"]) == "http://127.0.0.1:8787",
          "relay url: --relay-url")
    check(HostedRelay.url(config: nil, defaults: nil, arguments: ["--relay-url", "http://evil.example"]) == HostedRelay.defaultURL,
          "relay url: plain http only for localhost")
    var withOwn = hostedCfg; withOwn.relayURL = "https://relay.mine.example"
    check(HostedRelay.url(config: withOwn, defaults: nil, arguments: []) == "https://relay.mine.example", "relay url: config relayURL")
    check(HostedRelay.partnerTooOld(app: "0.22.1") && !HostedRelay.partnerTooOld(app: HostedRelay.minimumAppVersion)
          && !HostedRelay.partnerTooOld(app: nil) && !HostedRelay.partnerTooOld(app: "web"), "relay: version gate")

    // MARK: Vectors (relay/spec/e2e-vectors.json, made with WebCrypto)
    let vfile = repoRoot.appendingPathComponent("relay/spec/e2e-vectors.json")
    guard let vdata = try? Data(contentsOf: vfile), let v = jsonObject(vdata) as? [String: Any],
          let secret = v["secret"] as? String, let cases = v["cases"] as? [[String: Any]] else {
        check(false, "hosted vectors: could not read \(vfile.path)")
        return
    }
    check(HostedCode.parse(v["code"] as? String ?? "") == secret, "vectors: code → secret")
    let keys = PairKeys(secret: secret)
    check(keys.routingId == v["routingId"] as? String, "vectors: routing id \(keys.routingId)")
    check(keys.keyMatches(hex: v["keyHex"] as? String ?? ""), "vectors: key")
    check(PairKeys(code: v["code"] as? String ?? "")?.routingId == keys.routingId, "vectors: keys from the code")
    let sealer = Sealer(keys: keys)
    for c in cases {
        guard let path = c["path"] as? String, let env = c["envelope"] as? [String: Any],
              let nonceHex = c["nonceHex"] as? String, let aadOuter = c["aadOuter"] as? String else { check(false, "vectors: case shape"); continue }
        var outer: [String: OuterValue] = [:]
        for (k, x) in env where k != "n" && k != "c" {
            if let s = x as? String { outer[k] = .string(s) } else if let n = x as? NSNumber { outer[k] = .int(n.int64Value) }
        }
        check((try? Sealer.canonical(outer)) == aadOuter, "vectors: canonical outer \(path)")
        // Open what WebCrypto sealed: the inner JSON equals the vector's.
        let pt = try? sealer.openBytes(path: path, envelope: env)
        let inner = pt.flatMap(jsonObject) as? NSDictionary
        check(inner != nil && inner == (c["inner"] as? NSDictionary), "vectors: open \(path)")
        check(pt.map { Sealer.padBuckets.contains($0.count) } ?? false, "vectors: plaintext padded to a bucket \(path)")
        // Seal the same plaintext bytes with the same nonce: byte-for-byte the same envelope.
        let nonceBytes = Data(stride(from: 0, to: nonceHex.count, by: 2).map { i -> UInt8 in
            let s = nonceHex.index(nonceHex.startIndex, offsetBy: i)
            return UInt8(nonceHex[s..<nonceHex.index(s, offsetBy: 2)], radix: 16)!
        })
        if let pt, let nonce = try? AES.GCM.Nonce(data: nonceBytes), let again = try? sealer.seal(path: path, outer: outer, plaintext: pt, nonce: nonce) {
            check(again["n"] as? String == env["n"] as? String && again["c"] as? String == env["c"] as? String,
                  "vectors: seal byte-for-byte \(path)")
            check(NSDictionary(dictionary: again) == NSDictionary(dictionary: env), "vectors: whole envelope \(path)")
        } else { check(false, "vectors: reseal \(path)") }
        // Tampering: another path, another pair, a changed outer field or a flipped byte do not open.
        check((try? sealer.openBytes(path: path + "x", envelope: env)) == nil, "vectors: moved envelope rejected \(path)")
        check((try? Sealer(keys: PairKeys(secret: String(secret.reversed()))).openBytes(path: path, envelope: env)) == nil,
              "vectors: other pair rejected \(path)")
        if let k = env.keys.first(where: { $0 != "n" && $0 != "c" }) {
            var t = env
            if let n = t[k] as? NSNumber { t[k] = n.int64Value + 1 } else { t[k] = "lumei" == t[k] as? String ? "lulu" : "lumei" }
            check((try? sealer.openBytes(path: path, envelope: t)) == nil, "vectors: changed outer \(k) rejected \(path)")
        }
        if var c64 = env["c"] as? String {
            let first = c64.removeFirst()
            var t = env; t["c"] = String(first == "A" ? "B" : "A") + c64
            check((try? sealer.openBytes(path: path, envelope: t)) == nil, "vectors: flipped ciphertext rejected \(path)")
        }
        // The typed helpers read the vectors the way the app does.
        if path.hasPrefix("messages/") {
            let key = String(path.dropFirst("messages/".count))
            let inner = sealer.openMessage(key: key, value: env)
            let msg = inner.flatMap { Message.decode(firebaseKey: key, value: $0, now: 1_765_000_000_000) }
            check(msg?.text == "今晚吃火锅吗？🍲" && msg?.from == .lulu && msg?.id == key, "vectors: openMessage → Message")
            check(sealer.openMessage(key: key + "x", value: env) == nil, "vectors: openMessage at another key → nil")
        } else if path.hasPrefix("presence/") {
            let r = sealer.openPresence(seat: .lumei, value: env)
            let info = r.flatMap { try? JSONSerialization.data(withJSONObject: $0.object) }.flatMap(PresenceInfo.decode)
            check(r?.opened == true && info?.lastSeen == 1_765_000_001_234 && info?.app == "0.23.0" && info?.place?.name == "上海"
                  && info?.device == "web-00000000-0000-4000-8000-000000000000" && info?.dnd?.mood == "busy",
                  "vectors: openPresence → PresenceInfo")
            let wrongSeat = sealer.openPresence(seat: .lulu, value: env)
            check(wrongSeat?.opened == false && (wrongSeat?.object.keys.sorted() ?? []) == ["device", "lastSeen"],
                  "vectors: presence that does not open = lastSeen (+ device) only")
        } else {
            let tools = sealer.openLeaf(path: path, value: env) as? [String: Any]
            check((tools?["times"] as? [String]) == ["08:00", "20:00"], "vectors: openLeaf tools")
        }
    }

    // MARK: Swift-sealed vectors (relay/spec/vectors-swift-extra.json, checked by JS too)
    runSwiftExtraVectors(sealer: sealer)
    runWebExtraVectors()

    // MARK: Messages: seal → open round trip, outer fields, push hints, padding
    let msgs: [Message] = [
        .text("想你", from: .lulu, ts: 1_765_000_000_100),
        .sticker("hug", from: .lumei, ts: 1_765_000_000_200),
        .poke(from: .lulu, ts: 1_765_000_000_300),
        Message(from: .lulu, kind: .visit, ts: 1_765_000_000_400),
        Message(from: .lumei, kind: .remind, ts: 1_765_000_000_500, remind: .water),
        RemindReply(kind: .water, answer: .later).message(from: .lulu, ackOf: "-Reminder", ts: 1_765_000_000_600),
        Message(from: .lulu, kind: .unknown("voice"), ts: 1_765_000_000_700),
    ]
    let hints = msgs.map(PushHint.of)
    check(hints == ["m", "m", "m", "m", "r", "a", "0"], "push hints \(hints)")
    check(PushHint.of(Message(from: .lulu, kind: .remind, ts: 1, ackOf: "-x")) == "0", "push hint: receipt without remind → 0")
    for var m in msgs {
        m.id = PushKey.generate(at: m.ts)
        guard let body = try? sealer.sealMessage(m), let env = jsonObject(body) as? [String: Any] else { check(false, "seal \(m.kind)"); continue }
        check(Set(env.keys) == ["from", "ts", "kind", "v", "p", "n", "c"] && env["kind"] as? String == "sealed" && env["v"] as? Int == 2
              && env["from"] as? String == m.from.rawValue && (env["ts"] as? NSNumber)?.int64Value == m.ts,
              "sealed message outer fields (\(m.kind.rawValue))")
        let plain = String(decoding: body, as: UTF8.self)
        check(!plain.contains("想你") && !plain.contains("hug") && !plain.contains("water") && !plain.contains("Reminder"),
              "sealed message hides content (\(m.kind.rawValue))")
        let inner = sealer.openMessage(key: m.id, value: env)
        let back = inner.flatMap { Message.decode(firebaseKey: m.id, value: $0) }
        check(back == m, "sealed message round trip (\(m.kind.rawValue))")
        // outer/inner mismatch: a relay that re-seals nothing but swaps `from` is caught by the AAD; a client bug that
        // seals a different inner `from` is caught by the inner check.
        var swapped = env; swapped["from"] = m.from.partner.rawValue
        check(sealer.openMessage(key: m.id, value: swapped) == nil, "sealed message: swapped from rejected")
    }
    do {
        var liar = Message.text("hi", from: .lulu, ts: 5)
        liar.id = "-K"
        let outer: [String: OuterValue] = ["from": .string("lumei"), "ts": .int(5), "kind": .string("sealed"), "v": .int(2), "p": .string("m")]
        let env = try sealer.seal(path: "messages/-K", outer: outer, plaintext: liar.firebasePayload())
        check(sealer.openMessage(key: "-K", value: env) == nil, "sealed message: inner from ≠ outer from rejected")
        let plainMsg = try JSONSerialization.jsonObject(with: liar.firebasePayload())
        check(sealer.openMessage(key: "-K", value: plainMsg) == nil, "hosted: a plaintext message is dropped")
        check(sealer.openMessage(key: "-K", value: "junk") == nil && sealer.openMessage(key: "-K", value: ["kind": "sealed", "n": "x", "c": "y"]) == nil,
              "hosted: junk dropped, no crash")
    } catch { check(false, "sealed message liar \(error)") }
    check(Sealer.padded(Data(repeating: 0x41, count: 1)).count == 128 && Sealer.padded(Data(repeating: 0x41, count: 128)).count == 128
          && Sealer.padded(Data(repeating: 0x41, count: 129)).count == 256 && Sealer.padded(Data(repeating: 0x41, count: 4097)).count == 4097,
          "padding buckets")
    do {
        // A 500-character text (the longest a message can be) fits the relay's 6 KB sealed-message cap.
        var long = Message.text(String(repeating: "长", count: 500), from: .lulu, ts: 9)
        long.id = "-L"
        let body = try sealer.sealMessage(long)
        check(body.count < 6144, "longest text sealed is under the relay cap (\(body.count) bytes)")
    } catch { check(false, "long seal \(error)") }

    // MARK: Presence: plain lastSeen / device / q, the rest sealed
    do {
        let now: Int64 = 1_765_000_000_000
        let place = WeatherPlace(json: ["name": "上海", "latitude": 31.23, "longitude": 121.47, "timezone": "Asia/Shanghai"])
        let payload = PresenceInfo.payload(lastSeen: now, dnd: DNDStatus(mood: "busy", untilMs: now + 60_000),
                                           focus: FocusStatus(json: ["phase": "focus", "until": now + 120_000]),
                                           character: .lulu, mode: .couple, device: "1E2D3C4B-0000-4000-8000-000000000000",
                                           app: "0.23.0", place: place, look: PresenceLook(outfit: "classic", pose: .idle))
        let body = try sealer.sealPresence(seat: .lulu, payload: payload, nowMs: now)
        let env = jsonObject(body) as? [String: Any] ?? [:]
        check(Set(env.keys) == ["lastSeen", "device", "q", "n", "c"], "presence envelope keys \(env.keys.sorted())")
        check((env["q"] as? NSNumber)?.int64Value == now + 120_000, "presence q = the later of 勿扰 / 专注")
        let text = String(decoding: body, as: UTF8.self)
        check(!text.contains("上海") && !text.contains("busy") && !text.contains("0.23.0") && !text.contains("classic") && !text.contains("31.23"),
              "presence hides city / mood / version / look")
        let opened = sealer.openPresence(seat: .lulu, value: env)
        let info = opened.flatMap { try? JSONSerialization.data(withJSONObject: $0.object) }.flatMap(PresenceInfo.decode)
        let expected = PresenceInfo.decode(try JSONSerialization.data(withJSONObject: payload))
        check(opened?.opened == true && info == expected, "presence round trip")
        let indefinite = PresenceInfo.payload(lastSeen: now, dnd: DNDStatus(mood: "busy", untilMs: 0))
        check((jsonObject(try sealer.sealPresence(seat: .lulu, payload: indefinite, nowMs: now)) as? [String: Any])?["q"] as? Int == 0,
              "presence q = 0 for 勿扰 until turned off")
        let plainBeat = PresenceInfo.payload(lastSeen: now, dnd: nil)
        let pe = jsonObject(try sealer.sealPresence(seat: .lumei, payload: plainBeat, nowMs: now)) as? [String: Any] ?? [:]
        check(Set(pe.keys) == ["lastSeen", "n", "c"], "presence without 勿扰 / device: no q, no device")
        let off = jsonObject(try sealer.sealPresence(seat: .lulu, payload: PresenceInfo.payload(lastSeen: 0, dnd: nil, place: place), nowMs: now)) as? [String: Any]
        check((off?["lastSeen"] as? Int) == 0 && off?["c"] != nil, "sign-off keeps the sealed part (city)")
        let expired = PresenceInfo.payload(lastSeen: now, dnd: DNDStatus(mood: "busy", untilMs: now - 1))
        check((jsonObject(try sealer.sealPresence(seat: .lulu, payload: expired, nowMs: now)) as? [String: Any])?["q"] == nil,
              "presence: an expired 勿扰 is not quiet")
    } catch { check(false, "presence seal \(error)") }

    // MARK: Tools leaves
    do {
        let env = try sealer.sealLeaf(path: "tools/lulu/eyedrops/days/2026-12-08/0800", value: ["done": 1, "device": "D"])
        check(Set(env.keys) == ["n", "c"], "tools leaf is {n, c}")
        check((sealer.openLeaf(path: "tools/lulu/eyedrops/days/2026-12-08/0800", value: env) as? [String: Any])?["done"] as? Int == 1,
              "tools leaf round trip")
        check(sealer.openLeaf(path: "tools/lulu/eyedrops/days/2026-12-09/0800", value: env) == nil, "tools leaf moved to another day rejected")
    } catch { check(false, "tools seal \(error)") }

    // MARK: Canonical form refuses what JS could encode differently
    check((try? Sealer.canonical(["a": .string("有中文")])) == nil && (try? Sealer.canonical(["a": .string("a\"b")])) == nil
          && (try? Sealer.canonical(["a": .int(1 << 60)])) == nil, "canonical: only tokens and safe integers")

    // MARK: No key material in logs
    do {
        let code = "R1-TESTVE-CTQRST-UVWXYZ-234567"
        let k = PairKeys(code: code)!
        let s = Sealer(keys: k)
        var dumped = ""
        dump(k, to: &dumped)
        dump(s, to: &dumped)
        let cfg = AppConfig(role: .lulu, pairCode: code, databaseURL: "")
        let lines = [String(describing: k), "\(k)", String(reflecting: k), String(describing: s), String(reflecting: s), dumped,
                     Redact.code(code), Redact.code("ABCDEFGHJKLMNPQRSTUVWXYZ"), Redact.config(cfg)]
        let keyHex = v["keyHex"] as? String ?? "?"
        let secrets = ["TESTVE", "TESTVECTQRST", secret, keyHex, String(keyHex.prefix(16)), k.routingId, "ABCDEFGHJKLMNPQ"]
        let leaks = lines.filter { line in secrets.contains { line.localizedCaseInsensitiveContains($0) } }
        check(leaks.isEmpty, "log helpers never print a code, key or routing id: \(leaks)")
        check(Redact.config(cfg).contains("server=hosted") && Redact.config(cfg).contains("R1-<redacted>"), "redacted config line")
    }

    // MARK: SSETree (presence stream)
    do {
        var tree: [String: Any] = [:]
        SSETree.apply(SSEEvent(event: "put", data: #"{"path":"/","data":{"lulu":{"lastSeen":1},"lumei":{"lastSeen":2}}}"#), to: &tree)
        SSETree.apply(SSEEvent(event: "put", data: #"{"path":"/lumei","data":{"lastSeen":3,"n":"x"}}"#), to: &tree)
        check(((tree["lumei"] as? [String: Any])?["lastSeen"] as? Int) == 3 && ((tree["lulu"] as? [String: Any])?["lastSeen"] as? Int) == 1,
              "sse tree: child put replaces")
        SSETree.apply(SSEEvent(event: "patch", data: #"{"path":"/lulu","data":{"lastSeen":9}}"#), to: &tree)
        SSETree.apply(SSEEvent(event: "put", data: #"{"path":"/lumei/q","data":5}"#), to: &tree)
        check(((tree["lulu"] as? [String: Any])?["lastSeen"] as? Int) == 9 && ((tree["lumei"] as? [String: Any])?["q"] as? Int) == 5
              && ((tree["lumei"] as? [String: Any])?["n"] as? String) == "x", "sse tree: patch merges, deep put")
        SSETree.apply(SSEEvent(event: "put", data: #"{"path":"/lulu","data":null}"#), to: &tree)
        check(tree["lulu"] == nil && tree["lumei"] != nil, "sse tree: null deletes")
        check(!SSETree.apply(SSEEvent(event: "keep-alive", data: "null"), to: &tree), "sse tree: keep-alive ignored")
        SSETree.apply(SSEEvent(event: "put", data: #"{"path":"/","data":null}"#), to: &tree)
        check(tree.isEmpty, "sse tree: root null empties")
    }
}

/// relay/spec/vectors-swift-extra.json: envelopes sealed by THIS code (CryptoKit, fixed nonces) for the cases the
/// WebCrypto vectors do not cover (a reminder, an answer, a heart, presence with `q` and a Mac device id, a tools day
/// leaf). The file is regenerated with LULU_WRITE_SWIFT_VECTORS=1 and checked by node against relay/spec/e2e.mjs
/// (see the file's note); here it must reproduce byte for byte and open.
private func runSwiftExtraVectors(sealer: Sealer) {
    let file = repoRoot.appendingPathComponent("relay/spec/vectors-swift-extra.json")
    let now: Int64 = 1_765_000_000_000
    func nonce(_ b: UInt8) -> AES.GCM.Nonce { try! AES.GCM.Nonce(data: Data(repeating: b, count: 12)) }
    var reminder = Message(from: .lumei, kind: .remind, ts: now + 10, remind: .water, character: .lumei)
    reminder.id = "-OdQ7AbCdEfGhIjKlMn1"
    var answer = RemindReply(kind: .water, answer: .now).message(from: .lulu, ackOf: reminder.id, ts: now + 20)
    answer.id = "-OdQ7AbCdEfGhIjKlMn2"
    var heart = Message.poke(from: .lulu, ts: now + 30)
    heart.id = "-OdQ7AbCdEfGhIjKlMn3"
    var sticker = Message.sticker("hug", from: .lumei, ts: now + 40)
    sticker.id = "-OdQ7AbCdEfGhIjKlMn4"
    let presencePayload = PresenceInfo.payload(lastSeen: now + 50, dnd: DNDStatus(mood: "busy", untilMs: now + 3_600_000),
                                               character: .lulu, mode: .couple, device: "1E2D3C4B-5A69-4788-9900-AABBCCDDEEFF", app: "0.23.0",
                                               look: PresenceLook(outfit: "classic", pose: .idle))
    var cases: [[String: Any]] = []
    func add(_ path: String, _ body: Data, _ inner: Any) {
        cases.append(["path": path, "envelope": (try? JSONSerialization.jsonObject(with: body)) as Any, "inner": inner])
    }
    for (i, m) in [reminder, answer, heart, sticker].enumerated() {
        guard let body = try? sealer.sealMessage(m, nonce: nonce(UInt8(0x11 + i))) else { check(false, "swift vectors: seal"); return }
        add("messages/\(m.id)", body, (try? JSONSerialization.jsonObject(with: m.firebasePayload())) as Any)
    }
    if let body = try? sealer.sealPresence(seat: .lulu, payload: presencePayload, nowMs: now, nonce: nonce(0x21)) {
        var inner = presencePayload; inner["lastSeen"] = nil; inner["device"] = nil
        add("presence/lulu", body, inner)
    }
    let leafPath = "tools/lulu/eyedrops/days/2026-12-08/0800"
    let leafValue: [String: Any] = ["done": now + 60, "device": "1E2D3C4B-5A69-4788-9900-AABBCCDDEEFF"]
    if let env = try? sealer.sealLeaf(path: leafPath, value: leafValue, nonce: nonce(0x31)),
       let body = try? JSONSerialization.data(withJSONObject: env, options: [.sortedKeys]) {
        add(leafPath, body, leafValue)
    }
    let doc: [String: Any] = [
        "note": "Envelopes sealed by LuluCore (CryptoKit, Sources/LuluCore/Hosted.swift) with fixed nonces, same code / key as e2e-vectors.json. Checked by LuluCoreTests (reproduced byte for byte) and by node with relay/spec/e2e.mjs open() (each opens to `inner`). Regenerate: LULU_WRITE_SWIFT_VECTORS=1 swift run LuluCoreTests.",
        "code": "R1-TESTVE-CTQRST-UVWXYZ-234567",
        "routingId": sealer.routingId,
        "cases": cases,
    ]
    if ProcessInfo.processInfo.environment["LULU_WRITE_SWIFT_VECTORS"] == "1",
       let out = try? JSONSerialization.data(withJSONObject: doc, options: [.sortedKeys, .prettyPrinted, .withoutEscapingSlashes]) {
        try? out.write(to: file)
        print("wrote \(file.path)")
    }
    guard let data = try? Data(contentsOf: file), let saved = jsonObject(data) as? [String: Any],
          let savedCases = saved["cases"] as? [[String: Any]] else {
        check(false, "swift vectors: could not read \(file.path)")
        return
    }
    check(savedCases.count == cases.count && savedCases.count == 6, "swift vectors: case count")
    for (a, b) in zip(savedCases, cases) {
        let path = a["path"] as? String ?? "?"
        check(NSDictionary(dictionary: a["envelope"] as? [String: Any] ?? [:]) == NSDictionary(dictionary: b["envelope"] as? [String: Any] ?? [:]),
              "swift vectors: reproduced byte for byte \(path)")
        check((try? sealer.open(path: path, envelope: a["envelope"] as Any)) as? NSDictionary == a["inner"] as? NSDictionary,
              "swift vectors: open \(path)")
    }
}
