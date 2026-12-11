import Foundation
import LuluCore
import LuluSync

// 噜噜客厅 in LuluSync: GroupClient / GroupSetup / GroupChannel against the stub (sealed writes, conditional claims,
// the presence tree, message events).

private func stubBody(_ i: Int) -> [String: Any]? {
    StubProtocol.requests[i].body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
}

private func jsonText(_ v: Any) -> String { String(decoding: try! JSONSerialization.data(withJSONObject: v), as: UTF8.self) }

@MainActor
func runGroupSyncTests() async {
    let code = "G1-GRPVEC-TQRSTU-VWXYZ2-345678"
    let keys = GroupKeys(code: code)!
    let rid = keys.routingId
    let sealer = keys.sealer
    let cfg = URLSessionConfiguration.ephemeral
    cfg.protocolClasses = [StubProtocol.self]
    let session = URLSession(configuration: cfg)
    let base = "/groups/\(rid)"
    let profile = GroupProfile(nick: "小王", character: .lulu, color: 3, outfit: "classic")
    func reset(_ replies: [String: StubProtocol.Reply]) {
        StubProtocol.replies = replies
        StubProtocol.requests = []
        StubProtocol.ifMatch = []
    }

    // MARK: URLs and forConfig
    check((try? SealedRoom.url(databaseURL: "http://127.0.0.1:8787/", section: SealedRoom.groups, id: rid, path: "members/m1").absoluteString)
          == "http://127.0.0.1:8787/groups/\(rid)/members/m1.json", "group room: URL")
    check((try? SealedRoom.rootURL(databaseURL: "http://127.0.0.1:8787", section: SealedRoom.groups, id: rid).absoluteString)
          == "http://127.0.0.1:8787/groups/\(rid).json", "group room: whole-group URL")
    let suite = "lulupet.test-groupsync-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defaults.set("http://127.0.0.1:8787", forKey: HostedRelay.defaultsKey)
    let gc = GroupConfig(code: code, server: .hosted, slot: "m2", k: "a2b3c4d5e6f7g2h3", joinedAt: 1, profile: profile)
    let hostedClient = GroupClient.forConfig(gc, defaults: defaults, session: session)
    check(hostedClient?.room.databaseURL == "http://127.0.0.1:8787" && hostedClient?.room.id == rid && hostedClient?.server == .hosted,
          "group client: hosted → relay URL + routing id")
    var own = gc; own.server = .firebase; own.databaseURL = "https://x-default-rtdb.firebaseio.com"
    check(GroupClient.forConfig(own, defaults: defaults, session: session)?.room.databaseURL == "https://x-default-rtdb.firebaseio.com",
          "group client: self-hosted → own database, same routing id")
    defaults.removePersistentDomain(forName: suite)
    let client = GroupClient(databaseURL: "http://127.0.0.1:8787", keys: keys, server: .hosted, session: session)

    // MARK: Claim: m1 taken (shallow), m2 lost the race (412), m3 taken by another k (403), m4 mine
    reset([
        "GET \(base)/members.json": .init(status: 200, body: #"{"m1":true}"#),
        "PUT \(base)/members/m2.json": .init(status: 412, body: #"{"k":"zzzzzzzzzzzzzzzz"}"#),
        "PUT \(base)/members/m3.json": .init(status: 403, body: #"{"error":"Permission denied (slot taken)"}"#),
        "PUT \(base)/members/m4.json": .init(status: 200, body: "{}"),
    ])
    let claimed = try? await client.claimSlot(profile: profile, k: "q7x2kd5atm4ne3wb", joinedAt: 1_765_000_000_000, app: "0.24.0")
    let puts = StubProtocol.requests.indices.filter { StubProtocol.requests[$0].method == "PUT" }
    check(claimed?.slot == "m4" && puts.count == 3, "claim: shallow skip, 412 → next, 403 → next, 200 → mine (\(claimed?.slot ?? "nil"))")
    check(puts.allSatisfy { StubProtocol.ifMatch[$0] == "null_etag" }, "claim: every PUT is conditional (if-match: null_etag)")
    check(StubProtocol.requests.first?.url.query == "shallow=true", "claim: members?shallow=true first")
    if let i = puts.last, let env = stubBody(i) {
        check(Set(env.keys) == ["k", "at", "n", "c"] && env["k"] as? String == "q7x2kd5atm4ne3wb", "claim: outer {k, at, n, c}")
        check(GroupMember.open(slot: "m4", value: env, sealer: sealer)?.nick == "小王", "claim: sealed for that slot's path")
        check(!jsonText(env).contains("小王") && !jsonText(env).contains("classic"), "claim: nick / outfit sealed")
    }
    reset(["GET \(base)/members.json": .init(status: 200, body: #"{"m1":true,"m2":true,"m3":true,"m4":true,"m5":true,"m6":true,"m7":true,"m8":true}"#)])
    let full = try? await client.claimSlot(profile: profile, k: "q7x2kd5atm4ne3wb", joinedAt: 1, app: nil)
    check(full == .some(nil) && StubProtocol.requests.count == 1, "claim: 8 taken → full, no PUT")
    reset(["GET \(base)/members.json": .init(status: 200, body: "null"),
           "PUT \(base)/members/m1.json": .init(status: 500, body: "{}")])
    do { _ = try await client.claimSlot(profile: profile, k: "q7x2kd5atm4ne3wb", joinedAt: 1, app: nil); check(false, "claim: 500 throws") }
    catch { check((error as? FirebaseError) == .http(500), "claim: other statuses are errors") }

    // MARK: Problems people see
    check(GroupClient.problem(FirebaseError.http(404), server: .hosted) == "中转还不支持群（中转版本太旧）", "problem: relay 404 → 中转还不支持群")
    check(GroupClient.problem(FirebaseError.http(401), server: .firebase)?.contains("规则") == true, "problem: Firebase without the groups rules")
    check(GroupClient.problem(URLError(.timedOut), server: .hosted) == nil && GroupClient.problem(FirebaseError.http(503), server: .hosted) == nil,
          "problem: network trouble is retried quietly")
    reset(["GET \(base)/meta/closed.json": .init(status: 404, body: "null")])
    do {
        _ = try await GroupSetup.join(code: code, server: .hosted, databaseURL: nil, profile: profile, app: nil, defaults: nil, session: session)
        check(false, "join: old relay must fail")
    } catch let e as GroupSetup.Failure {
        check(e == .bad("中转还不支持群（中转版本太旧）"), "join: old relay (404 on /groups/) → 中转还不支持群")
    } catch { check(false, "join: unexpected \(error)") }

    // MARK: Join on a closed group / full group
    reset(["GET \(base)/meta/closed.json": .init(status: 200, body: #"{"at":5}"#)])
    do { _ = try await GroupSetup.join(code: code, server: .hosted, databaseURL: nil, profile: profile, app: nil, defaults: nil, session: session) }
    catch { check((error as? GroupSetup.Failure) == .closed, "join: closed group → re-code message") }

    // MARK: Join writes member, (name), join message
    reset([
        "GET \(base)/meta/closed.json": .init(status: 200, body: "null"),
        "GET \(base)/members.json": .init(status: 200, body: "null"),
        "PUT \(base)/members/m1.json": .init(status: 200, body: "{}"),
        "PUT \(base)/meta/name.json": .init(status: 200, body: "{}"),
        "PUT \(base)/messages/*": .init(status: 200, body: "{}"),
    ])
    let created = try? await GroupSetup.join(code: code, server: .hosted, databaseURL: nil, profile: profile, app: "0.24.0", defaults: nil,
                                             session: session, now: 1_765_000_000_000, name: "周五开黑")
    check(created?.slot == "m1" && created?.name == "周五开黑" && created?.isComplete == true, "create: slot m1 + name")
    let order = StubProtocol.requests.map { "\($0.method) \($0.url.path.replacingOccurrences(of: base, with: ""))" }
    check(order.count == 5 && order[2] == "PUT /members/m1.json" && order[3] == "PUT /meta/name.json" && order[4].hasPrefix("PUT /messages/"),
          "create: claim, name, join message (\(order))")
    if let env = stubBody(4), let key = StubProtocol.requests[4].url.deletingPathExtension().lastPathComponent as String? {
        let m = GroupMessage.open(key: key, value: env, sealer: sealer)
        check(m?.kind == .join && m?.from == "m1" && env["p"] as? String == "0" && Set(env.keys) == ["from", "ts", "kind", "v", "p", "n", "c"],
              "create: join message sealed, p = 0")
    }
    if let env = stubBody(3) { check(GroupMeta.open(value: env, sealer: sealer)?.name == "周五开黑" && !jsonText(env).contains("周五"), "create: name sealed") }

    // MARK: Heartbeat = PATCH {lastSeen, device, n, c}; room = PUT presence/<slot>/room {n, c}
    reset(["PATCH \(base)/presence/m2.json": .init(status: 200, body: "{}"), "PUT \(base)/presence/m2/room.json": .init(status: 200, body: "{}")])
    let inner = GroupPresence.inner(character: .lumei, outfit: "lace", pose: .idle, dnd: nil, focus: nil, app: "0.24.0", roomOpen: true, activeAt: 9, memberAt: 11)
    try? await client.heartbeat(slot: "m2", lastSeen: 1_765_000_000_000, device: "1E2D3C4B-5A69-4788-9900-AABBCCDDEEFF", inner: inner)
    try? await client.putRoom(slot: "m2", RoomPos(x: 0.4, facing: "l", action: "walk", at: 7, dur: 3000))
    check(StubProtocol.requests.map(\.method) == ["PATCH", "PUT"], "presence: heartbeat is a PATCH (room child stays), room a PUT")
    if let hb = stubBody(0), let room = stubBody(1) {
        check(Set(hb.keys) == ["lastSeen", "device", "n", "c"] && !jsonText(hb).contains("lace") && !jsonText(hb).contains("roomOpen"), "heartbeat: outer lastSeen + device only")
        check(Set(room.keys) == ["n", "c"] && RoomPos.open(slot: "m2", value: room, sealer: sealer)?.x == 0.4, "room: {n, c}, opens at presence/m2/room")
        var node = hb; node["room"] = room
        let p = GroupPresence.open(slot: "m2", value: node, sealer: sealer)
        check(p?.roomOpen == true && p?.activeAt == 9 && p?.memberAt == 11 && p?.info.outfit == "lace" && p?.room?.action == "walk", "presence: heartbeat + room read back (activeAt, memberAt sealed)")
    }

    // MARK: Message events
    let me = GroupMember(slot: "m1", k: "q7x2kd5atm4ne3wb", at: 1, profile: profile, joinedAt: 1)
    let t1 = GroupMessage.make(.text, from: me, ts: 10, extra: ["text": .string("在吗")])
    let t2 = GroupMessage.make(.sticker, from: me, ts: 11, to: "m2", extra: ["stickerId": .string("wave")])
    let backlog = SSEEvent(event: "put", data: jsonText(["path": "/", "data": [t1.id: try! t1.seal(sealer), "-junk": ["kind": "sealed", "from": "m1", "ts": 1, "n": "x", "c": "y"]]]))
    let live = SSEEvent(event: "put", data: jsonText(["path": "/\(t2.id)", "data": try! t2.seal(sealer)]))
    let before = client.dropped.count("group message")
    let b = client.messages(from: backlog), l = client.messages(from: live)
    check(b?.backlog == true && b?.messages == [t1] && client.dropped.count("group message") == before + 1, "messages: backlog opened, junk dropped and counted")
    check(l?.backlog == false && l?.messages == [t2] && l?.messages.first?.to == "m2", "messages: a live child")
    check(client.messages(from: SSEEvent(event: "put", data: jsonText(["path": "/\(t2.id)/ts", "data": 5]))) == nil
          && client.messages(from: SSEEvent(event: "keep-alive", data: "null")) == nil, "messages: nested writes / keep-alives carry nothing")

    // MARK: GroupChannel presence tree (put at /, patch at /<slot>, put at /<slot>/room, put null)
    let hist = GroupHistoryStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("lulu-gsync-\(UUID().uuidString)"))
    let ch = GroupChannel(config: GroupConfig(code: code, server: .hosted, slot: "m1", k: me.k, joinedAt: 1, profile: profile), client: client, history: hist, device: "MAC-A")
    var rooms: [(String, RoomPos)] = []
    ch.onRoom = { rooms.append(($0, $1)) }
    let now = ch.nowMs()
    let hbM2 = try! GroupPresence.sealHeartbeat(slot: "m2", lastSeen: now, device: "MAC-X", inner: inner, sealer)
    let roomA = try! RoomPos(x: 0.3, facing: "r", action: "idle", at: 100).seal(slot: "m2", sealer)
    let roomOld = try! RoomPos(x: 0.9, facing: "r", action: "idle", at: 50).seal(slot: "m2", sealer)
    let roomB = try! RoomPos(x: 0.6, facing: "r", action: "walk", at: 200, dur: 1000).seal(slot: "m2", sealer)
    var withRoom = hbM2; withRoom["room"] = roomA
    ch.handlePresence(SSEEvent(event: "put", data: jsonText(["path": "/", "data": ["m2": withRoom]])))
    check(ch.presence["m2"]?.isOnline(now: now) == true && rooms.last?.1.x == 0.3, "channel: initial presence tree with a room")
    let hb2 = try! GroupPresence.sealHeartbeat(slot: "m2", lastSeen: now + 1000, device: "MAC-X", inner: inner, sealer)
    ch.handlePresence(SSEEvent(event: "patch", data: jsonText(["path": "/m2", "data": hb2])))
    check(ch.presence["m2"]?.lastSeen == now + 1000 && ch.presence["m2"]?.room?.x == 0.3, "channel: heartbeat patch keeps the room child")
    ch.handlePresence(SSEEvent(event: "put", data: jsonText(["path": "/m2/room", "data": roomOld])))
    check(rooms.count == 1 && ch.book.latest["m2"]?.x == 0.3, "channel: an older room sample is dropped")
    ch.handlePresence(SSEEvent(event: "put", data: jsonText(["path": "/m2/room", "data": roomB])))
    check(rooms.count == 2 && rooms.last?.1.x == 0.6 && rooms.last?.1.dur == 1000, "channel: a newer room sample is delivered")
    ch.handlePresence(SSEEvent(event: "put", data: jsonText(["path": "/m2", "data": NSNull()])))
    check(ch.presence["m2"] == nil && ch.book.latest["m2"] == nil, "channel: a leave (put null) removes the pet")
    hist.deleteAll()

    // MARK: 「删除我们的群数据」 on another device (Windows VM run 2: the Macs stayed "connected" and their heartbeats
    // wrote presence back into the deleted group). A presence that goes away makes the channel read members again;
    // none left → removed (deleted), not mine any more → removed; halted, and leaving then writes nothing.
    func removalCase(_ membersAfter: String, _ want: String, _ what: String) async {
        let mine = try! me.seal(sealer), friend = try! GroupMember(slot: "m2", k: "a2b3c4d5e6f7g2h3", at: 20, profile: profile, joinedAt: 1).seal(sealer)   // newer than the heartbeat's memberAt
        reset(["GET \(base)/members.json": .init(status: 200, body: jsonText(["m1": mine, "m2": friend])),
               "GET \(base)/meta.json": .init(status: 200, body: "null"),
               "GET \(base)/meta/closed.json": .init(status: 200, body: "null")])
        let h = GroupHistoryStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("lulu-gsync-\(UUID().uuidString)"))
        let c = GroupChannel(config: GroupConfig(code: code, server: .firebase, slot: "m1", k: me.k, joinedAt: 1, profile: profile), client: client, history: h, device: "MAC-A")
        c.start()
        for _ in 0..<40 where c.members["m1"] == nil { try? await Task.sleep(nanoseconds: 50_000_000) }
        check(c.members["m1"] != nil && c.members["m2"] != nil && !c.isHalted, "removal (\(what)): starts as a member")
        c.handlePresence(SSEEvent(event: "put", data: jsonText(["path": "/", "data": ["m2": hbM2]])))
        StubProtocol.replies["GET \(base)/members.json"] = .init(status: 200, body: membersAfter)
        c.handlePresence(SSEEvent(event: "put", data: jsonText(["path": "/", "data": NSNull()])))
        for _ in 0..<40 where !c.isHalted { try? await Task.sleep(nanoseconds: 50_000_000) }
        check(c.state == .removed(want) && c.isHalted, "removal (\(what)): presence gone → members read → \(c.state)")
        let n = StubProtocol.requests.count
        let left: Bool = await { do { try await c.leave(); return true } catch { return false } }()
        check(left && !c.isRunning && !StubProtocol.requests.dropFirst(n).contains { $0.method != "GET" }, "removal (\(what)): leaving writes nothing")
        c.stop()
        h.deleteAll()
    }
    await removalCase("null", GroupChannel.deletedReason, "whole group deleted")
    let other = GroupMember(slot: "m1", k: "zzzzzzzzzzzzzzzz", at: 2, profile: profile, joinedAt: 2)
    await removalCase(jsonText(["m1": try! other.seal(sealer)]), GroupChannel.removedReason, "my slot is someone else's")

    // MARK: A message that does not go out stays visible (unsent, across a restart); 重发 = a fresh copy; an echo clears
    do {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lulu-gsync-\(UUID().uuidString)")
        let h = GroupHistoryStore(directory: dir)
        reset(["PUT \(base)/messages/*": .init(status: 503, body: "{}")])
        let c = GroupChannel(config: GroupConfig(code: code, server: .hosted, slot: "m1", k: me.k, joinedAt: 1, profile: profile), client: client, history: h, device: "MAC-A")
        c.sendRetryBase = 0.01
        var failed: [String] = []
        var troubles: [LinkTrouble?] = []
        c.onSendFailed = { m, t in failed.append(m.id); troubles.append(t) }
        let m = c.send(.text, to: "m2", extra: ["text": .string("没网的时候")])
        check(h.unsent == [m.id] && c.sending == [m.id], "unsent: in flight → unsent + sending (shown normally)")
        for _ in 0..<200 where failed.isEmpty { try? await Task.sleep(nanoseconds: 10_000_000) }
        let puts = StubProtocol.requests.filter { $0.method == "PUT" }.count
        check(failed == [m.id] && h.unsent == [m.id] && c.sending.isEmpty && puts == 4, "unsent: 4 tries, then failed and still unsent (\(puts) PUTs)")
        check(troubles == [.busy] && c.trouble == .busy && c.state == .offline, "v0.26 group: hosted 503 = 中转太挤了 (\(troubles), \(String(describing: c.trouble)))")
        check(GroupHistoryStore(directory: dir).unsent == [m.id], "unsent: survives a restart (unsent.json next to the record)")
        _ = c.send(.emote, extra: ["emote": .string("wave")])
        for _ in 0..<200 where failed.count < 2 { try? await Task.sleep(nanoseconds: 10_000_000) }
        check(h.unsent == [m.id], "unsent: an emote is never kept (no line to show)")

        reset(["PUT \(base)/messages/*": .init(status: 200, body: "{}")])
        let fresh = c.resend(m.id)
        check(fresh != nil && fresh?.id != m.id && fresh?.text == "没网的时候" && fresh?.to == "m2" && (fresh?.ts ?? 0) > m.ts
              && !h.all().contains { $0.id == m.id } && h.all().contains { $0.id == fresh?.id }, "resend: a fresh copy (new key / ts); the old line leaves the record")
        for _ in 0..<200 where !h.unsent.isEmpty { try? await Task.sleep(nanoseconds: 10_000_000) }
        check(h.unsent.isEmpty && StubProtocol.requests.last?.url.lastPathComponent == "\(fresh?.id ?? "-").json", "resend: sent, nothing unsent")
        check(c.resend(m.id) == nil, "resend: only an unsent message")
        check(GroupHistoryStore(directory: dir).all().map(\.id).contains(fresh?.id ?? "-") && !GroupHistoryStore(directory: dir).all().contains { $0.id == m.id },
              "resend: the record file is rewritten")

        // v0.26: the relay says 429 + Retry-After → no more tries, 「没发出去」 at once (busy); the next send sends nothing
        reset(["PUT \(base)/messages/*": .init(status: 429, body: "{}", headers: ["Retry-After": "600"])])
        failed = []; troubles = []
        let held = c.send(.text, extra: ["text": .string("挤")])
        for _ in 0..<200 where failed.isEmpty { try? await Task.sleep(nanoseconds: 10_000_000) }
        check(failed == [held.id] && troubles == [.busy] && StubProtocol.requests.filter { $0.method == "PUT" }.count == 1,
              "v0.26 group: a 429 hold fails the line at once after one PUT (\(StubProtocol.requests.count) requests)")
        let held2 = c.send(.text, extra: ["text": .string("还挤")])
        for _ in 0..<200 where failed.count < 2 { try? await Task.sleep(nanoseconds: 10_000_000) }
        check(failed.last == held2.id && StubProtocol.requests.filter { $0.method == "PUT" }.count == 1, "v0.26 group: during the hold nothing reaches the relay")
        RelayGate.shared.reset()
        h.clearUnsent([held.id, held2.id])
        reset(["PUT \(base)/messages/*": .init(status: 200, body: "{}")])

        // a send that looked failed (timeout) but reached the server: its echo from the stream clears it
        let late = GroupMessage.make(.text, from: me, ts: (h.newestTs ?? 0) + 5, extra: ["text": .string("晚到的")])
        h.merge([late]); h.markUnsent(late.id)
        var changed = 0
        c.onUnsentChanged = { changed += 1 }
        c.handleMessages(SSEEvent(event: "put", data: jsonText(["path": "/\(late.id)", "data": try! late.seal(sealer)])))
        check(h.unsent.isEmpty && changed == 1, "unsent: the server's echo clears it")
        c.stop()
        h.deleteAll()
    }

    // MARK: Own-Firebase housekeeping: messages older than a year, by the outer ts only; deletions in a stream are no "junk"
    reset(["GET \(base)/messages.json": .init(status: 200, body: #"{"a":{"ts":5,"from":"m1","n":"x","c":"y"},"b":{"ts":7},"c":{"ts":999}}"#),
           "PATCH \(base)/messages.json": .init(status: 200, body: "{}")])
    let cleaned = try? await client.deleteMessages(before: 10)
    let q = StubProtocol.requests.first?.url.query ?? ""
    let patch = StubProtocol.requests.last.flatMap { $0.method == "PATCH" ? $0.body : nil }.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    check(cleaned == 2 && q.contains("orderBy=%22ts%22") && q.contains("endAt=10") && q.contains("limitToFirst=200"), "housekeeping: one endAt query (\(q)), 2 cleaned")
    check(patch.map { Set($0.keys) == ["a", "b"] && $0.values.allSatisfy { $0 is NSNull } } == true, "housekeeping: one PATCH of nulls for the old keys only")
    let droppedBefore = client.dropped.count("group message")
    let gone = client.messages(from: SSEEvent(event: "patch", data: jsonText(["path": "/", "data": ["a": NSNull(), "b": NSNull()]])))
    check(gone?.messages.isEmpty == true && client.dropped.count("group message") == droppedBefore, "messages: deletions (null children) are not counted as broken envelopes")

    // MARK: v0.25.1 relay load: in use → every heartbeatInterval; idle (no input since the last write) → twice as long
    func beats(idle: TimeInterval) async -> Int {
        reset(["PATCH \(base)/presence/m1.json": .init(status: 200, body: "{}"),
               "GET \(base)/members.json": .init(status: 200, body: jsonText(["m1": try! me.seal(sealer)])),
               "GET \(base)/meta.json": .init(status: 200, body: "null"),
               "GET \(base)/meta/closed.json": .init(status: 200, body: "null")])
        let h = GroupHistoryStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("lulu-gsync-\(UUID().uuidString)"))
        let c = GroupChannel(config: GroupConfig(code: code, server: .hosted, slot: "m1", k: me.k, joinedAt: 1, profile: profile), client: client, history: h, device: "MAC-A")
        c.heartbeatInterval = 1
        let lastInput = Date().addingTimeInterval(-idle)
        c.idleSeconds = { idle == 0 ? 0 : Date().timeIntervalSince(lastInput) }   // HID idle grows while nobody types
        c.start()
        c.handlePresence(SSEEvent(event: "put", data: jsonText(["path": "/", "data": NSNull()])))   // snapshot: the first write
        try? await Task.sleep(nanoseconds: 3_400_000_000)
        let n = c.presenceWrites
        c.stop()
        h.deleteAll()
        return n
    }
    let active = await beats(idle: 0), idle = await beats(idle: 600)
    check(active >= 3 && idle == 2, "group: in use every interval (\(active) writes in 3.4 s), idle every 2 × interval (\(idle))")
}
