import Foundation

/// 自定义提醒 (PR #5; synced between my own devices since v0.30, docs/upgrade-compat.md §34 / §39): the user's own
/// reminders, by interval or at fixed local times every day.
///
/// This struct is the Mac's local cache under the defaults key `customReminders` (JSON, Swift `Date` = seconds since
/// 2001-01-01, the default `JSONEncoder` strategy). v0.29 builds decode it too: every field added since is optional.
/// The wire format (`CustomReminderRules`, shared with web/js/core/custom-reminders.js) uses Unix MILLISECONDS.
public struct CustomReminder: Codable, Equatable, Identifiable, Sendable {
    public enum Schedule: Codable, Equatable, Sendable {
        case interval(minutes: Int)
        case daily(minutes: [Int])

        public static let intervalRange = 1...10_080
        /// At most this many fixed times a day.
        public static let maxDailyTimes = 24

        /// "10:00, 12:00, 16:00" → minutes after midnight, sorted, without duplicates. Accepts `,` `，` `、` `;` `；`
        /// and spaces between times, `:` or `：`, one- or two-digit hours ("9:30"); empty fields (a trailing comma)
        /// are ignored. nil when a field is not a time, when there is none, or more than `maxDailyTimes`.
        public static func parseDailyTimes(_ text: String) -> [Int]? {
            let fields = text.components(separatedBy: CharacterSet(charactersIn: ",，、;；").union(.whitespacesAndNewlines))
                .filter { !$0.isEmpty }
            var times: Set<Int> = []
            for field in fields {
                guard let minute = parseTime(field) else { return nil }
                times.insert(minute)
            }
            guard !times.isEmpty, times.count <= maxDailyTimes else { return nil }
            return times.sorted()
        }

        /// "9:30" / "09:30" / "09：30" → 570.
        static func parseTime(_ field: String) -> Int? {
            let parts = field.replacingOccurrences(of: "：", with: ":").split(separator: ":", omittingEmptySubsequences: false)
            guard parts.count == 2, (1...2).contains(parts[0].count), parts[1].count == 2,
                  parts.allSatisfy({ $0.allSatisfy { $0.isASCII && $0.isNumber } }),
                  let h = Int(parts[0]), let m = Int(parts[1]), h < 24, m < 60 else { return nil }
            return h * 60 + m
        }
    }

    /// The bubble shows the title: at most this many characters.
    public static let titleLimit = 40
    /// At most this many reminders.
    public static let maxCount = 20
    /// An occurrence (or a 「等会儿」) missed by longer than this is skipped instead of shown late.
    public static let catchUp: TimeInterval = 7_200

    public let id: UUID
    public var title: String
    public var schedule: Schedule
    /// nil = paused. Since v0.30 the FIXED origin of the schedule (interval: anchor + k·N; daily: the times after it),
    /// set when the reminder is switched on or its schedule changes — every device computes the same instants.
    /// (v0.29 moved it forward on every bubble; an older build that does so after a downgrade only shifts the grid.)
    public var anchor: Date?
    /// v0.29 only (its 「等会儿」); still decoded so a downgrade keeps working, never set by v0.30 (the snooze lives in
    /// the run state, `CustomReminderRun`).
    public var snoozeUntil: Date?
    /// v0.30: last edit (last writer wins per reminder) and who made it. nil in v0.29 data (migrated: stamped now).
    public var updatedAt: Date?
    public var device: String?

    public init(id: UUID = UUID(), title: String, schedule: Schedule, anchor: Date?, updatedAt: Date? = nil, device: String? = nil) {
        self.id = id
        self.title = title
        self.schedule = schedule
        self.anchor = anchor
        self.updatedAt = updatedAt
        self.device = device
    }

    public var enabled: Bool { anchor != nil }
    /// The key on the wire: the lower-case UUID.
    public var wireId: String { id.uuidString.lowercased() }

    /// Edited in the UI: the anchor stays when it stays on with the same schedule, otherwise it restarts at `now`.
    public func edited(title: String, schedule: Schedule, enabled: Bool, at now: Date, device: String? = nil) -> Self {
        let keep = enabled && self.enabled && schedule == self.schedule
        return Self(id: id, title: title, schedule: schedule, anchor: enabled ? (keep ? anchor : now) : nil, updatedAt: now, device: device ?? self.device)
    }

