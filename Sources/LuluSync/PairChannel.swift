import Foundation
import LuluCore

/// App-facing connection to the partner. All callbacks are delivered on the main actor.
@MainActor
public final class PairChannel {
    public enum ConnectionState: Equatable, Sendable {
        case connecting
        case connected
        /// Wrong URL / rules / pair code (HTTP 401/403/404 or stream `cancel`).
        case misconfigured(String)
        /// Can't reach the server; retrying automatically. v0.26: why (no network here / 噜噜中转 too full / other).
        case offline(LinkTrouble)
    }

    public let config: AppConfig
    public let store: ConfigStore
    /// Durable local record of every message seen or sent (nil = don't record; tests).
    public let history: HistoryStore?

    /// Partner messages only, in timestamp order, deduplicated by id. Includes backlog received while offline;
    /// `live` is false for those (the first `put` of a stream connection) and true for messages that arrived
    /// while connected.
    public var onMessage: ((_ message: Message, _ live: Bool) -> Void)?
    public var onPartnerOnline: ((Bool) -> Void)?
    public var onConnection: ((ConnectionState) -> Void)?
    /// v0.8: the partner's 勿扰 changed (nil = off / expired).
    public var onPartnerDND: ((DNDStatus?) -> Void)?
    /// v0.8: my 勿扰, published with every heartbeat (set → published at once).
    public var dnd: DNDStatus? {
        didSet { if dnd != oldValue, !tasks.isEmpty { heartbeatNow() } }
    }
    /// v0.10: the partner's focus round changed (nil = none / over).
    public var onPartnerFocus: ((FocusStatus?) -> Void)?
    /// v0.10: my pomodoro focus round, published with every heartbeat (see `setFocus`).
    public private(set) var focus: FocusStatus?
    /// v0.10: the partner's focus round as last read (only while active).
    public private(set) var partnerFocus: FocusStatus?
    /// v0.8: the partner's 勿扰 as last read (only while active).
    public private(set) var partnerDND: DNDStatus?
    /// Last partner presence read (nil until the first successful poll / never written).
    public private(set) var partnerPresence: PresenceInfo?

    /// v0.11: who I am, published with every heartbeat (see `setIdentity`); nil = publish only `lastSeen` (as before).
    public private(set) var identity: PresenceIdentity?
    /// v0.11: the partner's presence read differs from the previous one (any field; `lastSeen` advances with every
    /// heartbeat, so this fires about once per partner heartbeat). The full `PresenceInfo` (character / mode /
    /// device / dnd / focus); nil = never written. `partnerPresence` always holds the latest.
    public var onPartnerPresence: ((PresenceInfo?) -> Void)?
    /// v0.11: the partner's resolved identity changed (`PartnerIdentity.resolve`: presence.character →
    /// latest partner message's `character` → the seat's namesake; mode: presence.mode ?? couple).
    public var onPartnerIdentity: ((PartnerIdentity) -> Void)?
    /// v0.11: the partner's identity as currently known (works before the first poll too: seat defaults).
    public var partnerIdentity: PartnerIdentity {
        PartnerIdentity.resolve(partnerSeat: config.role.partner, presence: partnerPresence, lastMessageCharacter: lastPartnerCharacter)
    }
    /// v0.11: my own seat's presence as last read (only polled once `setIdentity` gave this machine a device id).
    public private(set) var mySeatPresence: PresenceInfo?
    /// v0.11: another machine is online on my seat (`SeatClash.detect`); reported through `onSeatClash` on change.
    public private(set) var seatClash = false
    public var onSeatClash: ((Bool) -> Void)?

    /// Latest connection state (also reported through `onConnection`).
    public private(set) var connectionState: ConnectionState = .offline(.unreachable)
    /// Last partner presence reported through `onPartnerOnline` (nil until the first successful poll).
    public private(set) var partnerOnline: Bool?
    /// True while the partner has never written presence for this pair code (not set up / not paired yet).
    public private(set) var partnerNeverSeen = false
    /// Messages waiting to be sent, oldest first.
    public private(set) var outbox: [Message] = []
    /// Ids of my messages that did not go out (still in history): shown as 「没发出去 · 重发」. prelaunch-A: the server
    /// refused them for good (HTTP 400 / 401 / 403 on that message); v0.26 also: the quick tries ran out, the relay held
    /// us, or the app quit before it went out. Never sent again by themselves (`resend`).
    public private(set) var failedIds: [String] = []
    /// A message did not go out (see `failedIds`); trouble nil = the server refused this very message.
    public var onSendFailed: ((Message, LinkTrouble?) -> Void)?
    /// v0.26: `failedIds` changed (a message failed, was sent again, or went out after all): the record re-reads it.
    public var onUnsentChanged: (() -> Void)?
    /// prelaunch-A: a backlog longer than `WireLimits.queueCap` partner messages arrived at once; only the newest
    /// 50 went through `onMessage`, the older `count` were recorded in history and marked read (fold them into "+N").
    public var onMessagesFolded: ((_ count: Int) -> Void)?

    /// Presence timing (`Presence` / `PowerProfile`: AC 20 s heartbeat + 15 s poll, battery 30 s + 30 s,
    /// offline after 75 s). Both run from one coalesced wake-up (`PresenceSchedule`); a change takes effect
    /// at the next wake-up. Tests shorten them (hidden `--presence-fast` flag).
    public var heartbeatInterval: TimeInterval = Presence.heartbeatInterval
    public var presencePollInterval: TimeInterval = Presence.pollInterval
    public var presenceThresholdMs: Int64 = Presence.thresholdMs
    /// v0.11: time between reads of my own seat (`SeatClashMonitor`); tests shorten it (hidden `--seat-check-interval`).
    public var seatCheckInterval: TimeInterval = SeatClashMonitor.defaultInterval
    /// v0.17: at most one write of the shared read cursor per this many seconds (tests shorten it).
    public var readWriteInterval: TimeInterval = SharedRead.writeInterval
    /// v0.26: a message is tried at once, then after 2, 4, 8 s (this × 1, 2, 4; `SendRetry`); tests shorten it.
    public var sendRetryBase: TimeInterval = SendRetry.base
    static let misconfiguredRetryInterval: TimeInterval = 60
    /// Stream reconnects: 1–2 s, doubling (jittered) up to 1 min (network) / 5 min (server answers), plus the relay's hold.
    static let streamRetryBase: TimeInterval = 2
    /// Firebase sends `keep-alive` roughly every 30 s; a stream silent for longer is considered dead.
    nonisolated static let streamIdleTimeout: TimeInterval = 90

