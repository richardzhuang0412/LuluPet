import Foundation

// 噜噜客厅: the pure rules of the shared room (docs/group-protocol.md §4) — who writes, how often, how receivers
// animate, where pets stand, the 开黑集合 choreography — and the group's local record. The app does the I/O
// (GroupChannel) and the drawing (LoungeWindow).

/// Per slot, the newest room sample wins (`at` of the writer's clock; late older samples are dropped).
public struct RoomBook: Equatable, Sendable {
    public private(set) var latest: [String: RoomPos] = [:]

    public init() {}

    /// True when `pos` is newer than what this slot had (and is now its position).
    @discardableResult
    public mutating func accept(slot: String, _ pos: RoomPos) -> Bool {
        if let old = latest[slot], old.at >= pos.at { return false }
        latest[slot] = pos
        return true
    }

    public mutating func remove(slot: String) { latest[slot] = nil }
}

/// What a receiver shows for one pet: a tween from where it currently shows the pet to the sample's (x, y) over `dur`
/// ms of the receiver's own clock (§4). After `dur`, `walk` / `drag` turn into `idle`; other actions stay.
public struct RoomMotion: Equatable, Sendable {
    public var fromX: Double
    public var fromY: Double
    public var target: RoomPos
    /// Receiver-clock seconds when the tween started.
    public var start: TimeInterval

    public init(fromX: Double, fromY: Double, target: RoomPos, start: TimeInterval) {
        self.fromX = fromX
        self.fromY = fromY
        self.target = target
        self.start = start
    }

    /// Standing still at `pos` (no tween).
    public static func at(_ pos: RoomPos, now: TimeInterval) -> RoomMotion {
        RoomMotion(fromX: pos.x, fromY: pos.y ?? 0, target: pos, start: now)
    }

    public var duration: TimeInterval { Double(target.dur ?? 0) / 1000 }

    public func progress(_ now: TimeInterval) -> Double {
        guard duration > 0 else { return 1 }
        return min(1, max(0, (now - start) / duration))
    }

    public func position(_ now: TimeInterval) -> (x: Double, y: Double) {
        let p = progress(now)
        return (fromX + (target.x - fromX) * p, fromY + ((target.y ?? 0) - fromY) * p)
    }

    public func isMoving(_ now: TimeInterval) -> Bool { progress(now) < 1 && (fromX != target.x || fromY != (target.y ?? 0)) }

    public func action(_ now: TimeInterval) -> String {
        if progress(now) >= 1, target.action == "walk" || target.action == "drag" { return "idle" }
        return target.action
    }

    /// The next tween for a new sample, starting from where the pet shows now.
    public func retarget(_ pos: RoomPos, now: TimeInterval) -> RoomMotion {
        let p = position(now)
        return RoomMotion(fromX: p.x, fromY: p.y, target: pos, start: now)
    }
}

/// The writer side of a drag: samples at most every 500 ms (≤ 2 Hz) with `action: "drag"`, `dur: 500`, plus one
/// final sample on drop (`action: "idle"`, `dur: 300`).
public struct DragThrottle: Sendable {
    public static let interval: TimeInterval = 0.5
    public static let sampleDur: Int64 = 500
    public static let dropDur: Int64 = 300

    private var lastSent: TimeInterval?
    private var lastX: Double?

    public init() {}

    /// A sample to send now, or nil (sent one less than 500 ms ago). `now` = monotonic seconds; `at` = wall ms.
    public mutating func offer(x: Double, y: Double, now: TimeInterval, at: Int64) -> RoomPos? {
        if let last = lastSent, now - last < Self.interval { return nil }
        let facing = Self.facing(from: lastX, to: x)
        lastSent = now
        lastX = x
        return RoomPos(x: RoomLayout.clampX(x), y: y > 0.001 ? min(1, y) : nil, facing: facing, action: "drag", at: at, dur: Self.sampleDur)
    }

    /// The final sample on drop (always sent).
    public mutating func drop(x: Double, at: Int64) -> RoomPos {
        let facing = Self.facing(from: lastX, to: x)
        lastSent = nil
        lastX = nil
        return RoomPos(x: RoomLayout.clampX(x), facing: facing, action: "idle", at: at, dur: Self.dropDur)
    }