    /// Same reminder ignoring who / when (did the user change anything?).
    public func sameContent(_ o: Self) -> Bool { id == o.id && title == o.title && schedule == o.schedule && anchor == o.anchor }
}

/// Per device, per reminder: the latest occurrence dealt with here (shown, done, skipped) and a pending 「等会儿」
/// (local key `customRemindersRun`, ms).
public struct CustomReminderRun: Codable, Equatable, Sendable {
    public struct Snooze: Codable, Equatable, Sendable {
        public var occ: Int64
        public var until: Int64
        public init(occ: Int64, until: Int64) { self.occ = occ; self.until = until }
    }
    public var handled: Int64
    public var snooze: Snooze?
    public init(handled: Int64 = 0, snooze: Snooze? = nil) { self.handled = handled; self.snooze = snooze }
}

/// The wire format and the rules (same names and semantics as web/js/core/custom-reminders.js; both are checked
/// against web/tests/vectors/custom-reminders.json). Times are Unix ms.
public enum CustomReminderRules {
    public static let wireVersion = 1
    public static let titleLimit = CustomReminder.titleLimit
    public static let maxCount = CustomReminder.maxCount
    public static let maxDailyTimes = CustomReminder.Schedule.maxDailyTimes
    public static let intervalMin = 1
    public static let intervalMax = 10_080
    public static let catchUpMs: Int64 = 7_200_000
    public static let snoozeMs: Int64 = 600_000
    public static let claimMs: Int64 = 300_000
    public static let renewMs: Int64 = 240_000
    public static let checkMs: Int64 = 60_000
    public static let tombstoneKeepMs: Int64 = 30 * 86_400_000
    /// 「正在用」: real input within this long (web/js/core/devices.js ACTIVE_WINDOW_MS).
    public static let activeWindowMs: Int64 = 180_000

    // MARK: Input

    /// Trimmed title, nil when empty or longer than `titleLimit` characters.
    public static func checkTitle(_ s: String) -> String? {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty || t.count > titleLimit ? nil : t
    }