    private let client: FirebaseClient
    /// Hosted relay: the pair's room on 噜噜中转 (every write sealed, every read opened; presence via its stream).
    public var isHosted: Bool { client.isHosted }
    /// Hosted relay: envelopes that did not open and were dropped (never delivered, never crash).
    public var droppedEnvelopes: Int { client.droppedEnvelopes.total }
    /// Hosted relay (DESIGN §3.2): the presence stream replaces the two presence polls while it is up.
    private var presenceStreamTask: Task<Void, Never>?
    private var presenceTree: [String: Any] = [:]
    /// A snapshot of `presence` arrived on the current stream connection (else the loop polls as before).
    public private(set) var presenceStreamLive = false
    private var lastPresenceActivity = Date()
    /// Hosted relay (DESIGN §1.4): device activity is only written while my seat has a push subscription.
    private var hostedPushSeen: Bool?
    private var hostedPushCheckedAt: TimeInterval?
    static let hostedPushCheckInterval: TimeInterval = 600
    private var lastPartnerCharacter: PetCharacter?
    private var lastPartnerCharacterTs: Int64 = 0
    private var lastReportedIdentity: PartnerIdentity?
    private var seatMonitor = SeatClashMonitor()
    /// The stream loop (non-empty = the channel runs). The presence loop is `presenceTask`.
    private var tasks: [Task<Void, Never>] = []
    private var presenceTask: Task<Void, Never>?
    /// v0.17: shared read cursor (`read/<seat>`, web spec §5.2): write-back throttle + the pending write.
    private var readThrottle = SharedReadThrottle()
    private var cursorWriteTask: Task<Void, Never>?
    private var flushTask: Task<Void, Never>?
    private var flushGeneration = 0
    private var delivered = Set<String>()
    /// Delivered but not yet marked read: id → ts.
    private var unread: [String: Int64] = [:]
    private var readHigh: Int64 = 0
    private var lastStreamActivity = Date()
    private var lastSentTs: Int64 = 0
    private var backfillTask: Task<Void, Never>?
    private var backfilled = false
    /// prelaunch-A: set by `stop()`; late callbacks of a stopped channel (in-flight requests) are dropped.
    private var stopped = false
    /// prelaunch-A: set by `signOffBlocking()`: no heartbeat may overwrite the sign-off afterwards.
    private var signedOff = false
    private let outboxStore: OutboxStore?
    /// v0.19: seconds since the last real user input on this Mac (HID idle; the app passes the same reader as the
    /// water / stand reminders). nil = no `devices/<seat>/<device>` activity record is written at all.
    public var idleSeconds: (() -> TimeInterval)?
    private var deviceThrottle = DeviceActivityThrottle()
    /// Only paired modes with a device id publish activity (a solo Mac has no channel anyway).
    private var activityDevice: String? {
        guard idleSeconds != nil, config.effectiveMode != .solo else { return nil }
        return identity?.device
    }

    public convenience init(config: AppConfig, store: ConfigStore, history: HistoryStore? = nil) {
        self.init(config: config, store: store,
                  client: FirebaseClient.forConfig(config, defaults: store.defaults),   // hosted relay or own Firebase
                  history: history)
    }

    /// Lets tests inject a client backed by a stubbed `URLSession`.
    public init(config: AppConfig, store: ConfigStore, client: FirebaseClient, history: HistoryStore? = nil) {
        self.config = config
        self.store = store
        self.client = client
        self.history = history
        // prelaunch-A: unsent messages survive quit / crash / config change (same pair code and seat only).
        outboxStore = history.map { OutboxStore(directory: $0.fileURL.deletingLastPathComponent()) }
        if let outboxStore {
            let snap = outboxStore.load(pairCode: config.pairCode, role: config.role)
            // v0.26: what was still waiting when the app went away is NOT sent by itself now (TA would get it hours
            // late): it shows as 「没发出去 · 重发」.
            failedIds = snap.failed + snap.pending.map(\.id).filter { !snap.failed.contains($0) }
            lastSentTs = snap.pending.map(\.ts).max() ?? 0
            if !snap.pending.isEmpty { history?.merge(snap.pending) }
            if !snap.pending.isEmpty || !snap.failed.isEmpty { persistOutbox() }
            else { outboxStore.save(Snapshot(), pairCode: config.pairCode, role: config.role) }   // drops a stale file of another pair
        }
    }

    private typealias Snapshot = OutboxStore.Snapshot

    private func persistOutbox() {
        guard !stopped, let outboxStore else { return }
        outboxStore.save(Snapshot(pending: outbox, failed: failedIds), pairCode: config.pairCode, role: config.role)
    }

    /// v0.10: publish my focus round (nil = not focusing). Sends a heartbeat at once when it changed (and the
    /// channel runs); every later heartbeat carries it until it is cleared or runs out.
    public func setFocus(_ focus: FocusStatus?) {
        guard focus != self.focus else { return }
        self.focus = focus
        if !tasks.isEmpty { heartbeatNow() }
    }

    /// v0.11: publish who I am (`character`, `mode`, `device`) in every heartbeat from now on; also starts reading my
    /// own seat's presence on each poll so a second machine on the seat is noticed (`seatClash`). Heartbeats at once
    /// when it changed and the channel runs.
    public func setIdentity(character: PetCharacter, mode: PairMode, device: String) {
        let new = PresenceIdentity(character: character, mode: mode, device: device)
        guard new != identity else { return }
        identity = new
        if !tasks.isEmpty { heartbeatNow() }
    }

