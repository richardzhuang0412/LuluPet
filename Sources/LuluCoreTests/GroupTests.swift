import CryptoKit
import Foundation
import LuluCore

// 噜噜客厅 (groups) in LuluCore against relay/spec/group-vectors.json (WebCrypto, relay/spec/group-e2e.mjs), plus the
// pure room rules (GroupRoom.swift).

private let groupRepoRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

private func hexData(_ hex: String) -> Data {
    Data(stride(from: 0, to: hex.count, by: 2).map { i -> UInt8 in
        let s = hex.index(hex.startIndex, offsetBy: i)
        return UInt8(hex[s..<hex.index(s, offsetBy: 2)], radix: 16)!
    })
}

func runGroupCoreTests() {
    // MARK: Vectors
    let vfile = groupRepoRoot.appendingPathComponent("relay/spec/group-vectors.json")
    guard let vdata = try? Data(contentsOf: vfile), let v = (try? JSONSerialization.jsonObject(with: vdata)) as? [String: Any],
          let secret = v["secret"] as? String, let cases = v["cases"] as? [[String: Any]], let forms = v["codeForms"] as? [[String: Any]] else {
        check(false, "group vectors: could not read \(vfile.path)")
        return
    }
    check(GroupKeys.routeInfo == v["routeInfo"] as? String && GroupKeys.keyInfo == v["keyInfo"] as? String
          && GroupKeys.aadPrefix == v["aadPrefix"] as? String, "group vectors: info strings and AAD prefix")
    check(GroupCode.parse(v["code"] as? String ?? "") == secret, "group vectors: code → secret")
    check(GroupCode.format(secret: secret) == v["code"] as? String, "group vectors: display form")
    for f in forms {
        let input = f["input"] as? String ?? ""
        let want = f["secret"] as? String
        check(GroupCode.parse(input) == want, "group vectors: codeForms \(input) → \(want ?? "nil")")
    }
    let keys = GroupKeys(secret: secret)
    check(keys.routingId == v["routingId"] as? String, "group vectors: routing id \(keys.routingId)")
    check(keys.keyMatches(hex: v["keyHex"] as? String ?? ""), "group vectors: key")
    check(PairKeys(secret: secret).routingId == v["pairRoutingIdOfSameSecret"] as? String && PairKeys(secret: secret).routingId != keys.routingId,
          "group vectors: the same secret as R1 gives an unrelated pair room")
    check("\(keys)" == "GroupKeys(<redacted>)" && !"\(keys)".contains(secret) && !String(reflecting: keys).contains(keys.routingId), "group keys: redacted")
    let sealer = keys.sealer
    let pairSealer = Sealer(keys: PairKeys(secret: secret))
    for c in cases {
        guard let path = c["path"] as? String, let env = c["envelope"] as? [String: Any], let nonceHex = c["nonceHex"] as? String,
              let aadOuter = c["aadOuter"] as? String, let innerWant = c["inner"] as? NSDictionary else { check(false, "group vectors: case shape"); continue }
        var outer: [String: OuterValue] = [:]
        for (k, x) in env where k != "n" && k != "c" {
            if let s = x as? String { outer[k] = .string(s) } else if let n = x as? NSNumber { outer[k] = .int(n.int64Value) }
        }
        check((try? Sealer.canonical(outer)) == aadOuter, "group vectors: canonical outer \(path)")
        let pt = try? sealer.openBytes(path: path, envelope: env)
        let inner = pt.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? NSDictionary
        check(inner == innerWant, "group vectors: open \(path)")
        if let pt, let nonce = try? AES.GCM.Nonce(data: hexData(nonceHex)), let again = try? sealer.seal(path: path, outer: outer, plaintext: pt, nonce: nonce) {
            check(NSDictionary(dictionary: again) == NSDictionary(dictionary: env), "group vectors: seal byte-for-byte \(path)")
        } else { check(false, "group vectors: reseal \(path)") }
        check((try? pairSealer.openBytes(path: path, envelope: env)) == nil, "group vectors: a group envelope never opens as a pair's \(path)")
        check((try? sealer.openBytes(path: path + "x", envelope: env)) == nil, "group vectors: moved envelope rejected \(path)")
        // Typed helpers read every case the way the app does, and the typed sealers reproduce the vector's inner.
        let nonce = try! AES.GCM.Nonce(data: hexData(nonceHex))
        if path.hasPrefix("members/") {
            let slot = String(path.dropFirst("members/".count))
            let m = GroupMember.open(slot: slot, value: env, sealer: sealer)
            check(m?.nick == "小王" && m?.character == .lulu && m?.color == 3 && m?.outfit == "classic" && m?.k == "q7x2kd5atm4ne3wb"
                  && m?.joinedAt == 1_765_000_000_000 && m?.app == "0.24.0", "group vectors: GroupMember.open")
            if let m, let again = try? m.seal(sealer, nonce: nonce), let back = try? sealer.open(path: path, envelope: again) as? NSDictionary {
                check(back == innerWant && again["k"] as? String == m.k && (again["at"] as? NSNumber)?.int64Value == m.at, "group vectors: GroupMember.seal → same inner")
            } else { check(false, "group vectors: member reseal") }
            check(GroupMember.open(slot: "m2", value: env, sealer: sealer) == nil, "group vectors: member record at another slot rejected")
            var otherK = env; otherK["k"] = "a2b3c4d5e6f7g2h3"
            check(GroupMember.open(slot: slot, value: otherK, sealer: sealer) == nil, "group vectors: outer k changed → rejected")
            // inner k ≠ outer k (sealed by a confused client) → dropped
            if let liar = try? sealer.seal(path: path, outer: ["k": .string("a2b3c4d5e6f7g2h3"), "at": .int(1)],
                                           plaintext: JSONSerialization.data(withJSONObject: ["k": "q7x2kd5atm4ne3wb", "nick": "x", "character": "lulu", "color": 1, "joinedAt": 1])) {
                check(GroupMember.open(slot: slot, value: liar, sealer: sealer) == nil, "group member: inner k ≠ outer k → dropped")
            }
        } else if path.hasSuffix("/room") {
            let pos = RoomPos.open(slot: "m2", value: env, sealer: sealer)
            check(pos == RoomPos(x: 0.625, y: 0, facing: "l", action: "walk", at: 1_765_000_005_500, dur: 3000), "group vectors: RoomPos.open")
            if let pos, let again = try? pos.seal(slot: "m2", sealer, nonce: nonce), let back = try? sealer.open(path: path, envelope: again) as? NSDictionary {
                check(back == innerWant, "group vectors: RoomPos.seal → same inner")
            }
            check(RoomPos.open(slot: "m3", value: env, sealer: sealer) == nil, "group vectors: room of another slot rejected")
        } else if path.hasPrefix("presence/") {
            var node = env
            node["room"] = (cases.first { $0["path"] as? String == "presence/m2/room" })?["envelope"]
            let p = GroupPresence.open(slot: "m2", value: node, sealer: sealer)
            check(p?.opened == true && p?.lastSeen == 1_765_000_005_000 && p?.device == "web-00000000-0000-4000-8000-000000000001"
                  && p?.info.character == .lumei && p?.info.outfit == "lace" && p?.info.dnd?.mood == "busy" && p?.roomOpen == true
                  && p?.info.app == "0.24.0" && p?.room?.x == 0.625, "group vectors: GroupPresence.open (with the room child)")
            let wrong = GroupPresence.open(slot: "m1", value: env, sealer: sealer)
            check(wrong?.opened == false && wrong?.lastSeen == 1_765_000_005_000 && wrong?.roomOpen == false, "group presence: does not open → lastSeen only")
            let inner = GroupPresence.inner(character: .lumei, outfit: "lace", pose: .idle, dnd: DNDStatus(mood: "busy", untilMs: 0), focus: nil,
                                            app: "0.24.0", roomOpen: true, activeAt: nil)
            if let again = try? GroupPresence.sealHeartbeat(slot: "m2", lastSeen: 1_765_000_005_000, device: "web-00000000-0000-4000-8000-000000000001",
                                                            inner: inner, sealer, nonce: nonce),
               let back = try? sealer.open(path: path, envelope: again) as? NSDictionary {
                check(back == innerWant && Set(again.keys) == ["lastSeen", "device", "n", "c"], "group vectors: sealHeartbeat → same inner, outer {lastSeen, device}")
            } else { check(false, "group vectors: heartbeat reseal") }
        } else if path.hasPrefix("messages/") {
            let key = String(path.dropFirst("messages/".count))
            let m = GroupMessage.open(key: key, value: env, sealer: sealer)
            check(m != nil && NSDictionary(dictionary: m!.fields.mapValues(\.any)) == innerWant, "group vectors: GroupMessage.open \(key)")
            if let m {
                check(env["p"] as? String == m.kind.pushHint, "group vectors: push hint \(m.kind.raw) = \(m.kind.pushHint)")
                if let again = try? m.seal(sealer, nonce: nonce), let back = try? sealer.open(path: path, envelope: again) as? NSDictionary {
                    check(back == innerWant && NSDictionary(dictionary: again).removingNC == NSDictionary(dictionary: env).removingNC,
                          "group vectors: GroupMessage.seal → same inner and outer \(key)")
                }
                switch m.kind {
                case .text: check(m.text == "今晚开黑吗？🎮" && m.to == nil && m.nick == "小王" && m.from == "m1", "group vectors: text to everyone")
                case .sticker: check(m.stickerId == "wave" && m.to == "m1" && m.character == .lumei, "group vectors: sticker @m1")
                case .gather: check(m.until == 1_765_001_812_000, "group vectors: gather until")
                case .gatherReply: check(m.of == "-OdQ7GrpGather000003" && m.answer == .later, "group vectors: gather reply")
                case .emote: check(m.emote == "happy", "group vectors: emote")
                default: check(false, "group vectors: unexpected kind \(m.kind.raw)")
                }
            }
            check(GroupMessage.open(key: key + "x", value: env, sealer: sealer) == nil, "group vectors: message at another key rejected")
            var swapped = env; swapped["from"] = "m3"
            check(GroupMessage.open(key: key, value: swapped, sealer: sealer) == nil, "group vectors: swapped from rejected")
        } else if path == "meta/name" {
            let meta = GroupMeta.open(value: env, sealer: sealer)
            check(meta == GroupMeta(name: "周五开黑小分队", by: "m1", nick: "小王", at: 1_765_000_015_000), "group vectors: GroupMeta.open")
            if let meta, let again = try? meta.seal(sealer, nonce: nonce), let back = try? sealer.open(path: path, envelope: again) as? NSDictionary {
                check(back == innerWant, "group vectors: GroupMeta.seal → same inner")
            }
        }
    }

    // MARK: Codes
    let gen = GroupCode.generate()
    check(gen.hasPrefix("G1-") && gen.count == 30 && GroupCode.isValid(gen) && !HostedCode.isValid(gen) && !PairCode.isValid(PairCode.normalize(gen)),
          "group code: generate → G1-…, rejected as R1 and as an old code")
    check(GroupCode.generate() != GroupCode.generate(), "group code: random")
    check(GroupCode.masked(gen).hasPrefix("G1-") && GroupCode.masked(gen).contains(" •••• ") && !GroupCode.masked(gen).contains(String(GroupCode.parse(gen)!.dropFirst(4).dropLast(4))),
          "group code: masked")
    check(GroupCode.find(in: "来噜噜客厅开黑：\(gen)（打开噜噜桌宠 → 群 → 加入）") == gen, "group code: found in an invite line")
    check(GroupCode.find(in: "没有码 R1-TESTVE-CTQRST-UVWXYZ-234567") == nil, "group code: an R1 code in text is not a group code")
    let inv = GroupInvite.text(code: gen, server: .firebase, databaseURL: "https://x-default-rtdb.firebaseio.com")
    check(GroupInvite.parse(inv)?.code == gen && GroupInvite.parse(inv)?.databaseURL == "https://x-default-rtdb.firebaseio.com", "group invite: self-hosted carries the URL")
    check(GroupInvite.parse(GroupInvite.text(code: gen, server: .hosted, databaseURL: nil))?.databaseURL == nil, "group invite: hosted has no URL")
    check(Redact.groupCode(gen) == "G1-<redacted>", "group code: redacted in logs")
    let ck = GroupSlot.newClaimKey()
    check(GroupSlot.isClaimKey(ck) && ck != GroupSlot.newClaimKey() && !GroupSlot.isClaimKey("ABCDEFGHJKLMNPQR") && !GroupSlot.isClaimKey("short"),
          "claim key: 16 × [a-z2-7]")
    check(GroupSlot.all == ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"] && GroupSlot.isValid("m8") && !GroupSlot.isValid("m9") && !GroupSlot.isValid("m0"),
          "slots m1…m8")
    check(GroupSlot.claimStep(status: 200) == .claimed && GroupSlot.claimStep(status: 412) == .next && GroupSlot.claimStep(status: 403) == .next
          && GroupSlot.claimStep(status: 404) == .failed(404), "claim: 200 mine, 412 / 403 next, else error")

    // MARK: Room positions (isRoomPos)
    func rp(_ d: [String: Any]) -> RoomPos? { RoomPos(json: d) }
    check(rp(["x": 0.5, "facing": "r", "action": "idle", "at": 1]) != nil, "room: minimal sample")
    check(rp(["x": 1.2, "facing": "r", "action": "idle", "at": 1]) == nil && rp(["x": -0.1, "facing": "r", "action": "idle", "at": 1]) == nil,
          "room: x outside 0…1 rejected")
    check(rp(["x": 0.5, "y": 2, "facing": "r", "action": "idle", "at": 1]) == nil, "room: y outside 0…1 rejected")
    check(rp(["x": 0.5, "facing": "up", "action": "idle", "at": 1]) == nil, "room: facing l / r only")
    check(rp(["x": 0.5, "facing": "l", "action": "", "at": 1]) == nil && rp(["x": 0.5, "facing": "l", "action": String(repeating: "a", count: 25), "at": 1]) == nil,
          "room: action 1–24 chars")
    check(rp(["x": 0.5, "facing": "l", "action": "walk", "at": 1.5]) == nil && rp(["x": 0.5, "facing": "l", "action": "walk"]) == nil, "room: at = safe integer")
    check(rp(["x": 0.5, "facing": "l", "action": "walk", "at": 1, "dur": 60_001]) == nil && rp(["x": 0.5, "facing": "l", "action": "walk", "at": 1, "dur": -1]) == nil
          && rp(["x": 0.5, "facing": "l", "action": "walk", "at": 1, "dur": 60_000]) != nil, "room: dur 0…60000")
    check(rp(["x": true, "facing": "l", "action": "walk", "at": 1]) == nil, "room: a boolean is not a number")

    var book = RoomBook()
    check(book.accept(slot: "m1", RoomPos(x: 0.2, facing: "r", action: "idle", at: 10)), "room book: first sample")
    check(!book.accept(slot: "m1", RoomPos(x: 0.9, facing: "r", action: "idle", at: 9)) && book.latest["m1"]?.x == 0.2, "room book: an older late sample is dropped")
    check(!book.accept(slot: "m1", RoomPos(x: 0.9, facing: "r", action: "idle", at: 10)), "room book: same at is not newer")
    check(book.accept(slot: "m1", RoomPos(x: 0.7, facing: "r", action: "walk", at: 11)) && book.latest["m1"]?.x == 0.7, "room book: newest wins")

    let walk = RoomPos(x: 0.8, facing: "r", action: "walk", at: 5, dur: 2000)
    let mo = RoomMotion(fromX: 0.2, fromY: 0, target: walk, start: 100)
    check(abs(mo.position(101).x - 0.5) < 1e-9 && mo.isMoving(101) && mo.action(101) == "walk", "motion: halfway after half the dur")
    check(mo.position(103).x == 0.8 && !mo.isMoving(103) && mo.action(103) == "idle", "motion: walk turns into idle after dur")
    check(RoomMotion(fromX: 0.2, fromY: 0, target: RoomPos(x: 0.4, facing: "r", action: "happy", at: 1), start: 0).position(0).x == 0.4,
          "motion: no dur = jump")
    check(RoomMotion(fromX: 0.2, fromY: 0, target: RoomPos(x: 0.4, facing: "r", action: "sleep", at: 1, dur: 100), start: 0).action(5) == "sleep",
          "motion: other actions stay after dur")
    let re = mo.retarget(RoomPos(x: 0.1, facing: "l", action: "drag", at: 6, dur: 500), now: 101)
    check(abs(re.fromX - 0.5) < 1e-9 && re.target.x == 0.1, "motion: a new sample starts from where the pet shows now")

    var drag = DragThrottle()
    let s1 = drag.offer(x: 0.3, y: 0.2, now: 10, at: 1000)
    check(s1?.action == "drag" && s1?.dur == 500 && s1?.y == 0.2, "drag: first sample at once")
    check(drag.offer(x: 0.35, y: 0, now: 10.2, at: 1200) == nil && drag.offer(x: 0.36, y: 0, now: 10.49, at: 1490) == nil, "drag: ≤ 2 Hz")
    let s2 = drag.offer(x: 0.25, y: 0, now: 10.5, at: 1500)
    check(s2 != nil && s2?.facing == "l" && s2?.y == nil, "drag: next sample after 500 ms, facing follows")
    let fin = drag.drop(x: 0.4, at: 1600)
    check(fin.action == "idle" && fin.dur == 300 && fin.facing == "r", "drag: final sample on drop")
    var count = 0
    var d2 = DragThrottle()
    for i in 0..<100 where d2.offer(x: Double(i) / 100, y: 0, now: Double(i) * 0.05, at: Int64(i * 50)) != nil { count += 1 }
    check(count == 10, "drag: 5 s of 20 Hz mouse events → 10 samples (\(count))")

    var rng = SystemRandomNumberGenerator()
    for _ in 0..<50 {
        let w = RoomWander.walk(from: 0.5, at: 1, using: &rng)
        let gap = RoomWander.nextGap(using: &rng)
        check(w.action == "walk" && w.x >= RoomLayout.minX && w.x <= RoomLayout.maxX && (1500...8000).contains(w.dur ?? 0)
              && (w.facing == "l") == (w.x < 0.5) && gap >= 9 && gap <= 21, "wander: one sample per walk inside the floor")
        if !(w.action == "walk") { break }
    }
    check(abs((RoomWander.nextGap(using: &rng) + RoomWander.nextGap(using: &rng)) / 2 - 15) < 6.1, "wander: ~15 s between walks")
    check(Set(GroupSlot.all.map(RoomLayout.homeX)).count == 8 && GroupSlot.all.map(RoomLayout.homeX).allSatisfy { $0 > 0 && $0 < RoomLayout.maxX },
          "layout: home spots distinct per slot")
    let mids = (0..<3).map { RoomLayout.gatherX(index: $0, count: 3) }
    check(mids == mids.sorted() && abs(mids[1] - 0.46) < 1e-9, "layout: gather spots around the middle")
    let wave = RoomLayout.waveDelays(["m3": 0.2, "m1": 0.7, "m2": 0.5])
    check(wave == ["m3": 0, "m2": 0.25, "m1": 0.5], "layout: wave left to right, 0.25 s apart")
    check(RoomLayout.Size.m.width == 520 && RoomLayout.Size.s.petHeight == 56 && RoomLayout.Size.l.stageHeight == 220, "layout: S / M / L")

    // MARK: Seat (one writer per member)
    let now: Int64 = 1_765_000_000_000
    let mine = GroupPresence(lastSeen: now - 10_000, device: "MAC-B", activeAt: now - 60_000)
    check(GroupSeat.shouldWrite(slotPresence: nil, myDevice: "MAC-A", myActiveAt: now, now: now), "seat: nobody → write")
    check(GroupSeat.shouldWrite(slotPresence: mine, myDevice: "MAC-B", myActiveAt: now, now: now), "seat: my own device → write")
    check(!GroupSeat.shouldWrite(slotPresence: mine, myDevice: "MAC-A", myActiveAt: now - 120_000, now: now), "seat: the other Mac had input later → yield")
    check(!GroupSeat.shouldWrite(slotPresence: mine, myDevice: "MAC-A", myActiveAt: now - 1000, now: now), "seat: the holder had input within a minute → keep it")
    check(GroupSeat.shouldWrite(slotPresence: GroupPresence(lastSeen: now - 10_000, device: "MAC-B", activeAt: now - 90_000), myDevice: "MAC-A",
                                myActiveAt: now - 1000, now: now), "seat: the holder is idle, input here is newer → take over")
    check(!GroupSeat.shouldWrite(slotPresence: GroupPresence(lastSeen: now - 1000, device: "MAC-B", activeAt: now - 4000), myDevice: "MAC-A",
                                 myActiveAt: now - 3000, now: now), "seat: both in use → no flapping, the holder keeps it")
    check(GroupSeat.shouldWrite(slotPresence: GroupPresence(lastSeen: now - 200_000, device: "MAC-B", activeAt: now), myDevice: "MAC-A", myActiveAt: 0, now: now),
          "seat: the other device is offline → write")
    check(GroupSeat.shouldWrite(slotPresence: GroupPresence(lastSeen: now, device: "web-1", activeAt: now - 61_000), myDevice: "MAC-A", myActiveAt: 0, now: now)
          && !GroupSeat.shouldWrite(slotPresence: GroupPresence(lastSeen: now, device: "web-1", activeAt: now), myDevice: "MAC-A", myActiveAt: now, now: now),
          "seat: a Mac takes over from an idle web tab, not from one in use")
    runRoomParityTests()
    check(GroupPresence(lastSeen: now - 119_000).isOnline(now: now) && !GroupPresence(lastSeen: now - 120_000).isOnline(now: now)
          && !GroupPresence(lastSeen: 0).isOnline(now: now), "online = lastSeen within 120 s")

    // MARK: Messages, gather, log
    let prof = GroupProfile(nick: "小王", character: .lulu, color: 3, outfit: "classic")
    let me = GroupMember(slot: "m1", k: ck, at: now, profile: prof, joinedAt: now)
    let other = GroupMember(slot: "m2", k: GroupSlot.newClaimKey(), at: now, profile: GroupProfile(nick: "阿梅", character: .lumei, color: 2), joinedAt: now)
    let t = GroupMessage.make(.text, from: me, ts: now, to: "m2", extra: ["text": .string("今晚？"), "future": .string("kept")])
    check(t.to == "m2" && t.text == "今晚？" && t.fields["future"] == .string("kept") && t.k == ck && PushKey.isValid(t.id) && t.color == 3,
          "group message: make (to, text, unknown field kept)")
    check(GroupMessage.make(.poke, from: me, ts: now, to: "m1").to == nil, "group message: to myself = everyone")
    if let env = try? t.seal(sealer), let back = GroupMessage.open(key: t.id, value: env, sealer: sealer) {
        check(back == t, "group message: seal → open round trip (unknown fields kept)")
        let plain = String(decoding: try! JSONSerialization.data(withJSONObject: env), as: UTF8.self)
        check(!plain.contains("今晚") && !plain.contains("m2\"") && !plain.contains("小王") && !plain.contains(ck), "group message: to / text / nick / k are sealed")
    } else { check(false, "group message: round trip") }
    let unknown = GroupMessage(id: "-U", fields: ["from": .string("m1"), "kind": .string("vote"), "ts": .int(1), "v": .int(1)])
    check(unknown.kind == .unknown("vote") && unknown.kind.pushHint == "0" && GroupLogLine.text(unknown, members: [:], stickerLabel: { _ in nil }) == nil,
          "group message: unknown kind kept, not listed")
    let g = GroupMessage.make(.gather, from: me, ts: now, extra: ["until": .int(now + GroupMessage.gatherMs)])
    var r1 = GroupMessage.make(.gatherReply, from: other, ts: now + 1000, extra: ["of": .string(g.id), "answer": .string("later")])
    let r2 = GroupMessage.make(.gatherReply, from: other, ts: now + 2000, extra: ["of": .string(g.id), "answer": .string("in")])
    r1.id = "-r1"
    let gs = GatherState.current([g, r1, r2], now: now + 3000)
    check(gs?.answers["m2"] == .in && gs?.comingSlots == ["m1", "m2"] && gs?.isActive(now: now + 3000) == true, "gather: latest answer per slot, caller comes")
    check(GatherState.current([g, r2], now: now + GroupMessage.gatherMs + 1) == nil, "gather: expires after 30 min")
    check(GatherState.current([g, GroupMessage.make(.gatherReply, from: other, ts: now, extra: ["of": .string("-other"), "answer": .string("in")])], now: now)?.answers.isEmpty == true,
          "gather: replies to another gather ignored")
    let members = ["m1": me, "m2": other]
    check(GroupLogLine.text(t, members: members, stickerLabel: { _ in nil }) == "@阿梅 今晚？", "log: @ shown to everyone")
    check(GroupLogLine.text(GroupMessage.make(.poke, from: me, ts: now), members: members, stickerLabel: { _ in nil }) == "戳了戳大家", "log: poke everyone")
    check(GroupLogLine.text(GroupMessage.make(.sticker, from: me, ts: now, extra: ["stickerId": .string("wave")]), members: members, stickerLabel: { _ in "挥手" }) == "[表情] 挥手",
          "log: sticker label")
    check(!GroupSender.isFormer(t, members: members) && GroupSender.isFormer(t, members: ["m1": other]), "log: a message from a former holder of the slot")

    // MARK: Config (own key, never inside `config`)
    let suite = "lulupet.test-group-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    let cfg = GroupConfig(code: gen, server: .hosted, slot: "m3", k: ck, joinedAt: now, profile: prof, name: "开黑")
    GroupConfig.save(cfg, defaults)
    check(GroupConfig.load(defaults) == cfg && defaults.data(forKey: "groupConfig") != nil && defaults.data(forKey: "config") == nil,
          "group config: saved under groupConfig only")
    check(cfg.isComplete && !GroupConfig(code: gen, server: .firebase, slot: "m3", k: ck, joinedAt: 0, profile: prof).isComplete
          && GroupConfig(code: gen, server: .firebase, databaseURL: "http://127.0.0.1:9", slot: "m3", k: ck, joinedAt: 0, profile: prof).isComplete,
          "group config: self-hosted needs a database URL")
    ConfigStore(profile: String(suite.dropFirst("lulupet.".count))).save(AppConfig(role: .lulu, pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", databaseURL: "https://x"))
    check(GroupConfig.load(defaults) == cfg, "group config: saving the pair config leaves the group alone")
    GroupConfig.save(nil, defaults)
    check(GroupConfig.load(defaults) == nil, "group config: cleared")
    defaults.removePersistentDomain(forName: suite)
    check(GroupColors.firstFree(used: [0, 1, 3]) == 2 && GroupColors.firstFree(used: Array(0..<8) + [0]) == 1, "colours: first free, else least used")
    check(GroupProfile.cleanNick("  一二三四五六七八九  ") == "一二三四五六七八" && GroupProfile.cleanNick("  ") == "我", "nick: ≤ 8, never empty")

    // MARK: Group history (separate file)
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lulu-group-hist-\(UUID().uuidString)")
    let h = GroupHistoryStore(directory: dir)
    let added = h.merge([r2, t, g])
    check(added.count == 3 && h.merge([t]).isEmpty && h.all().map(\.id) == [t.id, g.id, r2.id].sorted { a, b in
        let ma = [t, g, r2].first { $0.id == a }!, mb = [t, g, r2].first { $0.id == b }!
        return ma.ts == mb.ts ? a < b : ma.ts < mb.ts
    }, "group history: merge dedupes, ordered by ts")
    let h2 = GroupHistoryStore(directory: dir)
    check(h2.all() == h.all() && h2.newestTs == now + 2000 && h2.fileURL.lastPathComponent == "history.jsonl", "group history: survives a reload")
    check(GroupHistoryStore.directory(profile: "x", routingId: keys.routingId).path.hasSuffix("LuluPet/x/groups/\(keys.routingId)"),
          "group history: <profile>/groups/<routingId>/history.jsonl")
    h2.markUnsent(t.id)
    h2.markUnsent(g.id)
    check(h2.clearUnsent([g.id, "nope"]) == [g.id] && GroupHistoryStore(directory: dir).unsent == [t.id], "group history: unsent ids, kept in unsent.json")
    h2.remove(ids: [t.id])
    let h3 = GroupHistoryStore(directory: dir)
    check(h3.all().map(\.id).sorted() == [g.id, r2.id].sorted() && h3.merge([t]).count == 1, "group history: remove rewrites the file (the id may come again)")
    h2.deleteAll()
    check(!FileManager.default.fileExists(atPath: dir.path) && h2.unsent.isEmpty, "group history: deleteAll (unsent too)")

    // MARK: The desktop pet's cue while the 客厅 is closed (@me / 开黑集合)
    let wang = GroupMember(slot: "m2", k: "a2b3c4d5e6f7g2h3", at: 1, profile: GroupProfile(nick: "小王", character: .lulu, color: 0), joinedAt: 1)
    check(GroupCue.atMe(GroupMessage.make(.text, from: wang, ts: 1, to: "m1", extra: ["text": .string("今晚来吗")]), stickerLabel: { _ in nil }) == "小王 @了你：今晚来吗",
          "cue: @me text")
    check(GroupCue.atMe(GroupMessage.make(.sticker, from: wang, ts: 1, to: "m1", extra: ["stickerId": .string("flower")]), stickerLabel: { _ in "送你花" }) == "小王 @了你：[表情] 送你花"
          && GroupCue.atMe(GroupMessage.make(.poke, from: wang, ts: 1, to: "m1"), stickerLabel: { _ in nil }) == "小王 戳了戳你 👉"
          && GroupCue.atMe(GroupMessage.make(.gather, from: wang, ts: 1), stickerLabel: { _ in nil }) == nil, "cue: sticker / poke; not for other kinds")
    let long = GroupCue.atMe(GroupMessage.make(.text, from: wang, ts: 1, to: "m1", extra: ["text": .string(String(repeating: "长", count: 60))]), stickerLabel: { _ in nil }) ?? ""
    check(long.count == GroupCue.maxChars && long.hasSuffix("…") && GroupCue.gather(nick: "小王") == "小王喊大家开黑！🎮", "cue: clipped; 集合 line")
    check(GroupCue.allowed(dnd: false, focus: false, fullscreen: false, loungeOpen: false)
          && !GroupCue.allowed(dnd: true, focus: false, fullscreen: false, loungeOpen: false)
          && !GroupCue.allowed(dnd: false, focus: true, fullscreen: false, loungeOpen: false)
          && !GroupCue.allowed(dnd: false, focus: false, fullscreen: true, loungeOpen: false)
          && !GroupCue.allowed(dnd: false, focus: false, fullscreen: false, loungeOpen: true), "cue: never during 勿扰 / 专注 / fullscreen, or with the room open")
}

private extension NSDictionary {
    var removingNC: NSDictionary {
        let m = NSMutableDictionary(dictionary: self)
        m.removeObjects(forKeys: ["n", "c"])
        return m
    }
}

/// relay/spec/group-room.json: what must look the same in every room (colours, emotes, default and 集合 spots, walk
/// times, away, the seat rule). web/tests/room-parity.test.mjs checks the web / Windows code against the same file.
func runRoomParityTests() {
    let file = groupRepoRoot.appendingPathComponent("relay/spec/group-room.json")
    guard let data = try? Data(contentsOf: file), let r = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let colors = r["colors"] as? [String], let emotes = r["emotes"] as? [[String: String]], let homes = r["homeX"] as? [String: Double],
          let floor = r["floor"] as? [String: Double], let walk = r["walk"] as? [String: Any], let gather = r["gather"] as? [String: Any],
          let seat = r["seat"] as? [String: Any], let cases = seat["cases"] as? [[String: Any]] else {
        check(false, "room parity: could not read \(file.path)")
        return
    }
    let num = { (v: Any?) -> Int64 in (v as? NSNumber)?.int64Value ?? -1 }
    check(GroupColors.hex == colors && GroupColors.names == (r["colorNames"] as? [String] ?? []), "room parity: colours 0–7")
    check(RoomEmote.all.map(\.emote) == emotes.map { $0["emote"] ?? "" } && RoomEmote.all.map(\.emoji) == emotes.map { $0["emoji"] ?? "" }
          && RoomEmote.all.map(\.label) == emotes.map { $0["label"] ?? "" }, "room parity: emote tokens, bubbles, labels")
    check(GroupSlot.all.allSatisfy { abs(RoomLayout.homeX(slot: $0) - (homes[$0] ?? -1)) < 1e-9 }, "room parity: default spots per slot")
    check(RoomLayout.minX == floor["minX"] && RoomLayout.maxX == floor["maxX"] && RoomLayout.doorX == floor["doorX"], "room parity: floor and door")
    check(RoomWander.speed == walk["speed"] as? Double, "room parity: walk speed")
    for e in (walk["examples"] as? [[String: Double]]) ?? [] {
        let w = RoomWander.walk(from: e["from"] ?? 0, to: e["to"] ?? 0, at: 1)
        check(abs(Double(w.dur ?? 0) - (e["dur"] ?? 0)) <= 1, "room parity: walk \(e["from"] ?? 0) → \(e["to"] ?? 0) takes \(e["dur"] ?? 0) ms")
    }
    for (count, spots) in (gather["spots"] as? [String: [Double]]) ?? [:] {
        let n = Int(count) ?? 0
        check(spots.count == n && (0..<n).allSatisfy { abs(RoomLayout.gatherX(index: $0, count: n) - spots[$0]) < 1e-6 }, "room parity: 集合 spots for \(n)")
    }
    let bub = r["bubbles"] as? [String: Any] ?? [:]
    let bubCases = bub["cases"] as? [[String: Any]] ?? []
    check(!bubCases.isEmpty, "room parity: bubble cases present")
    for c in bubCases {
        let boxes = ((c["boxes"] as? [[Double]]) ?? []).map { (minX: $0[0], maxX: $0[1], bottom: $0[2], height: $0[3]) }
        let got = RoomLayout.bubbleLifts(boxes, gap: bub["gap"] as? Double ?? 3)
        check(got == (c["lifts"] as? [Double] ?? []), "room parity: bubbles — \(c["name"] as? String ?? "?") \(got)")
    }
    check(RoomStatus.awayMs == num(r["awayMs"]), "room parity: away after 10 min without input")
    check(GroupSeat.inUseMs == num(seat["inUseMs"]) && GroupSeat.slackMs == num(seat["slackMs"]), "room parity: seat constants")
    for c in cases {
        let p = (c["holder"] as? [String: Any]).map {
            GroupPresence(lastSeen: num($0["lastSeen"]), device: $0["device"] as? String, activeAt: $0["activeAt"] == nil ? nil : num($0["activeAt"]))
        }
        let got = GroupSeat.shouldWrite(slotPresence: p, myDevice: c["myDevice"] as? String ?? "", myActiveAt: num(c["myActiveAt"]), now: num(c["now"]))
        check(got == (c["write"] as? Bool), "room parity: seat — \(c["name"] as? String ?? "?")")
    }
}