    /// "45" / " 45 " / "+45" → 45; nil unless a whole number in 1…10080.
    public static func parseInterval(_ text: String) -> Int? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var digits = Substring(t)
        if digits.first == "+" { digits = digits.dropFirst() }
        guard (1...6).contains(digits.count), digits.allSatisfy({ $0.isASCII && $0.isNumber }), let n = Int(digits),
              (intervalMin...intervalMax).contains(n) else { return nil }
        return n
    }

    public static func parseDailyTimes(_ text: String) -> [Int]? { CustomReminder.Schedule.parseDailyTimes(text) }

    // MARK: Items

    public struct Reminder: Equatable, Sendable {
        public var id: String
        public var title: String
        public var schedule: CustomReminder.Schedule
        public var enabled: Bool
        public var anchor: Int64
        public var updatedAt: Int64
        public var device: String
        public init(id: String, title: String, schedule: CustomReminder.Schedule, enabled: Bool, anchor: Int64, updatedAt: Int64, device: String) {
            self.id = id; self.title = title; self.schedule = schedule; self.enabled = enabled
            self.anchor = anchor; self.updatedAt = updatedAt; self.device = device
        }
    }

    public enum Item: Equatable, Sendable {
        case reminder(Reminder)
        case tombstone(id: String, updatedAt: Int64, device: String)
        /// From a newer client (a schedule this version does not know): kept and written back verbatim, never fired.
        case unknown(id: String, raw: JSONValue, updatedAt: Int64, device: String)

        public var id: String {
            switch self { case .reminder(let r): return r.id; case .tombstone(let id, _, _), .unknown(let id, _, _, _): return id }
        }
        public var updatedAt: Int64 {
            switch self { case .reminder(let r): return r.updatedAt; case .tombstone(_, let u, _), .unknown(_, _, let u, _): return u }
        }
        public var device: String {
            switch self { case .reminder(let r): return r.device; case .tombstone(_, _, let d), .unknown(_, _, _, let d): return d }
        }
        public var reminder: Reminder? { if case .reminder(let r) = self { return r }; return nil }
        public var isTombstone: Bool { if case .tombstone = self { return true }; return false }
    }

    public static func isId(_ s: String) -> Bool {
        let u = Array(s.utf8)
        guard u.count == 36 else { return false }
        for (i, c) in u.enumerated() {
            if [8, 13, 18, 23].contains(i) { if c != 45 { return false } } else if !((48...57).contains(c) || (97...102).contains(c)) { return false }
        }
        return true
    }

    /// The local cache → its wire item (ids lower-case; a paused reminder's anchor is its updatedAt).
    public static func item(_ r: CustomReminder) -> Item {
        let updated = r.updatedAt.map(ms) ?? 0
        return .reminder(Reminder(id: r.wireId, title: r.title, schedule: r.schedule, enabled: r.enabled,
                                  anchor: r.anchor.map(ms) ?? updated, updatedAt: updated, device: r.device ?? ""))
    }

    /// A wire reminder → the local cache.
    public static func cache(_ r: Reminder) -> CustomReminder? {
        guard let uuid = UUID(uuidString: r.id) else { return nil }
        return CustomReminder(id: uuid, title: r.title, schedule: r.schedule, anchor: r.enabled ? date(r.anchor) : nil,
                              updatedAt: date(r.updatedAt), device: r.device)
    }

    public static func ms(_ d: Date) -> Int64 { Int64((d.timeIntervalSince1970 * 1000).rounded()) }
    public static func date(_ ms: Int64) -> Date { Date(timeIntervalSince1970: TimeInterval(ms) / 1000) }

    public static func encodeItem(_ item: Item) -> [String: Any] {
        switch item {
        case .tombstone(_, let updatedAt, let device):
            return ["v": wireVersion, "deleted": true, "updatedAt": updatedAt, "device": device]
        case .unknown(_, let raw, _, _):
            return (anyValue(raw) as? [String: Any]) ?? [:]
        case .reminder(let r):
            let schedule: [String: Any]
            switch r.schedule {
            case .interval(let m): schedule = ["kind": "interval", "minutes": m]
            case .daily(let m): schedule = ["kind": "daily", "times": m.map(EyeDrops.formatTime)]
            }
            return ["v": wireVersion, "title": r.title, "schedule": schedule, "enabled": r.enabled, "anchor": r.anchor,
                    "updatedAt": r.updatedAt, "device": r.device]
        }
    }

    /// Unix ms: a non-negative whole number (not a Bool) within 2^53.
    static func msValue(_ v: Any?) -> Int64? {
        guard let n = v as? NSNumber, !isBool(n) else { return nil }
        let d = n.doubleValue
        guard d.isFinite, d >= 0, d <= 9_007_199_254_740_991, d == d.rounded() else { return nil }
        return Int64(d)
    }

    static func isBool(_ n: NSNumber) -> Bool { CFGetTypeID(n) == CFBooleanGetTypeID() }

    private static func decodeSchedule(_ v: Any?) -> CustomReminder.Schedule? {
        guard let s = v as? [String: Any], let kind = s["kind"] as? String else { return nil }
        if kind == "interval" {
            guard let n = s["minutes"] as? NSNumber, !isBool(n), n.doubleValue == n.doubleValue.rounded(),
                  Double(intervalMin) <= n.doubleValue, n.doubleValue <= Double(intervalMax) else { return nil }
            return .interval(minutes: n.intValue)
        }
        if kind == "daily" {
            guard let times = s["times"] as? [Any] else { return nil }
            var set = Set<Int>()
            for t in times {
                guard let str = t as? String, str.utf8.count == 5, Array(str.utf8)[2] == 58,
                      let m = CustomReminder.Schedule.parseTime(str) else { continue }
                set.insert(m)
            }
            guard !set.isEmpty, set.count <= maxDailyTimes else { return nil }
            return .daily(minutes: set.sorted())
        }
        return nil
    }

    /// One stored leaf → item, or nil (not a UUID key, not an object, no title). Tolerant like the JS decoder.
    public static func decodeItem(key: String, value: Any?) -> Item? {
        let id = key.lowercased()
        guard isId(id), let v = value as? [String: Any] else { return nil }
        let updatedAt = msValue(v["updatedAt"]) ?? 0
        let device = (v["device"] as? String).map { utf16Prefix($0, 64) } ?? ""
        if (v["deleted"] as? NSNumber).map({ isBool($0) && $0.boolValue }) == true {
            return .tombstone(id: id, updatedAt: updatedAt, device: device)
        }
        let title = (v["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !title.isEmpty else { return nil }
        guard let schedule = decodeSchedule(v["schedule"]) else {
            return .unknown(id: id, raw: jsonValue(v), updatedAt: updatedAt, device: device)
        }
        let enabled = (v["enabled"] as? NSNumber).map { isBool($0) && $0.boolValue } ?? false
        return .reminder(Reminder(id: id, title: String(title.prefix(titleLimit)), schedule: schedule, enabled: enabled,
                                  anchor: msValue(v["anchor"]) ?? updatedAt, updatedAt: updatedAt, device: device))
    }

    /// `items` node → [id: item] (bad leaves skipped).
    public static func decodeItems(_ node: Any?) -> [String: Item] {
        guard let d = node as? [String: Any] else { return [:] }
        var out: [String: Item] = [:]
        for k in d.keys.sorted() { if let i = decodeItem(key: k, value: d[k]) { out[i.id] = i } }
        return out
    }

    /// Last writer wins: later updatedAt; a tie goes to the larger device id.
    public static func newer(_ a: Item?, than b: Item?) -> Bool {
        guard let b else { return true }
        guard let a else { return false }
        if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
        return a.device > b.device
    }

    static func sameLeaf(_ a: Item, _ b: Item) -> Bool {
        NSDictionary(dictionary: encodeItem(a)).isEqual(to: encodeItem(b))
    }

    public struct Merge: Equatable {
        public var items: [String: Item]
        public var upload: [String]
        public var changed: [String]
    }

    public static func mergeItems(local: [String: Item], remote: [String: Item]) -> Merge {
        var m = Merge(items: [:], upload: [], changed: [])
        for id in Set(local.keys).union(remote.keys).sorted() {
            let l = local[id], r = remote[id]
            if let l, r == nil || newer(l, than: r) {
                m.items[id] = l
                if r == nil || !sameLeaf(l, r!) { m.upload.append(id) }
            } else if let r {
                m.items[id] = r
                if l == nil || !sameLeaf(l!, r) { m.changed.append(id) }
            }
        }
        return m
    }

    public static func prunable(_ item: Item, now: Int64) -> Bool { item.isTombstone && now - item.updatedAt > tombstoneKeepMs }

    // MARK: Schedule

    private static func firing(_ r: Reminder?) -> Reminder? { r.flatMap { $0.enabled ? $0 : nil } }

    private static func instants(_ minutes: [Int], day: String, tz: TimeZone) -> [Int64] {
        guard let p = LocalClock.parseDay(day) else { return [] }
        return minutes.map { LocalClock.localToMs(year: p.year, month: p.month, day: p.day, hour: $0 / 60, minute: $0 % 60, tz: tz) }
    }

    /// The first occurrence strictly after `after` (nil: paused).
    public static func nextOccurrence(_ rem: Reminder?, after: Int64, tz: TimeZone) -> Int64? {
        guard let rem = firing(rem) else { return nil }
        switch rem.schedule {
        case .interval(let minutes):
            let p = Int64(minutes) * 60_000
            if after < rem.anchor + p { return rem.anchor + p }
            return rem.anchor + (floorDiv(after - rem.anchor, p) + 1) * p
        case .daily(let minutes):
            let start = max(after, rem.anchor)
            let day0 = LocalClock.dayString(start, tz: tz)
            for i in 0...2 {
                guard let day = LocalClock.addDays(day0, i) else { return nil }
                if let best = instants(minutes, day: day, tz: tz).filter({ $0 > start }).min() { return best }
            }
            return nil
        }
    }

    /// The latest occurrence at or before `now`, after the anchor (daily: over the last 2 days).
    public static func latestOccurrence(_ rem: Reminder?, now: Int64, tz: TimeZone) -> Int64? {
        guard let rem = firing(rem) else { return nil }
        switch rem.schedule {
        case .interval(let minutes):
            let p = Int64(minutes) * 60_000
            if now < rem.anchor + p { return nil }
            return rem.anchor + floorDiv(now - rem.anchor, p) * p
        case .daily(let minutes):
            let day0 = LocalClock.dayString(now, tz: tz)
            for i in stride(from: 0, through: -2, by: -1) {
                guard let day = LocalClock.addDays(day0, i) else { return nil }
                if let best = instants(minutes, day: day, tz: tz).filter({ $0 <= now && $0 > rem.anchor }).max() { return best }
            }
            return nil
        }
    }

    private static func floorDiv(_ a: Int64, _ b: Int64) -> Int64 { a >= 0 ? a / b : -((-a + b - 1) / b) }

    public enum Due: Equatable {
        case show(occ: Int64, snoozed: Bool)
        case skip(occ: Int64)
        /// nil = never (paused).
        case wait(wake: Int64?)
    }

    public static func due(_ rem: Reminder?, run: CustomReminderRun?, now: Int64, tz: TimeZone) -> Due {
        guard let rem = firing(rem) else { return .wait(wake: nil) }
        let handled = run?.handled ?? 0
        let latest = latestOccurrence(rem, now: now, tz: tz)
        if let s = run?.snooze, latest == nil || latest! <= s.occ {
            if now < s.until {
                let next = nextOccurrence(rem, after: now, tz: tz)
                return .wait(wake: next.map { min(s.until, $0) } ?? s.until)
            }
            if now - s.until <= catchUpMs { return .show(occ: s.occ, snoozed: true) }
            return .skip(occ: s.occ)
        }
        if let latest, latest > handled {
            return now - latest <= catchUpMs ? .show(occ: latest, snoozed: false) : .skip(occ: latest)
        }
        return .wait(wake: nextOccurrence(rem, after: now, tz: tz))
    }

    // MARK: The occurrence record

    public enum OccState: String, Sendable { case shown, done, snoozed }

    public struct Occ: Equatable, Sendable {
        public var occ: Int64
        public var state: OccState
        public var device: String
        public var at: Int64
        public var until: Int64?
        public init(occ: Int64, state: OccState, device: String, at: Int64, until: Int64? = nil) {
            self.occ = occ; self.state = state; self.device = device; self.at = at; self.until = state == .snoozed ? until : nil
        }
    }

    public static func occLeaf(_ o: Occ) -> [String: Any] {
        var d: [String: Any] = ["v": wireVersion, "occ": o.occ, "state": o.state.rawValue, "device": o.device, "at": o.at]
        if o.state == .snoozed { d["until"] = o.until ?? 0 }
        return d
    }

    public static func decodeOcc(_ v: Any?) -> Occ? {
        guard let d = v as? [String: Any], let occ = msValue(d["occ"]), let s = d["state"] as? String,
              let state = OccState(rawValue: s), let at = msValue(d["at"]) else { return nil }
        let until = msValue(d["until"])
        if state == .snoozed, until == nil { return nil }
        return Occ(occ: occ, state: state, device: (d["device"] as? String).map { utf16Prefix($0, 64) } ?? "", at: at, until: until)
    }

    public enum Claim: Equatable {
        case show
        case wait(wake: Int64)
        case done
        case snoozed(until: Int64)
        case superseded
    }

    /// `claimMs` / `checkMs`: only the e2e shortens them (`--custom-test-timing`).
    public static func claim(occ: Int64, leaf: Any?, me: String, now: Int64, inUse: Bool, synced: Bool,
                             claimMs: Int64 = claimMs, checkMs: Int64 = checkMs) -> Claim {
        guard synced else { return .show }
        let l = decodeOcc(leaf)
        if let l, l.occ > occ { return .superseded }
        if let l, l.occ == occ {
            if l.state == .done { return .done }
            if l.state == .snoozed, let u = l.until, u > now { return .snoozed(until: u) }
            if l.state == .shown, l.device != me, abs(now - l.at) < claimMs { return .wait(wake: l.at + claimMs) }
        }
        return inUse ? .show : .wait(wake: now + checkMs)
    }

    public enum Watch: Equatable {
        case keep, renew, done, taken, superseded
        case snoozed(until: Int64)
    }

    public static func watch(occ: Int64, leaf: Any?, me: String, now: Int64, claimedAt: Int64, activeAt: Int64,
                             renewMs: Int64 = renewMs) -> Watch {
        let l = decodeOcc(leaf)
        if let l, l.occ > occ { return .superseded }
        if let l, l.occ == occ {
            if l.state == .done { return .done }
            if l.state == .snoozed { return .snoozed(until: l.until ?? 0) }
            if l.device != me { return .taken }
        }
        let inUse = activeAt > 0 && now - activeAt <= activeWindowMs && activeAt <= now + claimMs
        return inUse && (now - claimedAt >= renewMs || l == nil || l!.occ != occ) ? .renew : .keep
    }

    // MARK: JSON helpers

    static func utf16Prefix(_ s: String, _ n: Int) -> String {
        s.utf16.count <= n ? s : String(decoding: Array(s.utf16.prefix(n)), as: UTF16.self)
    }

    /// JSONSerialization value → JSONValue (Bools kept apart from numbers).
    public static func jsonValue(_ v: Any?) -> JSONValue {
        switch v {
        case nil, is NSNull: return .null
        case let n as NSNumber:
            if isBool(n) { return .bool(n.boolValue) }
            let d = n.doubleValue
            return d == d.rounded() && abs(d) < 9.2e18 ? .int(n.int64Value) : .double(d)
        case let s as String: return .string(s)
        case let a as [Any]: return .array(a.map { jsonValue($0) })
        case let o as [String: Any]: return .object(o.mapValues { jsonValue($0) })
        default: return .null
        }
    }

    public static func anyValue(_ v: JSONValue) -> Any {
        switch v {
        case .null: return NSNull()
        case .bool(let b): return b
        case .int(let i): return i
        case .double(let d): return d
        case .string(let s): return s
        case .array(let a): return a.map(anyValue)
        case .object(let o): return o.mapValues(anyValue)
        }
    }
}

/// Local key `customRemindersSync` (v0.30): what the Mac knows about the synced list besides its live reminders.
/// `target` = the pair + seat it last merged with (a new one re-merges and uploads everything — that is also the
/// migration of v0.29 reminders); `tombstones` / `unknown` = deleted ids and items from newer clients (wire items,
/// kept so they are not resurrected / lost); `pendingOcc` = occurrence leaves (`done` / `snoozed`) still to write.
public struct CustomRemindersSyncState: Codable, Equatable, Sendable {
    public struct Tombstone: Codable, Equatable, Sendable {
        public var updatedAt: Int64
        public var device: String
        public init(updatedAt: Int64, device: String) { self.updatedAt = updatedAt; self.device = device }
    }
    public var target: String?
    public var tombstones: [String: Tombstone]
    public var unknown: [String: JSONValue]
    public var pendingOcc: [String: JSONValue]

    public init(target: String? = nil, tombstones: [String: Tombstone] = [:], unknown: [String: JSONValue] = [:], pendingOcc: [String: JSONValue] = [:]) {
        self.target = target; self.tombstones = tombstones; self.unknown = unknown; self.pendingOcc = pendingOcc
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        target = try? c.decodeIfPresent(String.self, forKey: .target)
        tombstones = (try? c.decodeIfPresent([String: Tombstone].self, forKey: .tombstones)) ?? [:]
        unknown = (try? c.decodeIfPresent([String: JSONValue].self, forKey: .unknown)) ?? [:]
        pendingOcc = (try? c.decodeIfPresent([String: JSONValue].self, forKey: .pendingOcc)) ?? [:]
    }

    /// The local copy as wire items: live reminders + tombstones + unknown.
    public func items(_ live: [CustomReminder]) -> [String: CustomReminderRules.Item] {
        var out: [String: CustomReminderRules.Item] = [:]
        for (id, t) in tombstones { out[id] = .tombstone(id: id, updatedAt: t.updatedAt, device: t.device) }
        for (id, raw) in unknown {
            if let i = CustomReminderRules.decodeItem(key: id, value: CustomReminderRules.anyValue(raw)) { out[id] = i }
        }
        for r in live { out[r.wireId] = CustomReminderRules.item(r) }
        return out
    }
}