    /// v0.11.2: my app version ("0.11.2"), published as `presence/<seat>/app` with every heartbeat and the sign-off;
    /// nil (running outside a bundle) = not published. The partner's is `partnerPresence?.app`.
    public private(set) var appVersion: String?

    public func setAppVersion(_ version: String?) {
        guard version != appVersion else { return }
        appVersion = version
        if !tasks.isEmpty { heartbeatNow() }
    }

    /// v0.12: my city, published as `presence/<seat>/place` with every heartbeat and the sign-off (so TA can look up
    /// my weather even while I am offline); nil = none. A change heartbeats at once. The partner's is `partnerPresence?.place`.
    public private(set) var place: WeatherPlace?

    public func setPlace(_ place: WeatherPlace?) {
        guard place != self.place else { return }
        self.place = place
        if !tasks.isEmpty { heartbeatNow() }
    }

    /// v0.14.2: how my pet looks on my desk (outfit + pose), published with every heartbeat. v0.25.1: a change is
    /// written at most `PresenceWritePolicy.lookGap` (30 s) after the previous presence write (was 5 s); a flurry of
    /// pose changes is folded into one write.
    public private(set) var look: PresenceLook?

    public func setLook(_ look: PresenceLook?) {
        guard look != self.look else { return }
        self.look = look
        requestWrite(urgent: false)
    }

    // MARK: Presence writes (v0.25.1, relay load)

    /// When my presence is written: changes at once (bursts folded), the look within 30 s, otherwise a keep-alive
    /// every `heartbeatInterval` (55 s). One policy for the loop's keep-alive and every change.
    private var writes = PresenceWritePolicy(keepAlive: Presence.heartbeatInterval)
    private var changeWriteTask: Task<Void, Never>?
    /// The keep-alive actually used (`PresenceSchedule` never wakes more often than every 0.5 s either).
    private var keepAliveInterval: TimeInterval { max(0.5, heartbeatInterval) }
    private var beatBackoff = RetryBackoff(base: Presence.retryAfterFailure, cap: Presence.heartbeatInterval)
    /// Presence writes that went out (tests).
    public private(set) var presenceWrites = 0
    /// v0.27.1: a presence write is on its way / when the last one that went through was started (reconnect announce).
    private var presenceWriteInFlight = false
    private var lastPresenceWriteOK: Date?
    private var reconnectWatch: UUID?
    /// Presence writes made because the room's socket came back (tests, logs).
    public private(set) var reconnectAnnounces = 0
    // ContinuousClock (same as Task.sleep) keeps counting through system sleep, unlike systemUptime.
    private let clock = ContinuousClock()
    private lazy var clockStart = clock.now
    private func mono() -> TimeInterval {
        let d = clockStart.duration(to: clock.now).components
        return TimeInterval(d.seconds) + TimeInterval(d.attoseconds) / 1e18
    }

    /// Something people see changed (`urgent`: 勿扰 / 专注 / identity / place / app; else the look): schedule the
    /// write that carries it (nothing while the channel is not running: the first keep-alive carries everything).
    private func requestWrite(urgent: Bool) {
        guard !tasks.isEmpty, !signedOff, !stopped else { return }
        writes.keepAlive = keepAliveInterval
        guard let delay = writes.change(now: mono(), urgent: urgent) else { return }   // a pending write covers it
        changeWriteTask?.cancel()
        changeWriteTask = Task { [weak self] in
            if delay > 0 { try? await Task.sleep(for: .seconds(delay), tolerance: .seconds(min(1, delay * 0.1))) }
            guard !Task.isCancelled, let self else { return }
            self.changeWriteTask = nil
            await self.writePresence()
        }
    }

    /// One presence PUT with the current state. A failure brings the next keep-alive closer (backoff, never later than
    /// the keep-alive, never before the relay's hold is over — then the try costs nothing: it is refused locally).
    @discardableResult
    private func writePresence() async -> Bool {
        guard !signedOff, !stopped else { return false }
        let client = client, role = config.role, dnd = dnd, focus = publishedFocus, identity = identity, app = appVersion, place = place, look = look
        writes.keepAlive = keepAliveInterval
        writes.wrote(at: mono())   // carries everything pending
        if let t = changeWriteTask { t.cancel(); changeWriteTask = nil }
        let started = Date()
        presenceWriteInFlight = true
        defer { presenceWriteInFlight = false }
        do {
            try await client.heartbeat(role, dnd: dnd, focus: focus, identity: identity, app: app, place: place, look: look)
            presenceWrites += 1
            lastPresenceWriteOK = started
            beatBackoff.reset()
            return true
        } catch {
            if stopped { return false }
            let url = try? client.room.url("presence")
            let wait = client.room.gate.retryDelay(after: error, url: url, backoff: &beatBackoff)
            writes.failed(at: mono(), retryIn: min(wait, keepAliveInterval))
            return false
        }
    }

    /// v0.27.1: the room's socket is back after `downSince` (a relay / Durable Object restart may have lost the presence
    /// it held in memory) or the room switched to REST + SSE: write my presence at once instead of at the next keep-alive
    /// (TA would see me offline for up to one). Coalesced: nothing when a write is on its way or one went through since
    /// the socket went down; the write counts as the keep-alive (the next one is a whole interval later).
    func socketCameBack(downSince: Date) {
        guard !tasks.isEmpty, !signedOff, !stopped else { return }
        if presenceWriteInFlight || (lastPresenceWriteOK.map { $0 >= downSince } ?? false) { return }
        reconnectAnnounces += 1
        NSLog("[lulu] relay socket back: presence written now")
        requestWrite(urgent: true)
    }