    static func facing(from: Double?, to: Double) -> String { (from.map { to < $0 } ?? false) ? "l" : "r" }
}

/// Idle wandering (writer side): one sample per walk (target + `dur`); at most one walk every ~15 s on average;
/// only while this member's own room window is open.
public enum RoomWander {
    /// Floor units per second.
    public static let speed = 0.07
    public static let minGap: TimeInterval = 9
    public static let maxGap: TimeInterval = 21

    public static func nextGap<G: RandomNumberGenerator>(using rng: inout G) -> TimeInterval { Double.random(in: minGap...maxGap, using: &rng) }

    /// A walk from `x`: a target at least 0.12 away inside the floor, `dur` = distance / speed (1.5–8 s).
    public static func walk<G: RandomNumberGenerator>(from x: Double, at: Int64, using rng: inout G) -> RoomPos {
        var target = x
        for _ in 0..<8 {
            target = Double.random(in: RoomLayout.minX...RoomLayout.maxX, using: &rng)
            if abs(target - x) >= 0.12 { break }
        }
        return walk(from: x, to: target, at: at)
    }

    public static func walk(from x: Double, to target: Double, at: Int64) -> RoomPos {
        let t = RoomLayout.clampX(target)
        let ms = Int64((abs(t - x) / speed * 1000).rounded())
        return RoomPos(x: t, facing: t < x ? "l" : "r", action: "walk", at: at, dur: min(8000, max(1500, ms)))
    }
}

/// Where pets stand. x is 0…1 along the floor (room-size independent); the door is on the right.
public enum RoomLayout {
    public static let minX = 0.06
    public static let maxX = 0.86
    /// Entering members appear here (behind the door, right edge) and walk in.
    public static let doorX = 0.93

    public static func clampX(_ x: Double) -> Double { min(1, max(0, x.isFinite ? x : 0.5)) }

    /// Spots of m1…m8 for a member with no sample yet (relay/spec/group-room.json `homeX`): interleaved, so the first
    /// three or four members already stand apart. Every client uses this table, so every receiver picks the same.
    public static let homes: [Double] = [0.14, 0.46, 0.74, 0.3, 0.6, 0.22, 0.84, 0.38]

    public static func homeX(slot: String) -> Double { homes[GroupSlot.all.firstIndex(of: slot) ?? 0] }

    /// 开黑集合: the middle spot of the `index`-th of `count` members who answered 来了 (sorted by slot).
    public static func gatherX(index: Int, count: Int) -> Double {
        let spacing = min(0.2, 0.75 / Double(max(1, count)))
        return clampX(0.46 + (Double(index) - Double(count - 1) / 2) * spacing)
    }

    /// The wave of happy jumps: one pet after the other from left to right, 0.25 s apart. Returns slot → delay (s).
    public static func waveDelays(_ xs: [String: Double], step: TimeInterval = 0.25) -> [String: TimeInterval] {
        let order = xs.sorted { $0.value == $1.value ? $0.key < $1.key : $0.value < $1.value }.map(\.key)
        return Dictionary(uniqueKeysWithValues: order.enumerated().map { ($0.element, Double($0.offset) * step) })
    }

    /// Speech bubbles of pets standing close must not cover each other: oldest first, a bubble that would overlap one
    /// already placed rises above it (`gap` points), so the newer words sit higher. Boxes are (minX, maxX, bottom,
    /// height) with y up, oldest first; returns each box's lift. The web runs the same rule (lounge/view.js `stackBubbles`).
    public static func bubbleLifts(_ boxes: [(minX: Double, maxX: Double, bottom: Double, height: Double)], gap: Double = 3) -> [Double] {
        var placed: [(minX: Double, maxX: Double, bottom: Double, top: Double)] = []
        var lifts: [Double] = []
        for b in boxes {
            var y = b.bottom
            var moved = true
            while moved {
                moved = false
                for o in placed where b.minX < o.maxX && o.minX < b.maxX && y < o.top + gap && o.bottom < y + b.height + gap {
                    y = o.top + gap
                    moved = true
                }
            }
            placed.append((b.minX, b.maxX, y, y + b.height))
            lifts.append(y - b.bottom)
        }
        return lifts
    }

