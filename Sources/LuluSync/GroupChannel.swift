import Foundation
import LuluCore

/// Creating and joining a group (before a `GroupChannel` exists), docs/group-protocol.md §2 and §5.
public enum GroupSetup {
    public enum Failure: Error, Equatable {
        /// All 8 slots are taken.
        case full
        /// The group moved to a new code (`meta/closed`).
        case closed
        case bad(String)
    }

    /// A new group: a fresh code, slot m1 (conditional claim), the name (optional) and a `join` message.
    public static func create(server: ServerKind, databaseURL: String?, profile: GroupProfile, name: String?, app: String?,
                              defaults: UserDefaults?, session: URLSession = .shared, now: Int64 = nowMs()) async throws -> GroupConfig {
        let code = GroupCode.generate()
        return try await join(code: code, server: server, databaseURL: databaseURL, profile: profile, app: app, defaults: defaults,
                              session: session, now: now, name: name)
    }

    /// Joins as a new member: claims the first free slot, then writes a `join` message (and the name for a new group).
    public static func join(code: String, server: ServerKind, databaseURL: String?, profile: GroupProfile, app: String?, defaults: UserDefaults?,
                            session: URLSession = .shared, now: Int64 = nowMs(), name: String? = nil) async throws -> GroupConfig {
        guard let normalized = GroupCode.normalize(code) else { throw Failure.bad("群码格式不对（应该是 G1- 开头的 30 个字符）") }
        var cfg = GroupConfig(code: normalized, server: server, databaseURL: server == .firebase ? databaseURL : nil, slot: "m1",
                              k: GroupSlot.newClaimKey(), joinedAt: now, profile: profile, name: name)
        guard let client = GroupClient.forConfig(cfg, defaults: defaults, session: session) else { throw Failure.bad("群码格式不对") }
        do {
            if try await client.closedAt() != nil { throw Failure.closed }
            guard let m = try await client.claimSlot(profile: profile, k: cfg.k, joinedAt: now, app: app) else { throw Failure.full }
            cfg.slot = m.slot
            if let name, !name.isEmpty {
                try await client.putMeta(GroupMeta(name: name, by: m.slot, nick: profile.nick, at: now))
            } else if let meta = try? await client.meta() {
                cfg.name = meta.name
            }
            try? await client.putMessage(GroupMessage.make(.join, from: m, ts: now))
            return cfg
        } catch let e as Failure {
            throw e
        } catch {
            throw Failure.bad(GroupClient.problem(error, server: server) ?? "连不上服务器，等会儿再试")
        }
    }

    /// What a code shows before joining: the name and the members (for 「我已经在群里，是 X」).
    public static func peek(code: String, server: ServerKind, databaseURL: String?, defaults: UserDefaults?,
                            session: URLSession = .shared) async throws -> (name: String?, members: [GroupMember]) {
        guard let keys = GroupKeys(code: code) else { throw Failure.bad("群码格式不对（应该是 G1- 开头的 30 个字符）") }
        let client = GroupClient(databaseURL: GroupClient.url(server: server, databaseURL: databaseURL, defaults: defaults), keys: keys, server: server, session: session)
        do {
            if try await client.closedAt() != nil { throw Failure.closed }
            let members = try await client.members()
            return ((try? await client.meta())?.name, members.values.sorted { $0.slot < $1.slot })
        } catch let e as Failure {
            throw e
        } catch {
            throw Failure.bad(GroupClient.problem(error, server: server) ?? "连不上服务器，等会儿再试")
        }
    }

    /// A second device of a member who is already in the group: reuses that slot and its claim key.
    public static func rejoin(code: String, server: ServerKind, databaseURL: String?, as member: GroupMember, name: String?) -> GroupConfig? {
        guard let normalized = GroupCode.normalize(code) else { return nil }
        return GroupConfig(code: normalized, server: server, databaseURL: server == .firebase ? databaseURL : nil, slot: member.slot, k: member.k,
                           joinedAt: member.joinedAt, profile: member.profile, name: name)
    }