    /// What goes into a heartbeat: my focus round only while it is still running.
    private var publishedFocus: FocusStatus? { focus.flatMap { $0.isActive(nowMs: nowMs()) ? $0 : nil } }

    /// Opens the message stream and starts the presence heartbeat + partner polling (one loop).
    public func start() {
        stop()
        stopped = false
        signedOff = false
        // prelaunch-A: a cursor poisoned by an old far-future message (or a bad clock) must not stall the stream.
        let now = nowMs()
        if WireLimits.isFuture(ts: store.lastReadTs, now: now) { store.lastReadTs = now }
        setState(.connecting)
        seatMonitor = SeatClashMonitor(interval: seatCheckInterval)
        readThrottle = SharedReadThrottle(interval: readWriteInterval)
        writes = PresenceWritePolicy(keepAlive: keepAliveInterval)   // v0.25.1: a (re)start writes presence at once
        beatBackoff.reset()
        tasks = [Task { [weak self] in await self?.streamLoop() }]
        if isHosted { presenceStreamTask = Task { [weak self] in await self?.presenceStreamLoop() } }
        reconnectWatch = client.room.sockets?.watchReconnects(of: client.room) { [weak self] since in
            Task { @MainActor in self?.socketCameBack(downSince: since) }
        }
        presenceTask = Task { [weak self] in await self?.presenceLoop() }
        flush()
    }

    /// Cancels all tasks; safe to call more than once.
    public func stop() {
        stopped = true
        client.room.sockets?.stopWatching(reconnectWatch)
        reconnectWatch = nil
        changeWriteTask?.cancel()
        changeWriteTask = nil
        tasks.forEach { $0.cancel() }
        tasks = []
        presenceTask?.cancel()
        presenceTask = nil
        presenceStreamTask?.cancel()
        presenceStreamTask = nil
        presenceStreamLive = false
        presenceTree = [:]
        cursorWriteTask?.cancel()
        cursorWriteTask = nil
        flushTask?.cancel()
        flushTask = nil
        backfillTask?.cancel()
        backfillTask = nil
    }

    /// Queues the message and sends it. v0.26: tried at once, then after 2, 4, 8 s (a relay hold: no more tries); still
    /// not out → 「没发出去」 (`onSendFailed`), never delivered later by itself (`resend`). Timestamps are made strictly
    /// increasing, because the partner's unread cursor (`startAt = lastReadTs + 1`) would otherwise skip a
    /// message sharing its millisecond with one already read. Returns the message as queued.
    @discardableResult
    public func send(_ message: Message) -> Message {
        var m = message
        m.ts = max(m.ts, lastSentTs + 1)
        lastSentTs = m.ts
        // prelaunch-A: the message gets its Firebase key now (a retry is an idempotent PUT to it), is written to
        // history at once (the stream echo and backfill dedupe by id) and the outbox is persisted.
        if !PushKey.isValid(m.id) { m.id = PushKey.generate(at: m.ts) }
        m.localId = nil
        outbox.append(m)
        history?.append(m)
        persistOutbox()
        flush()
        return m
    }

    /// Advances the unread cursor (`store.lastReadTs`) once a message has been shown. Messages may be
    /// acknowledged out of order (a poke at once, bubbles when dismissed), so the cursor never moves past a
    /// delivered message that is still unread; otherwise it would be skipped after a restart.
    public func markRead(_ message: Message) {
        unread[message.id] = nil
        readHigh = max(readHigh, message.ts)
        var cursor = readHigh
        if let oldest = unread.values.min() { cursor = min(cursor, oldest - 1) }
        cursor = WireLimits.clampCursor(cursor, now: nowMs())   // prelaunch-A: never past what the rules allow
        let before = store.lastReadTs
        store.lastReadTs = max(before, cursor)
        if store.lastReadTs > before { scheduleCursorWrite() }   // v0.17: tell my other devices (throttled)
    }

    // MARK: Shared read cursor (v0.17, web spec §5.2)

    private func monotonicNow() -> TimeInterval { ProcessInfo.processInfo.systemUptime }

    /// Before every stream connection: start from `max(local, read/<seat>)`, so what I already read on another device
    /// of my seat (the web version) doesn't come back as away messages. A failed / slow read = the local cursor alone.
    private func adoptSharedCursor() async {
        let client = client, role = config.role
        let shared: SharedReadCursor?
        do { shared = try await client.readCursor(role, timeout: SharedRead.readTimeout) } catch { return }
        guard !Task.isCancelled, !stopped else { return }
        let local = store.lastReadTs
        let start = SharedRead.startCursor(local: local, shared: shared?.ts, now: nowMs())
        if let s = shared?.ts, !WireLimits.isFuture(ts: s, now: nowMs()) { readThrottle.noteRemote(s) }
        if start > local {
            store.lastReadTs = start
            NSLog("[lulu] read cursor: adopted the shared one (%lld ms ahead of local, from %@)", start - local, shared?.device ?? "?")
        }
        scheduleCursorWrite()   // mine is ahead (e.g. first launch of 0.17): share it
    }

    /// Writes my cursor back at most once per `readWriteInterval`; a write that fails is not retried on its own
    /// (the next `markRead`, connection or sign-off tries again).
    private func scheduleCursorWrite() {
        guard !stopped, !signedOff, cursorWriteTask == nil,
              let wait = readThrottle.delay(local: store.lastReadTs, now: monotonicNow()) else { return }
        cursorWriteTask = Task { [weak self] in
            if wait > 0 { try? await Task.sleep(for: .seconds(wait), tolerance: .seconds(Presence.tolerance(for: wait))) }
            guard let self, !Task.isCancelled, !self.stopped, !self.signedOff else { return }
            let ok = await self.writeCursorNow()
            guard !Task.isCancelled else { return }
            self.cursorWriteTask = nil
            if ok { self.scheduleCursorWrite() }   // advanced again meanwhile → the next one after the gap
        }
    }