    /// S / M / L window: width × stage height, pet height (points).
    public enum Size: String, Codable, Sendable, CaseIterable {
        case s = "S", m = "M", l = "L"

        public var width: Double { [.s: 360, .m: 520, .l: 720][self]! }
        public var stageHeight: Double { [.s: 120, .m: 170, .l: 220][self]! }
        public var petHeight: Double { [.s: 56, .m: 84, .l: 110][self]! }
    }
}

/// Which of a member's devices writes presence and positions (one device per member; docs/group-protocol.md §4b,
/// cases in relay/spec/group-room.json — the web and Windows clients run the same rule):
/// - the holder (the device of the slot's last heartbeat) keeps the slot while it is in use: its sealed `activeAt`
///   (last keyboard / mouse input, as of its last heartbeat) is at most a minute old;
/// - otherwise a device that is in use itself and had input at least 2 s later takes over;
/// - a desktop client (Mac, Windows: device ids not starting with `web-`) takes over from a web tab that is not in use
///   even when idle itself (as in pairs, the computer at home is the default writer);
/// - the person dragging their pet on a device takes over at once (`GroupChannel.moveRoom(takeOver:)`);
/// - nobody writes before the first presence snapshot (the caller's job).
/// "In use" on both sides keeps two devices from taking the slot from each other in turns.
public enum GroupSeat {
    /// Another device must have had input at least this much later to take over.
    public static let slackMs: Int64 = 2000
    /// A device counts as in use while its last input is at most this old.
    public static let inUseMs: Int64 = 60_000

    public static func isDesktop(_ device: String) -> Bool { !WebClient.isWebDevice(device) }

    public static func shouldWrite(slotPresence p: GroupPresence?, myDevice: String, myActiveAt: Int64, now: Int64) -> Bool {
        guard let p, let d = p.device, d != myDevice, p.isOnline(now: now) else { return true }
        guard let theirs = p.activeAt else { return true }
        if now - theirs <= inUseMs { return false }
        if isDesktop(myDevice) && !isDesktop(d) { return true }
        return now - myActiveAt <= inUseMs && myActiveAt > theirs + slackMs
    }
}

/// The emote bar (relay/spec/group-room.json `emotes`): the action token on the wire, the bubble shown over the
/// sender's pet in every room, and the button's label.
public enum RoomEmote {
    public static let all: [(emote: String, emoji: String, label: String)] = [
        ("happy", "🎉", "开心"), ("wave", "👋", "打招呼"), ("react", "😆", "哈哈"), ("quiet", "🤫", "嘘"), ("sleep", "💤", "困了"),
    ]

    public static func emoji(_ emote: String) -> String { all.first { $0.emote == emote }?.emoji ?? "✨" }
}

/// How a member's status shows in the room (§4a): 勿扰 > 专注 > away. Away = online, not me, and the last input
/// (`activeAt`) more than 10 minutes ago.
public enum RoomStatus {
    public static let awayMs: Int64 = 600_000

    public static func isAway(activeAt: Int64?, now: Int64) -> Bool { activeAt.map { now - $0 > awayMs } ?? false }
}

/// 开黑集合 state from the record: the newest gather that has not expired and the answers to it (latest per slot).
public struct GatherState: Equatable, Sendable {
    public var gather: GroupMessage
    public var answers: [String: GroupMessage.GatherAnswer]

    public var until: Int64 { gather.until ?? (gather.ts + GroupMessage.gatherMs) }

    public func isActive(now: Int64) -> Bool { now < until }

    /// Slots that answered 来了 (the caller counts as 来了), sorted.
    public var comingSlots: [String] {
        var s = Set(answers.filter { $0.value == .in }.map(\.key))
        s.insert(gather.from)
        return s.sorted { (GroupSlot.all.firstIndex(of: $0) ?? 9) < (GroupSlot.all.firstIndex(of: $1) ?? 9) }
    }