    public static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
}

/// The app's live connection to its group: two streams (messages, presence), the heartbeat (PATCH every 45 s, only
/// from the member's active device), room positions, sending, the read cursor, leaving. Callbacks on the main actor.
@MainActor
public final class GroupChannel {
    public enum State: Equatable, Sendable {
        case connecting
        case connected
        case offline
        /// A configuration problem people must fix (old relay, missing Firebase rules, …).
        case problem(String)
        /// `meta/closed`: the group moved to a new code.
        case closed
        /// My member record is gone or belongs to someone else now (left on another device, slot reused), or the whole
        /// group was deleted (「删除我们的群数据」, no members at all). The reason is what people read.
        case removed(String)
    }

    public static let removedReason = "你已经不在这个群里了（在别的设备上退出了，或者这个位置换了人）"
    public static let deletedReason = "这个群已经被删掉了（有人点了「删除我们的群数据」）"

    /// Closed or removed: nothing runs any more, nothing is written; the UI shows why.
    public var isHalted: Bool {
        if case .removed = state { return true }
        return state == .closed
    }

    public private(set) var config: GroupConfig
    public let client: GroupClient
    public let history: GroupHistoryStore
    public let device: String
    public var appVersion: String?
    /// Seconds since the last user input on this Mac (HID idle). Decides which of a member's devices writes.
    public var idleSeconds: () -> TimeInterval = { 0 }
    /// While this Mac is in use (input since the last write) the slot's presence is written every `heartbeatInterval`
    /// (45 s, as before: `activeAt` must stay fresh for the device-yield rule). v0.25.1: with no input since the last
    /// write it is a keep-alive every `heartbeatInterval × GroupPresence.idleKeepAliveFactor` (90 s, inside every
    /// receiver's 120 s online window).
    public var heartbeatInterval: TimeInterval = GroupPresence.heartbeatInterval

    public private(set) var state: State = .offline
    public private(set) var members: [String: GroupMember] = [:]
    public private(set) var presence: [String: GroupPresence] = [:]
    public private(set) var book = RoomBook()
    public private(set) var meta: GroupMeta?

    /// Members / presence / meta / state changed.
    public var onChange: (() -> Void)?
    /// A newer room sample for a slot (also my own, when another of my devices wrote it).
    public var onRoom: ((_ slot: String, _ pos: RoomPos) -> Void)?
    /// New messages (deduplicated, timestamp order); `live` false for the backlog of a stream connection and for my own
    /// sends (`mine`).
    public var onMessages: ((_ messages: [GroupMessage], _ live: Bool) -> Void)?
    /// A message of mine did not go out; trouble nil = the server refused it (4xx).
    public var onSendFailed: ((GroupMessage, LinkTrouble?) -> Void)?
    /// v0.26: while `state` is `.offline`: why (no network here / 噜噜中转 too full / other); nil when connected.
    public private(set) var trouble: LinkTrouble?
    private var netFailures = 0

    /// What I publish in presence (character / outfit / pose / 勿扰 / 专注) and whether my 客厅 is open.
    public private(set) var status = Status()
    public struct Status: Equatable {
        public var outfit: String?
        public var pose: PetPose?
        public var dnd: DNDStatus?
        public var focus: FocusStatus?
        public var roomOpen = false
        public init() {}
    }

    private var tasks: [Task<Void, Never>] = []
    private var stopped = true
    private var beatThisSession = false
    private var lastStream = Date()
    private var lastPresenceEvent = Date()
    private var presenceTree: [String: Any] = [:]
    /// The presence stream delivered its first snapshot (who holds my slot is known).
    private var presenceLoaded = false
    private var writeChain: Task<Void, Never>?
    private var lastBeatAt: Date?
    /// v0.27.1: a heartbeat is on its way / when the last one that went through was started (reconnect announce).
    private var beatInFlight = false
    private var lastBeatOK: Date?
    private var reconnectWatch: UUID?
    /// Heartbeats made because the room's socket came back (tests, logs).
    public private(set) var reconnectAnnounces = 0
    private var beatPending = false
    /// v0.25.1: `activeAt` carried by the last successful write; a failed write's retry time (backoff + relay hold).
    private var publishedActiveAt: Int64 = .min
    private var retryAt: Date?
    private var beatBackoff = RetryBackoff(base: Presence.retryAfterFailure, cap: RelayThrottle.serverCap)
    /// Presence writes that went out (tests).
    public private(set) var presenceWrites = 0
    private var membersRefresh: Task<Void, Never>?
    private var readTask: Task<Void, Never>?
    private var readHigh: Int64 = 0