    private func writeCursorNow() async -> Bool {
        let client = client, role = config.role, mine = store.lastReadTs, device = identity?.device
        readThrottle.noteWrite(at: monotonicNow())
        do {
            let held = try await client.advanceReadCursor(role, ts: mine, device: device)
            readThrottle.noteRemote(held)
            return true
        } catch {
            return false
        }
    }

    // MARK: Stream

    private enum StreamEnd: Error { case idle, closed }

    private func streamLoop() async {
        var backoff = RetryBackoff(base: Self.streamRetryBase, cap: RelayThrottle.serverCap)
        var failures = 0   // v0.26: connections in a row that never got through (many while online = 噜噜中转 is full)
        while !Task.isCancelled {
            let began = Date()
            let error = await connectOnce()
            if Task.isCancelled { return }
            failures = connectionState == .connected ? 1 : failures + 1
            // prelaunch-A: keep-alives alone don't reset the backoff; only a connection that stayed up does.
            if Date().timeIntervalSince(began) >= StreamBackoff.stableAfter { backoff.reset() }
            // v0.25.1: jittered exponential backoff (1 min network / 5 min server cap), never inside the relay's hold.
            var wait = client.room.gate.retryDelay(after: error, url: try? client.room.url("messages"), backoff: &backoff)
            if let reason = Self.misconfigurationReason(error) {
                setState(.misconfigured(reason))
                wait = max(wait, Self.misconfiguredRetryInterval)
            } else {
                setState(.offline(linkTrouble(error, failures: failures)))
            }
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
        }
    }

    /// Runs one stream connection until it fails, closes, or goes idle; returns why it ended.
    private func connectOnce() async -> Error {
        await adoptSharedCursor()   // v0.17
        if Task.isCancelled { return CancellationError() }
        let stream = client.messageStream(since: store.lastReadTs)
        lastStreamActivity = Date()
        do {
            try await withThrowingTaskGroup(of: Void.self) { group in
                group.addTask {
                    for try await ev in stream { await self.handle(ev) }
                    throw StreamEnd.closed
                }
                group.addTask {
                    // v0.8.1: sleep until the stream would be idle for 90 s (was: check every 10 s).
                    while let wait = StreamWatchdog.sleep(idle: await self.streamIdleSeconds(), timeout: Self.streamIdleTimeout) {
                        try await Task.sleep(for: .seconds(wait), tolerance: .seconds(Presence.tolerance(for: wait)))
                    }
                    throw StreamEnd.idle
                }
                // The first child to throw ends this connection; cancel the other.
                defer { group.cancelAll() }
                try await group.next()
            }
            return StreamEnd.closed
        } catch {
            return error
        }
    }

    private func streamIdleSeconds() -> TimeInterval { Date().timeIntervalSince(lastStreamActivity) }

    private func handle(_ ev: SSEEvent) {
        guard !stopped else { return }   // prelaunch-A: late event of a stopped channel
        lastStreamActivity = Date()
        if connectionState != .connected {
            setState(.connected)
            backfill()
            retryOutboxNow()   // the outbox may be waiting between its quick tries; the server answers again
        }
        let messages = FirebaseDecode.messages(from: ev)
        if let history, !messages.isEmpty { history.merge(messages) }
        let live = !FirebaseDecode.isBacklog(ev)
        // v0.26: a message of mine that looked failed (a timeout, a quit mid-send) went out after all.
        let wentOut = Set(messages.filter { $0.from == config.role }.map(\.id)).intersection(failedIds)
        if !wentOut.isEmpty {
            failedIds.removeAll { wentOut.contains($0) }
            persistOutbox()
            onUnsentChanged?()
        }
        var fresh: [Message] = []
        for m in messages where m.from != config.role {
            guard delivered.insert(m.id).inserted else { continue }
            fresh.append(m)
        }
        // prelaunch-A: a huge backlog is folded: only the newest 50 are delivered one by one.
        let (folded, kept) = QueueFold.split(fresh)
        for m in folded { unread[m.id] = m.ts; markRead(m) }
        if !folded.isEmpty { onMessagesFolded?(folded.count) }
        for m in kept {
            unread[m.id] = m.ts
            if let c = m.character, m.ts >= lastPartnerCharacterTs {   // v0.11: newest message's character
                lastPartnerCharacterTs = m.ts
                lastPartnerCharacter = c
                reportIdentity()
            }
            onMessage?(m, live)
        }
    }

    /// Chinese description when the error means retrying quickly is pointless, else nil.
    public nonisolated static func misconfigurationReason(_ error: Error) -> String? {
        switch error as? FirebaseError {
        case .http(let code) where code == 401 || code == 403:
            return "数据库规则拒绝访问 (HTTP \(code))"
        case .http(404):
            return "数据库地址有误 (HTTP 404)"
        case .http(400):
            // Most likely `.indexOn: ["ts"]` is missing from the rules.
            return "数据库规则缺少 ts 索引 (HTTP 400)"
        case .cancelled:
            return "数据库规则拒绝访问"
        case .badURL:
            return "数据库地址格式有误"
        default:
            return nil
        }
    }

    /// v0.26: why the server can't be reached, from the last error and the failed tries in a row.
    private func linkTrouble(_ error: Error?, failures: Int) -> LinkTrouble {
        let held = (try? client.room.url("messages")).map { client.room.gate.remaining($0) > 0 } ?? false
        return LinkTrouble.from(error, failures: failures, hosted: isHosted, held: held)
    }

    private func setState(_ s: ConnectionState) {
        guard s != connectionState, !stopped else { return }
        connectionState = s
        onConnection?(s)
    }

    // MARK: History backfill

    /// Once per channel (i.e. per launch), after the first successful connection: fetch the pair's whole
    /// message list and merge it into the local history, so a fresh install / new Mac / lost file recovers
    /// everything. Retried on the next connection if it fails.
    private func backfill() {
        guard let history, !backfilled, backfillTask == nil else { return }
        let client = client
        backfillTask = Task.detached(priority: .background) { [weak self] in
            let result: Result<Int, Error>
            do { result = .success(history.merge(try await client.allMessages())) } catch { result = .failure(error) }
            await self?.backfillFinished(result)
        }
    }