    /// From messages in timestamp order: the newest unexpired gather and its replies.
    public static func current(_ messages: [GroupMessage], now: Int64) -> GatherState? {
        guard let g = messages.last(where: { $0.kind == .gather }) else { return nil }
        var state = GatherState(gather: g, answers: [:])
        guard state.isActive(now: now) else { return nil }
        for m in messages where m.kind == .gatherReply && m.of == g.id && m.ts >= g.ts {
            if let a = m.answer { state.answers[m.from] = a }
        }
        return state
    }
}

/// How a member is shown in the log: a message whose claim key differs from the slot's current holder is from a
/// former member (grey, with its own nick).
public enum GroupSender {
    public static func isFormer(_ m: GroupMessage, members: [String: GroupMember]) -> Bool {
        guard let k = m.k else { return true }
        return members[m.from]?.k != k
    }
}

/// One line of the group log (the record shown in the 客厅), or nil for messages that are not listed (emote, replies
/// are folded into the gather line by the UI).
public enum GroupLogLine {
    public static func text(_ m: GroupMessage, members: [String: GroupMember], stickerLabel: (String) -> String?) -> String? {
        let at = m.to.flatMap { members[$0]?.nick }.map { "@\($0) " } ?? ""
        switch m.kind {
        case .text: return at + (m.text ?? "")
        case .sticker: return at + (m.stickerId.flatMap(stickerLabel).map { "[表情] \($0)" } ?? "[表情]")
        case .poke: return m.to.flatMap { members[$0]?.nick }.map { "戳了戳 \($0)" } ?? "戳了戳大家"
        case .gather: return "喊大家开黑！🎮"
        case .gatherReply:
            switch m.answer {
            case .in: return "来了 ✓"
            case .later: return "等我 5 分钟"
            case .out: return "这次不了"
            case nil: return nil
            }
        case .join: return "加入了群"
        case .leave: return "退出了这个群"
        case .rename: return "把群名改成了「\(m.name ?? "")」"
        case .recode: return "换了新群码，这个群要关了"
        case .emote, .unknown: return nil
        }
    }
}

/// The desktop pet's cue for the 客厅 while the room is closed: someone @-mentions me, or starts 开黑集合. Not during
/// 勿扰 / 专注 / a fullscreen app (as the pill: only the pill lights up then).
public enum GroupCue {
    public static let maxChars = 28

    public static func allowed(dnd: Bool, focus: Bool, fullscreen: Bool, loungeOpen: Bool) -> Bool {
        !dnd && !focus && !fullscreen && !loungeOpen
    }

    /// 「小王 @了你：今晚来吗」 / 「小王 @了你：[表情] 送你花」 / 「小王 戳了戳你 👉」; nil for other kinds.
    public static func atMe(_ m: GroupMessage, stickerLabel: (String) -> String?) -> String? {
        let body: String
        switch m.kind {
        case .text: body = " @了你：" + (m.text ?? "")
        case .sticker: body = " @了你：" + (m.stickerId.flatMap(stickerLabel).map { "[表情] \($0)" } ?? "[表情]")
        case .poke: body = " 戳了戳你 👉"
        default: return nil
        }
        return clip(m.nick + body)
    }

    public static func gather(nick: String) -> String { clip("\(nick)喊大家开黑！🎮") }

    static func clip(_ s: String) -> String { s.count > maxChars ? String(s.prefix(maxChars - 1)) + "…" : s }
}

/// The group's own record: `<profile dir>/groups/<routingId>/history.jsonl` (one `GroupMessage` per line), separate
/// from the pair's `history.jsonl`.
public final class GroupHistoryStore: @unchecked Sendable {
    public let fileURL: URL
    private let lock = NSLock()
    private var loaded: [GroupMessage]?
    private var ids = Set<String>()

    public static func directory(profile: String?, routingId: String) -> URL {
        HistoryStore.defaultDirectory(profile: profile).appendingPathComponent("groups", isDirectory: true)
            .appendingPathComponent(routingId, isDirectory: true)
    }