    public init(config: GroupConfig, client: GroupClient, history: GroupHistoryStore, device: String) {
        self.config = config
        self.client = client
        self.history = history
        self.device = device
    }

    public var mySlot: String { config.slot }
    public var me: GroupMember { members[mySlot] ?? config.member(at: config.joinedAt, app: appVersion) }
    public func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
    public var isRunning: Bool { !stopped }

    /// Members whose presence is online now (receiver clock), my own slot included when one of my devices is.
    public func onlineSlots(now: Int64? = nil) -> [String] {
        let t = now ?? nowMs()
        return members.keys.filter { presence[$0]?.isOnline(now: t) == true }.sorted()
    }

    /// Whether this device writes my slot's presence and positions now (the one with the most recent input).
    public var isActiveDevice: Bool {
        GroupSeat.shouldWrite(slotPresence: presence[mySlot], myDevice: device, myActiveAt: myActiveAt(), now: nowMs())
    }

    private func myActiveAt() -> Int64 { DeviceActivity.activeAt(nowMs: nowMs(), idleSeconds: idleSeconds()) }

    // MARK: Lifecycle

    public func start() {
        guard stopped else { return }
        stopped = false
        beatThisSession = false
        setState(.connecting)
        tasks = [
            Task { [weak self] in await self?.bootstrap() },
            Task { [weak self] in await self?.messageLoop() },
            Task { [weak self] in await self?.presenceLoop() },
            Task { [weak self] in await self?.heartbeatLoop() },
        ]
        reconnectWatch = client.room.sockets?.watchReconnects(of: client.room) { [weak self] since in
            Task { @MainActor in self?.socketCameBack(downSince: since) }
        }
    }

    public func stop() {
        stopped = true
        client.room.sockets?.stopWatching(reconnectWatch)
        reconnectWatch = nil
        tasks.forEach { $0.cancel() }
        tasks = []
        membersRefresh?.cancel()
        readTask?.cancel()
    }