    private func backfillFinished(_ result: Result<Int, Error>) {
        backfillTask = nil
        guard !stopped else { return }
        switch result {
        case .success(let added):
            backfilled = true
            NSLog("[lulu] history backfill: %ld added, %ld total", added, history?.count ?? 0)
        case .failure(let error):
            NSLog("[lulu] history backfill failed: %@", String(describing: error))
        }
    }

    // MARK: Presence

    /// v0.8.1: heartbeat and partner poll share one wake-up (`PresenceSchedule`); sleeps with 10 %
    /// tolerance (at most 3 s) so macOS can coalesce it with other timers.
    private func presenceLoop() async {
        func now() -> TimeInterval { mono() }
        var schedule = PresenceSchedule(start: now())
        while !Task.isCancelled {
            let fired = schedule.fire(now: now(), heartbeat: heartbeatInterval, poll: presencePollInterval)
            // v0.25.1: the heartbeat is a keep-alive — only when nothing was written for `heartbeatInterval` (a change
            // write pushes it out; a failed write pulls it in). Same early window as the shared wake-up.
            writes.keepAlive = keepAliveInterval
            let window = PresenceSchedule.window(heartbeat: heartbeatInterval, poll: presencePollInterval)
            let due = PresenceSchedule.Due(heartbeat: writes.keepAliveDue(now: now(), window: window), poll: fired.poll)
            let client = client, role = config.role, identity = identity
            // v0.11: my own seat is read BEFORE this iteration's heartbeat PUT, at start and then every ~3 min. Only in
            // iterations that send a heartbeat: just before my PUT the seat still holds whoever wrote last since my
            // previous PUT (the other machine, if there is one), while between two of my PUTs it would be my own write.
            if signedOff { return }   // prelaunch-A
            if identity != nil, due.heartbeat, seatMonitor.isDue(now: now()), presenceStreamLive {
                // Hosted: the stream's copy of my seat is whatever was written to it last (same as a read just before my PUT).
                applyMySeat(streamPresence(role), at: now())
            } else if identity != nil, due.heartbeat, seatMonitor.isDue(now: now()) {
                do {
                    let mine = try await client.presence(role)   // nil = never written: a (negative) read, not a failure
                    if !Task.isCancelled { applyMySeat(mine, at: now()) }
                } catch {
                    // Network trouble: not a read, try again at the next heartbeat.
                }
            }
            async let beat: Bool = due.heartbeat ? writePresence() : false
            // v0.19: the activity record rides on the heartbeat (no timer of its own); best effort, a failure is retried
            // at the next heartbeat because the throttle only remembers successful writes.
            let device = due.heartbeat ? await activityDeviceAllowed(now: now()) : nil
            let activity = device == nil ? nil : idleSeconds.flatMap { deviceThrottle.due(nowMs: nowMs(), idleSeconds: $0()) }
            async let wrote: Bool = Self.putActivity(client, role: role, device: device, record: activity)
            if due.poll, presenceStreamLive {
                // Hosted: no GET; the stream keeps TA's node current, this only re-checks the 75 s online window.
                apply(streamPresence(role.partner))
            } else if due.poll {
                do {
                    // v0.8: the whole presence object (lastSeen + the partner's 勿扰); nil = never seen → offline.
                    let info = try await client.presence(role.partner)
                    if !Task.isCancelled { apply(info) }
                } catch {
                    // Network trouble: keep the last known presence.
                }
            }
            _ = await beat
            if await wrote, let activity, !Task.isCancelled, !signedOff { deviceThrottle.written(activity) }
            schedule.setHeartbeat(at: now() + writes.keepAliveDelay(now: now()))
            let wait = schedule.delay(now: now())
            try? await Task.sleep(for: .seconds(wait), tolerance: .seconds(Presence.tolerance(for: wait)))
        }
    }

    /// `activityDevice`, plus (hosted relay) only while my seat has a push subscription, checked every 10 minutes.
    private func activityDeviceAllowed(now: TimeInterval) async -> String? {
        guard let device = activityDevice else { return nil }
        guard isHosted else { return device }
        if hostedPushCheckedAt.map({ now - $0 >= Self.hostedPushCheckInterval }) ?? true {
            hostedPushCheckedAt = now
            if let has = try? await client.hasPushSubscriptions(config.role) { hostedPushSeen = has }
        }
        return hostedPushSeen == true ? device : nil
    }

    // MARK: Presence stream (hosted relay, DESIGN §3.2)

    /// One seat's presence as the stream last showed it (opened).
    private func streamPresence(_ seat: Role) -> PresenceInfo? {
        presenceTree[seat.rawValue].flatMap { client.presenceInfo(seat, value: $0) }
    }

    private func presenceStreamLoop() async {
        var backoff = RetryBackoff(base: Self.streamRetryBase, cap: RelayThrottle.serverCap)
        while !Task.isCancelled {
            let began = Date()
            let error = await presenceStreamOnce()
            if Task.isCancelled { return }
            presenceStreamLive = false   // the presence loop polls again until the next snapshot
            if Date().timeIntervalSince(began) >= StreamBackoff.stableAfter { backoff.reset() }
            let wait = client.room.gate.retryDelay(after: error, url: try? client.room.url("presence"), backoff: &backoff)
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
        }
    }