    public init(directory: URL) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        fileURL = directory.appendingPathComponent("history.jsonl")
    }

    private func load() -> [GroupMessage] {
        if let loaded { return loaded }
        var out: [GroupMessage] = []
        if let data = try? Data(contentsOf: fileURL) {
            for line in data.split(separator: UInt8(ascii: "\n")) {
                if let m = try? JSONDecoder().decode(GroupMessage.self, from: Data(line)), !ids.contains(m.id) {
                    ids.insert(m.id)
                    out.append(m)
                }
            }
        }
        out.sort { $0.ts == $1.ts ? $0.id < $1.id : $0.ts < $1.ts }
        loaded = out
        return out
    }

    /// Every message, oldest first.
    public func all() -> [GroupMessage] { lock.lock(); defer { lock.unlock() }; return load() }

    public var newestTs: Int64? { all().last?.ts }

    /// Adds the messages not seen yet; returns those (in timestamp order).
    @discardableResult
    public func merge(_ messages: [GroupMessage]) -> [GroupMessage] {
        lock.lock(); defer { lock.unlock() }
        var all = load()
        var fresh: [GroupMessage] = []
        for m in messages where !ids.contains(m.id) {
            ids.insert(m.id)
            fresh.append(m)
        }
        guard !fresh.isEmpty else { return [] }
        var lines = Data()
        for m in fresh { if let d = try? JSONEncoder().encode(m) { lines.append(d); lines.append(UInt8(ascii: "\n")) } }
        if !FileManager.default.fileExists(atPath: fileURL.path) {
            FileManager.default.createFile(atPath: fileURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        if let h = try? FileHandle(forWritingTo: fileURL) {
            h.seekToEndOfFile()
            h.write(lines)
            try? h.close()
        }
        all.append(contentsOf: fresh)
        all.sort { $0.ts == $1.ts ? $0.id < $1.id : $0.ts < $1.ts }
        loaded = all
        return fresh.sorted { $0.ts < $1.ts }
    }

    /// Takes messages out of the record (a failed send that is sent again as a new message). Rewrites the file.
    public func remove(ids gone: Set<String>) {
        lock.lock(); defer { lock.unlock() }
        let all = load()
        let kept = all.filter { !gone.contains($0.id) }
        guard kept.count != all.count else { return }
        var lines = Data()
        for m in kept { if let d = try? JSONEncoder().encode(m) { lines.append(d); lines.append(UInt8(ascii: "\n")) } }
        try? lines.write(to: fileURL, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        ids.subtract(gone)
        loaded = kept
    }

    // MARK: Unsent (my own messages that have not reached the server yet), `unsent.json` next to the record

    private var unsentURL: URL { fileURL.deletingLastPathComponent().appendingPathComponent("unsent.json") }
    private var unsentIds: Set<String>?

    /// Ids of my messages not confirmed by the server. Kept across restarts: a send cut off by quitting shows as 「没发出去」.
    public var unsent: Set<String> {
        lock.lock(); defer { lock.unlock() }
        return loadUnsent()
    }

    private func loadUnsent() -> Set<String> {
        if let u = unsentIds { return u }
        let u = (try? Data(contentsOf: unsentURL)).flatMap { try? JSONDecoder().decode([String].self, from: $0) }.map(Set.init) ?? []
        unsentIds = u
        return u
    }

    public func markUnsent(_ id: String) { updateUnsent { $0.insert(id) } }

    /// Sent after all (the PUT succeeded, or the server's stream echoed it). Returns the ids that were unsent.
    @discardableResult
    public func clearUnsent(_ ids: Set<String>) -> Set<String> {
        var hit: Set<String> = []
        updateUnsent { u in hit = u.intersection(ids); u.subtract(ids) }
        return hit
    }

    private func updateUnsent(_ change: (inout Set<String>) -> Void) {
        lock.lock(); defer { lock.unlock() }
        var u = loadUnsent()
        let before = u
        change(&u)
        guard u != before else { return }
        unsentIds = u
        try? FileManager.default.createDirectory(at: unsentURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let d = try? JSONEncoder().encode(u.sorted()) { try? d.write(to: unsentURL, options: .atomic) }
    }

    /// 「删除我们群的数据」 / leaving with 「也删掉本机记录」.
    public func deleteAll() {
        lock.lock(); defer { lock.unlock() }
        try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent())
        loaded = []
        ids = []
        unsentIds = []
    }
}