    /// Quit / sleep: `lastSeen: 0` (reads as offline at once) when this device holds the slot; waits ≤ `timeout`.
    public func signOffBlocking(timeout: TimeInterval = 1.5) {
        guard !stopped, beatThisSession, isActiveDevice, !isHalted else { stop(); return }
        let client = client, slot = mySlot, device = device, inner = innerPresence(roomOpen: false)
        stop()
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            try? await client.heartbeat(slot: slot, lastSeen: 0, device: device, inner: inner, timeout: timeout)
            done.signal()
        }
        _ = done.wait(timeout: .now() + timeout + 0.2)
    }

    private func setState(_ s: State) {
        guard s != state else { return }
        if isHalted { return }
        state = s
        onChange?()
    }

    private func bootstrap() async {
        await refreshMembers()
        await checkClosed()
        if let m = try? await client.meta() { meta = m; config.name = m.name; onChange?() }
    }

    public func refreshMembers() async {
        do {
            let m = try await client.members()
            members = m
            // Not (or no longer) in the group: my record went, or the whole group was deleted.
            if !stopped, !isHalted, m[mySlot]?.k != config.k {
                markRemoved(m.isEmpty ? Self.deletedReason : Self.removedReason)
            }
            onChange?()
        } catch {
            noteError(error)
        }
    }

    private func scheduleMembersRefresh() {
        guard membersRefresh == nil else { return }
        membersRefresh = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 300_000_000)
            await self?.refreshMembers()
            self?.membersRefresh = nil
        }
    }

    private func checkClosed() async {
        if let at = try? await client.closedAt(), at > 0 { markClosed() }
    }

    private func markClosed() {
        guard !isHalted else { return }
        NSLog("[lulu] group: closed (moved to a new code)")
        state = .closed
        stopped = true
        tasks.forEach { $0.cancel() }
        onChange?()
    }

    private func markRemoved(_ reason: String) {
        NSLog("[lulu] group: removed (%@)", reason)
        state = .removed(reason)
        stopped = true
        tasks.forEach { $0.cancel() }
        onChange?()
    }

    private func noteError(_ error: Error) {
        if let p = GroupClient.problem(error, server: client.server) {
            if case FirebaseError.http(403) = error { Task { [weak self] in await self?.checkClosed() } }
            setState(.problem(p))
        } else if !(error is CancellationError) {
            netFailures += 1
            let t = linkTrouble(error, failures: netFailures)
            let changed = t != trouble
            trouble = t
            setState(.offline)
            if changed, state == .offline { onChange?() }
        }
    }

    /// v0.26: why the group's server can't be reached (`LinkTrouble`).
    private func linkTrouble(_ error: Error?, failures: Int) -> LinkTrouble {
        let held = (try? client.room.url("presence")).map { client.room.gate.remaining($0) > 0 } ?? false
        return LinkTrouble.from(error, failures: failures, hosted: client.server == .hosted, held: held)
    }

    // MARK: Messages stream

    private func messageLoop() async {
        var backoff = RetryBackoff(base: 2, cap: RelayThrottle.serverCap)   // first retry after 1–2 s
        while !stopped, !Task.isCancelled {
            var lastError: Error?
            let since = history.newestTs ?? (config.joinedAt - 24 * 3600 * 1000)
            let began = Date()
            do {
                let stream = client.messageStream(since: since)
                lastStream = Date()
                try await withThrowingTaskGroup(of: Void.self) { group in
                    group.addTask { [weak self] in
                        for try await ev in stream { await self?.handleMessages(ev) }
                    }
                    group.addTask { [weak self] in
                        while true {
                            guard let idle = await self?.streamIdle(),
                                  let wait = StreamWatchdog.sleep(idle: idle, timeout: 90) else { throw FirebaseError.cancelled }
                            try await Task.sleep(nanoseconds: UInt64(wait * 1e9))
                        }
                    }
                    try await group.next()
                    group.cancelAll()
                }
            } catch {
                if stopped || Task.isCancelled { return }
                noteError(error)
                lastError = error
            }
            if Date().timeIntervalSince(began) > 30 { backoff.reset() }
            // v0.25.1: jittered exponential backoff (1 min network / 5 min server cap), never inside the relay's hold.
            let wait = client.room.gate.retryDelay(after: lastError, url: try? client.room.url("presence"), backoff: &backoff)
            try? await Task.sleep(nanoseconds: UInt64((stateIsProblem ? max(60, wait) : wait) * 1e9))
        }
    }

    private var stateIsProblem: Bool { if case .problem = state { return true }; return false }

    private func streamIdle() -> TimeInterval { Date().timeIntervalSince(lastStream) }

    /// One event of the messages stream (public for tests, as `handlePresence`).
    public func handleMessages(_ ev: SSEEvent) {
        lastStream = Date()
        netFailures = 0
        trouble = nil
        if state != .connected, !isHalted { setState(.connected) }
        guard let (msgs, backlog) = client.messages(from: ev), !msgs.isEmpty else { return }
        // My own message coming back from the server: it went out (also one that looked failed after a timeout).
        if !history.clearUnsent(Set(msgs.map(\.id))).isEmpty { onUnsentChanged?() }
        let fresh = history.merge(msgs)
        guard !fresh.isEmpty else { return }
        if fresh.contains(where: { [.join, .leave, .rename].contains($0.kind) || !members.keys.contains($0.from) }) { scheduleMembersRefresh() }
        if fresh.contains(where: { $0.kind == .rename }) {
            Task { [weak self] in
                guard let self, let m = try? await self.client.meta() else { return }
                self.meta = m
                self.config.name = m.name
                self.onChange?()
            }
        }
        if fresh.contains(where: { $0.kind == .recode }) {
            // `meta/closed` is written right after the recode message: look now and once more a moment later.
            Task { [weak self] in
                await self?.checkClosed()
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if self?.isHalted == false { await self?.checkClosed() }
            }
        }
        onMessages?(fresh, !backlog)
    }

    // MARK: Presence stream

    private func presenceLoop() async {
        var backoff = RetryBackoff(base: 2, cap: RelayThrottle.serverCap)   // first retry after 1–2 s
        while !stopped, !Task.isCancelled {
            var lastError: Error?
            let began = Date()
            do {
                let stream = client.presenceStream()
                lastPresenceEvent = Date()
                try await withThrowingTaskGroup(of: Void.self) { group in
                    group.addTask { [weak self] in
                        for try await ev in stream { await self?.handlePresence(ev) }
                    }
                    group.addTask { [weak self] in
                        while true {
                            guard let idle = await self?.presenceIdle(),
                                  let wait = StreamWatchdog.sleep(idle: idle, timeout: 90) else { throw FirebaseError.cancelled }
                            try await Task.sleep(nanoseconds: UInt64(wait * 1e9))
                        }
                    }
                    try await group.next()
                    group.cancelAll()
                }
            } catch {
                if stopped || Task.isCancelled { return }
                noteError(error)
                lastError = error
            }
            if Date().timeIntervalSince(began) > 30 { backoff.reset() }
            // v0.25.1: jittered exponential backoff (1 min network / 5 min server cap), never inside the relay's hold.
            let wait = client.room.gate.retryDelay(after: lastError, url: try? client.room.url("presence"), backoff: &backoff)
            try? await Task.sleep(nanoseconds: UInt64((stateIsProblem ? max(60, wait) : wait) * 1e9))
        }
    }

    private func presenceIdle() -> TimeInterval { Date().timeIntervalSince(lastPresenceEvent) }

    /// Applies a `put` / `patch` at any depth to the presence tree, then re-reads the slots it touched.
    public func handlePresence(_ ev: SSEEvent) {
        lastPresenceEvent = Date()
        guard ev.event == "put" || ev.event == "patch",
              let obj = (try? JSONSerialization.jsonObject(with: Data(ev.data.utf8))) as? [String: Any],
              let path = obj["path"] as? String else { return }
        let parts = path.split(separator: "/").map(String.init)
        let data = obj["data"] ?? NSNull()
        var touched: Set<String> = []
        if parts.isEmpty {
            if ev.event == "put" {
                if !presenceLoaded { presenceLoaded = true; heartbeatNow() }   // runs after this snapshot is applied
                touched = Set(presenceTree.keys).union(((data as? [String: Any]) ?? [:]).keys)
                presenceTree = (data as? [String: Any]) ?? [:]
            } else if let d = data as? [String: Any] {
                for (k, v) in d { presenceTree[k] = v is NSNull ? nil : v; touched.insert(k) }
            }
        } else {
            let slot = parts[0]
            touched.insert(slot)
            presenceTree[slot] = Self.apply(presenceTree[slot], at: Array(parts.dropFirst()), data, merge: ev.event == "patch")
        }
        var changed = false
        let now = nowMs()
        for slot in touched where GroupSlot.isValid(slot) {
            let before = presence[slot]
            let p = presenceTree[slot].flatMap { client.presence(slot: slot, value: $0) }
            presence[slot] = p
            if p != before { changed = true }
            if let room = p?.room, book.accept(slot: slot, room) { onRoom?(slot, room) }
            if p == nil { book.remove(slot: slot) }
            // A slot's presence went (a leave, or the whole group deleted): members tell whether I am still in.
            if p == nil, before != nil { scheduleMembersRefresh() }
            if let p, p.isOnline(now: now), members[slot] == nil { scheduleMembersRefresh() }
            // the heartbeat names a newer member record (nick / colour / look changed on that side): read members again
            if let p, let at = p.memberAt, let m = members[slot], at > m.at { scheduleMembersRefresh() }
        }
        if changed { onChange?() }
    }

    /// `value` with `data` written at `path` (nil / NSNull deletes; `merge` = PATCH semantics at that node).
    static func apply(_ value: Any?, at path: [String], _ data: Any, merge: Bool) -> Any? {
        guard let first = path.first else {
            if data is NSNull { return nil }
            if merge, let d = data as? [String: Any] {
                var base = (value as? [String: Any]) ?? [:]
                for (k, v) in d { base[k] = v is NSNull ? nil : v }
                return base.isEmpty ? nil : base
            }
            return data
        }
        var node = (value as? [String: Any]) ?? [:]
        node[first] = apply(node[first], at: Array(path.dropFirst()), data, merge: merge)
        return node.isEmpty ? nil : node
    }

    // MARK: Heartbeat

    private func heartbeatLoop() async {
        while !stopped, !Task.isCancelled {
            await beat(force: false)
            // Wake at the in-use pace (no request unless `beat` finds a write due: input since the last one, or the idle keep-alive).
            let wait = lastBeatAt.map { max(1, heartbeatInterval - Date().timeIntervalSince($0)) } ?? 5
            try? await Task.sleep(nanoseconds: UInt64(min(wait, 5) * 1e9))
        }
    }

    private func innerPresence(roomOpen: Bool? = nil) -> [String: Any] {
        GroupPresence.inner(character: config.profile.character, outfit: status.outfit ?? config.profile.outfit, pose: status.pose,
                            dnd: status.dnd, focus: status.focus.flatMap { $0.isActive(nowMs: nowMs()) ? $0 : nil }, app: appVersion,
                            roomOpen: roomOpen ?? status.roomOpen, activeAt: myActiveAt(), memberAt: members[mySlot]?.at)
    }

    /// One heartbeat when due (45 s since the last, or `force`), only from the active device.
    private func beat(force: Bool, takeOver: Bool = false) async {
        guard !stopped, !isHalted else { return }
        let due = force || beatPending || retryAt.map { Date() >= $0 }
            ?? lastBeatAt.map { Date().timeIntervalSince($0) >= currentInterval() } ?? true
        guard due else { return }
        // Not before the presence snapshot: another of my devices may hold the slot.
        guard takeOver || (presenceLoaded && isActiveDevice) else { beatPending = false; return }
        beatPending = false
        lastBeatAt = Date()
        let started = Date()
        beatInFlight = true
        defer { beatInFlight = false }
        let inner = innerPresence()
        do {
            try await client.heartbeat(slot: mySlot, lastSeen: nowMs(), device: device, inner: inner)
            lastBeatOK = started
            beatThisSession = true
            presenceWrites += 1
            publishedActiveAt = (inner["activeAt"] as? Int64) ?? publishedActiveAt
            retryAt = nil
            beatBackoff.reset()
            if case .problem = state { setState(.connected) }
        } catch {
            // v0.25.1: retry after 10 s, then backing off (jitter, ≤ 5 min), never inside the relay's hold (was: every 10 s).
            let wait = client.room.gate.retryDelay(after: error, url: try? client.room.url("presence"), backoff: &beatBackoff)
            retryAt = Date().addingTimeInterval(wait)
            // Refused: the relay and the Firebase rules refuse presence for a slot without a member — maybe my record
            // or the whole group is gone (「删除我们的群数据」): reading members tells, before it looks like a rules problem.
            if case FirebaseError.http(let c) = error, c == 401 || c == 403 { scheduleMembersRefresh() }
            noteError(error)
        }
    }

    /// v0.27.1: the room's socket is back after `downSince` (or the room switched to REST + SSE): heartbeat at once, as
    /// the holder of my slot, unless one is on its way or went through since the socket went down (= PairChannel).
    func socketCameBack(downSince: Date) {
        guard !stopped, !isHalted, presenceLoaded, isActiveDevice else { return }
        if beatInFlight || (lastBeatOK.map { $0 >= downSince } ?? false) { return }
        reconnectAnnounces += 1
        NSLog("[lulu] group relay socket back: heartbeat now")
        beatPending = true
        enqueue { [weak self] in await self?.beat(force: false) }
    }

    /// Publishes a presence change at once (outfit, 勿扰, 专注, roomOpen).
    public func setStatus(_ s: Status) {
        guard s != status else { return }
        status = s
        heartbeatNow()
    }

    public func heartbeatNow() {
        beatPending = true
        // v0.25.1: a burst of changes is one write — right after a write, the heartbeat loop (≤ 5 s) carries it.
        if let last = lastBeatAt, Date().timeIntervalSince(last) < 2 { return }
        // Not `force`: when the heartbeat loop got there first (it saw `beatPending`), this one has nothing left to write.
        enqueue { [weak self] in await self?.beat(force: false) }
    }

    /// The write interval now: `heartbeatInterval` while there was input since the last write, else the idle keep-alive.
    private func currentInterval() -> TimeInterval {
        myActiveAt() > publishedActiveAt + 500 ? heartbeatInterval : heartbeatInterval * GroupPresence.idleKeepAliveFactor
    }

    /// Writes run one after the other (a room sample never overtakes the heartbeat that must come first).
    private func enqueue(_ work: @escaping @MainActor () async -> Void) {
        let previous = writeChain
        writeChain = Task { @MainActor in
            await previous?.value
            await work()
        }
    }

    // MARK: Room

    /// My pet's new position. Only the device that holds my slot writes; `takeOver` (the person dragged their pet on
    /// this device) makes this one the holder. The first write of a session is the heartbeat PATCH.
    public func moveRoom(_ pos: RoomPos, takeOver: Bool = false) {
        guard !stopped, !isHalted else { return }
        book.accept(slot: mySlot, pos)
        enqueue { [weak self] in
            guard let self, !self.stopped else { return }
            if !self.beatThisSession || !self.isActiveDevice {
                guard takeOver || self.isActiveDevice else { return }   // another of my devices holds the slot
                await self.beat(force: true, takeOver: true)
            }
            guard self.beatThisSession else { return }
            do { try await self.client.putRoom(slot: self.mySlot, pos) } catch { self.noteError(error) }
        }
    }

    // MARK: Sending

    /// My messages being sent right now (not yet failed): the record shows them normally.
    public private(set) var sending: Set<String> = []
    /// A message of mine went out after all, or was dropped to be sent again (the record re-reads `history.unsent`).
    public var onUnsentChanged: (() -> Void)?
    /// Tests only (`--demo-hooks` command `sendfault`): every message PUT fails like a dead network.
    public var sendFault = false
    /// Back-off between the 4 tries of a message (1, 2, 4 s × this); tests make it short.
    public var sendRetryBase: TimeInterval = 1

    /// Sends a message to everyone (`to` nil) or one member (still visible to all). Recorded at once; until the server
    /// has it, its id is in `history.unsent` (kept across restarts), so a message that never went out shows as such.
    @discardableResult
    public func send(_ kind: GroupMessage.Kind, to: String? = nil, extra: [String: JSONValue] = [:]) -> GroupMessage {
        let m = GroupMessage.make(kind, from: me, ts: max(nowMs(), (history.newestTs ?? 0) + 1), to: to, extra: extra)
        history.merge([m])
        let tracked = kind != .emote   // emotes are not lines of the record: nothing to show, nothing to send again
        if tracked { history.markUnsent(m.id); sending.insert(m.id) }
        onMessages?([m], false)
        enqueue { [weak self] in
            guard let self else { return }
            defer { self.sending.remove(m.id) }
            var trouble: LinkTrouble?
            for attempt in 0..<4 {
                do {
                    if self.sendFault { throw URLError(.notConnectedToInternet) }
                    try await self.client.putMessage(m)
                    if tracked, !self.history.clearUnsent([m.id]).isEmpty { self.onUnsentChanged?() }
                    return
                } catch {
                    self.noteError(error)
                    if case FirebaseError.http(let c) = error, c < 500, c != 429 { trouble = nil; break }   // refused; 429: busy
                    trouble = self.linkTrouble(error, failures: attempt + 1)
                    // v0.26: the relay holds us (too full): no more tries now, 「没发出去 · 重发」 at once.
                    if case FirebaseError.throttled = error { break }
                    if attempt < 3 { try? await Task.sleep(nanoseconds: UInt64(Double(1 << attempt) * self.sendRetryBase * 1e9)) }
                }
            }
            NSLog("[lulu] group: a %@ message could not be sent (%@)", m.kind.raw, trouble?.rawValue ?? "refused")
            self.sending.remove(m.id)
            self.onSendFailed?(m, trouble)
        }
        return m
    }

    /// 「重发」: a message of mine that did not go out is sent again as a NEW message (new ts and key — the others'
    /// streams only take messages newer than what they have seen); the old one leaves the record.
    @discardableResult
    public func resend(_ id: String) -> GroupMessage? {
        guard !isHalted, history.unsent.contains(id), !sending.contains(id),
              let old = history.all().first(where: { $0.id == id }) else { return nil }
        history.remove(ids: [id])
        history.clearUnsent([id])
        var extra = old.fields
        for k in ["from", "k", "nick", "kind", "ts", "v", "character", "color", "outfit", "to"] { extra[k] = nil }
        if old.kind == .gather { extra["until"] = .int(nowMs() + GroupMessage.gatherMs) }
        return send(old.kind, to: old.to, extra: extra)
    }

    /// The newest message I have seen (the 客厅's record was looked at): `read/<slot>` moves forward.
    public func markRead(_ ts: Int64) {
        guard ts > readHigh else { return }
        readHigh = ts
        readTask?.cancel()
        readTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard let self, !Task.isCancelled, !self.stopped, self.members[self.mySlot] != nil else { return }
            try? await self.client.advanceRead(slot: self.mySlot, ts: self.readHigh, device: self.device)
        }
    }

    // MARK: Group life

    /// A profile change: my member record (same slot, same `k`) and a heartbeat.
    public func updateProfile(_ p: GroupProfile) async throws {
        config.profile = p
        let m = config.member(at: nowMs(), app: appVersion)
        try await client.putMember(m)
        members[mySlot] = m
        onChange?()
        heartbeatNow()
    }

    public func rename(_ name: String) async throws {
        let clean = WireLimits.clipUTF16(name.trimmingCharacters(in: .whitespacesAndNewlines), max: GroupMeta.maxName)
        let m = GroupMeta(name: clean, by: mySlot, nick: me.nick, at: nowMs())
        try await client.putMeta(m)
        meta = m
        config.name = clean
        send(.rename, extra: ["name": .string(clean)])
        onChange?()
    }

    /// Leaving (§2): a `leave` message, then presence, read cursor, member record. Messages stay.
    public func leave() async throws {
        // A closed group takes no writes (relay, Firebase rules); a removed / deleted one has nothing of mine left (and
        // my slot may be someone else's now): just forget it here.
        if isHalted { stop(); return }
        let m = GroupMessage.make(.leave, from: me, ts: max(nowMs(), (history.newestTs ?? 0) + 1))
        history.merge([m])
        stop()
        await writeChain?.value
        try await client.putMessage(m)
        try await client.removeMember(slot: mySlot)
    }

    /// The old group's side of 换新群码 (§5): a `recode` message (never the new code), then `meta/closed`.
    public func closeForRecode() async throws {
        let m = GroupMessage.make(.recode, from: me, ts: max(nowMs(), (history.newestTs ?? 0) + 1))
        history.merge([m])
        stop()
        await writeChain?.value
        try await client.putMessage(m)
        try await client.close(at: nowMs())
    }

    /// 「删除我们群的数据」: the whole group on the server.
    public func deleteGroup() async throws {
        stop()
        await writeChain?.value
        try await client.deleteGroup()
    }
}