    /// One presence stream connection; returns why it ended (nil = closed / went idle).
    private func presenceStreamOnce() async -> Error? {
        let stream = client.presenceStream()
        lastPresenceActivity = Date()
        do {
            try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask {
                for try await ev in stream { await self.handlePresence(ev) }
                throw StreamEnd.closed
            }
            group.addTask {
                while let wait = StreamWatchdog.sleep(idle: await self.presenceIdleSeconds(), timeout: Self.streamIdleTimeout) {
                    try await Task.sleep(for: .seconds(wait), tolerance: .seconds(Presence.tolerance(for: wait)))
                }
                throw StreamEnd.idle
            }
            defer { group.cancelAll() }
            try await group.next()
            }
            return nil
        } catch {
            return error is StreamEnd ? nil : error
        }
    }

    private func presenceIdleSeconds() -> TimeInterval { Date().timeIntervalSince(lastPresenceActivity) }

    private func handlePresence(_ ev: SSEEvent) {
        guard !stopped else { return }
        lastPresenceActivity = Date()
        guard SSETree.apply(ev, to: &presenceTree) else { return }
        presenceStreamLive = true
        apply(streamPresence(config.role.partner))
        if identity != nil { mySeatPresence = streamPresence(config.role) }
    }

    /// Hosted relay: 「删除我们在中转上的数据」. Stops this channel first (no heartbeat may recreate the room), then
    /// deletes the pair's whole node on the relay. Throws when the relay could not be reached (nothing changed there).
    public func deleteHostedData() async throws {
        guard isHosted else { return }
        signedOff = true
        stop()
        try await client.deletePair()
    }

    private nonisolated static func putActivity(_ client: FirebaseClient, role: Role, device: String?, record: DeviceActivityRecord?) async -> Bool {
        guard let device, let record else { return false }
        do { try await client.putDeviceActivity(role, device: device, record: record); return true } catch { return false }
    }

    private func applyMySeat(_ info: PresenceInfo?, at now: TimeInterval) {
        guard !stopped else { return }
        mySeatPresence = info
        guard let device = identity?.device else { return }
        let read = SeatClash.detect(mySeatPresence: info, myDevice: device, nowMs: nowMs())
        if let verdict = seatMonitor.record(read: read, now: now) {
            seatClash = verdict
            onSeatClash?(verdict)
        }
    }

    private func reportIdentity() {
        let id = partnerIdentity
        guard id != lastReportedIdentity else { return }
        lastReportedIdentity = id
        onPartnerIdentity?(id)
    }

    private func apply(_ info: PresenceInfo?) {
        guard !stopped else { return }
        let changed = info != partnerPresence
        partnerPresence = info
        partnerNeverSeen = info?.lastSeen == nil && info?.dnd == nil
        report(online: Presence.isOnline(lastSeen: info?.lastSeen, now: nowMs(), thresholdMs: presenceThresholdMs))
        let d = info?.dnd.flatMap { $0.isActive(nowMs: nowMs()) ? $0 : nil }
        if d != partnerDND {
            partnerDND = d
            onPartnerDND?(d)
        }
        let f = info?.focus.flatMap { $0.isActive(nowMs: nowMs()) ? $0 : nil }
        if f != partnerFocus {
            partnerFocus = f
            onPartnerFocus?(f)
        }
        if changed { onPartnerPresence?(info) }
        reportIdentity()
    }

    /// v0.8 send decision from the last presence read (see `Presence.reach`).
    public func partnerReach(connected: Bool) -> PartnerReach {
        Presence.reach(connected: connected, info: partnerPresence, nowMs: nowMs(), thresholdMs: presenceThresholdMs)
    }

    /// Fresh presence check (used right before a send so a partner who just quit is seen as offline).
    /// Returns nil when the check failed (the caller keeps the last known value).
    public func refreshPartnerPresence(timeout: TimeInterval = 1.5) async -> Bool? {
        let client = client, partner = config.role.partner, threshold = presenceThresholdMs
        if presenceStreamLive {
            // v0.25.1 (relay load): hosted, the presence stream already holds TA's latest write — no GET needed.
            let info = streamPresence(partner)
            apply(info)
            return Presence.isOnline(lastSeen: info?.lastSeen, now: nowMs(), thresholdMs: threshold)
        }
        let seen: PresenceInfo?? = await withTaskGroup(of: PresenceInfo??.self) { group in
            group.addTask {
                do { return .some(try await client.presence(partner)) }   // .some(nil) = never seen
                catch { return nil }                                        // nil = check failed
            }
            group.addTask { try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000)); return nil }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
        guard let value = seen else { return nil }
        apply(value)
        return Presence.isOnline(lastSeen: value?.lastSeen, now: nowMs(), thresholdMs: threshold)
    }

    /// v0.14.3 偷看: one GET of TA's presence right now (not waiting for the poll), applied like a poll result.
    /// `completion` runs on the main actor with TA's online state, or nil when the check failed / timed out (the
    /// last known `partnerPresence` stays). Read-only: nothing is written to the channel.
    public func refreshPartnerPresenceNow(timeout: TimeInterval = 2, completion: @escaping @MainActor (Bool?) -> Void) {
        Task { @MainActor [weak self] in
            let online = await self?.refreshPartnerPresence(timeout: timeout)
            completion(online)
        }
    }

    /// Clean sign-off before quitting or sleeping: blocks up to `timeout` so the write can finish.
    /// v0.17: also flushes my read cursor to `read/<seat>` when it is ahead of what was last shared (same time budget).
    public func signOffBlocking(timeout: TimeInterval = 1.5) {
        let client = client, role = config.role, dnd = dnd, identity = identity, app = appVersion, place = place
        let signOffLook = look.map { PresenceLook(outfit: $0.outfit) }   // the pose is not on TA's desk any more
        let cursor: Int64? = readThrottle.needsWrite(local: store.lastReadTs) ? store.lastReadTs : nil
        // v0.19: a final activity record (`at` = now, `activeAt` = the real last input, not bumped).
        let device = isHosted && hostedPushSeen != true ? nil : activityDevice
        let activity = device == nil ? nil : deviceThrottle.signOff(nowMs: nowMs(), idleSeconds: idleSeconds?())
        if let activity { deviceThrottle.written(activity) }
        signedOff = true   // prelaunch-A: nothing may heartbeat over the sign-off
        changeWriteTask?.cancel()
        changeWriteTask = nil
        cursorWriteTask?.cancel()   // the flush below replaces it
        cursorWriteTask = nil
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            async let off: Void = { try? await client.markOffline(role, dnd: dnd, identity: identity, app: app, place: place, look: signOffLook) }()
            async let act: Void = {
                if let device, let activity { try? await client.putDeviceActivity(role, device: device, record: activity, timeout: timeout) }
            }()
            if let cursor { _ = try? await client.advanceReadCursor(role, ts: cursor, device: identity?.device, timeout: timeout) }
            _ = await off
            _ = await act
            done.signal()
        }
        _ = done.wait(timeout: .now() + timeout)
    }

    /// After a sleep sign-off (`signOffBlocking`), on wake: heartbeat again. The sign-off ended the presence loop, so
    /// it is started afresh (heartbeat at once, my seat re-read for the clash check). Without a sign-off this is
    /// just `heartbeatNow()`.
    public func resumeAfterSignOff() {
        guard signedOff else { heartbeatNow(); return }
        signedOff = false
        guard !stopped, !tasks.isEmpty else { return }
        writes = PresenceWritePolicy(keepAlive: keepAliveInterval)   // v0.25.1: the sign-off wrote lastSeen 0: write at once
        presenceTask?.cancel()
        presenceTask = Task { [weak self] in await self?.presenceLoop() }
        scheduleCursorWrite()
    }

    /// Heartbeat immediately (after wake, or a change people see). v0.25.1: through the write policy, so a burst of
    /// changes is one write.
    public func heartbeatNow() {
        guard !signedOff else { return }   // prelaunch-A
        requestWrite(urgent: true)
    }

    /// Reads this pair's Firebase Realtime Database footprint on demand (avoids burning quota on polling).
    public func fetchCloudStorageStats() async throws -> FirebaseClient.CloudStorageStats {
        try await client.fetchStorageStats()
    }

    /// Removes reminder receipts (and nothing else) older than `days` that both seats have read
    /// (`FirebaseClient.pruneReceipts`). Local history is untouched.
    public func pruneCloudReceipts(olderThanDays days: Int) async throws -> FirebaseClient.ReceiptPruneResult {
        let cutoff = nowMs() - Int64(max(1, days)) * 86_400_000
        return try await client.pruneReceipts(olderThan: cutoff)
    }

    private func report(online: Bool) {
        guard online != partnerOnline else { return }
        partnerOnline = online
        onPartnerOnline?(online)
    }

    // MARK: Outbox

    /// The outbox is waiting between quick tries (a stream reconnection cuts it short).
    private var flushWaiting = false
    /// Failed tries of the message at the head of the outbox.
    private var headTries = 0

    private func retryOutboxNow() {
        guard flushWaiting else { return }
        flushTask?.cancel()
        flushTask = nil
        flushWaiting = false
        flush()
    }

    private func flush() {
        guard flushTask == nil, !stopped, !outbox.isEmpty else { return }
        flushGeneration += 1
        let generation = flushGeneration
        flushTask = Task { [weak self] in
            while let self, !Task.isCancelled, let next = self.outbox.first {
                do {
                    try await self.client.put(next)   // idempotent: same key on every retry
                    if self.outbox.first?.id == next.id { self.outbox.removeFirst() }
                    self.headTries = 0
                    self.persistOutbox()
                } catch {
                    if Task.isCancelled { break }
                    var status: Int?
                    if case .http(let code)? = error as? FirebaseError { status = code }
                    if OutboxPolicy.verdict(status: status, streamConnected: self.connectionState == .connected) == .park {
                        // The server refuses this very message for good: 「没发出去」, carry on with the rest.
                        NSLog("[lulu] send refused for good (HTTP %ld): a %@ message did not go out", status ?? 0, next.kind.rawValue)
                        self.markFailed(next, trouble: nil)
                        continue
                    }
                    self.headTries += 1
                    var throttled = false
                    if case .throttled? = error as? FirebaseError { throttled = true }
                    // v0.26: quick tries only; the relay holds us (too full) or they ran out → 「没发出去 · 重发」.
                    guard let wait = SendRetry.delay(afterFailedTries: self.headTries, throttled: throttled, base: self.sendRetryBase) else {
                        let trouble = self.linkTrouble(error, failures: self.headTries)
                        NSLog("[lulu] send: a %@ message did not go out after %ld tries (%@)", next.kind.rawValue, self.headTries, trouble.rawValue)
                        // The ones queued behind it waited through the same trouble: they did not go out either (else
                        // each would take its own ≈ 14 s, one after the other).
                        for m in self.outbox { self.markFailed(m, trouble: trouble) }
                        continue
                    }
                    self.flushWaiting = true
                    try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                    if self.flushGeneration == generation { self.flushWaiting = false }
                }
            }
            if let self, self.flushGeneration == generation { self.flushTask = nil }
        }
    }

    private func markFailed(_ m: Message, trouble: LinkTrouble?) {
        outbox.removeAll { $0.id == m.id }
        headTries = 0
        if !failedIds.contains(m.id) { failedIds.append(m.id) }
        persistOutbox()
        onSendFailed?(m, trouble)
        onUnsentChanged?()
    }

    /// 「重发」: a message of mine that did not go out is sent again as a NEW message (new ts and key — TA's stream only
    /// takes messages newer than what TA has seen); the old one leaves the record. nil = `id` is not a failed message.
    @discardableResult
    public func resend(_ id: String) -> Message? {
        guard !stopped, failedIds.contains(id), let old = history?.all().first(where: { $0.id == id }) else { return nil }
        failedIds.removeAll { $0 == id }
        history?.remove(ids: [id])
        persistOutbox()
        onUnsentChanged?()
        var m = old
        m.id = ""
        m.ts = Int64(Date().timeIntervalSince1970 * 1000)
        m.trip = Message.tripLocal   // no little world runs for a resend
        return send(m)
    }
}
