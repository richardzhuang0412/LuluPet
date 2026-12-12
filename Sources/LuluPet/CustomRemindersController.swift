import AppKit
import LuluCore
import LuluSync

/// 自定义提醒 (PR #5; v0.30 synced between my own devices, docs/upgrade-compat.md §39). The rules are LuluCore
/// `CustomReminderRules` (shared with web/js/core/custom-reminders.js); this class runs them on the Mac:
/// - local cache `customReminders` (live reminders, Swift `Date`s), `customRemindersRun` (per reminder: the latest
///   occurrence handled here, a pending 等会儿) and `customRemindersSync` (tombstones, items from newer clients, the
///   sync target, occurrence writes still pending);
/// - paired (not solo): the list is merged with `/pairs/{code}/tools/{seat}/reminders/items` (last writer wins per
///   reminder; the first merge with a pair uploads the local reminders = the migration of v0.29 data) at launch, every
///   30 min, on wake, when the settings sheet opens and right after every edit;
/// - one device shows an occurrence: before a bubble it reads `occ/{id}` and `claim()`s it (only while this Mac is in
///   use: input within 5 min and the pet on screen); while the bubble is up it re-reads the record every minute
///   (`watch()`) and closes the bubble when another device finished / snoozed / took it. 完成了 / 等会儿 write it.
/// - energy: no timer of its own — one wall-clock `HousekeepingTask.customReminders` deadline (`fill`).
@MainActor
final class CustomRemindersController {
    struct Environment {
        var pet: () -> PetWindow?
        /// Pet off screen (hidden / full screen): bubbles wait.
        var blocked: () -> Bool
        var showBubble: (BubbleItem) -> Void
        /// Takes the custom-reminder bubble with this title off screen if it is the one showing.
        var closeBubble: (String) -> Void
        /// The current config; nil = nothing to sync with (placeholder demo config).
        var config: () -> AppConfig?
        var deviceId: String
        var needsArm: () -> Void
    }

    private typealias R = CustomReminderRules
    static let header = "⏰ 自定义提醒"

    /// The settings sheet redraws.
    var onChange: (() -> Void)?
    /// `--demo-snooze-delay S` (test only).
    var testSnoozeDelay: TimeInterval?

    private let env: Environment
    private let store: PersonalToolsStore
    private(set) var reminders: [CustomReminder]
    private var syncData: CustomRemindersSyncState
    private var run: [String: CustomReminderRun]

    private var sync: CustomRemindersSync?
    private var syncKey: String?
    enum Status { case solo, unknown, ok, failed }
    private(set) var status: Status = .solo

    private struct Presented { var occ: Int64; var claimedAt: Int64; var serial: Int; var title: String; var nextWatch: Int64 }
    private var presented: [String: Presented] = [:]
    /// Another device holds this occurrence: look again then.
    private var hold: [String: (occ: Int64, until: Int64)] = [:]
    private var serial = 0

    private var planWake: Int64?
    private var nextRefresh: TimeInterval = 0
    private var retryAt: TimeInterval?
    private var failures = 0
    private var stepping = false
    private var stepAgain = false
    private var observers: [NSObjectProtocol] = []

    private var nowMs: Int64 { R.ms(Date()) }
    /// `--custom-test-timing` (e2e only): claim 20 s, renew 16 s, check 4 s instead of 5 min / 4 min / 60 s.
    private static let testTiming = CommandLine.arguments.contains("--custom-test-timing")
    private let claimMs: Int64 = testTiming ? 20_000 : R.claimMs
    private let renewMs: Int64 = testTiming ? 16_000 : R.renewMs
    private let checkMs: Int64 = testTiming ? 4_000 : R.checkMs
    private var wall: TimeInterval { Date().timeIntervalSince1970 }
    private var tz: TimeZone { TimeZone.current }
    private var me: String { env.deviceId }

    init(store: PersonalToolsStore, env: Environment) {
        self.store = store
        self.env = env
        reminders = store.customReminders
        syncData = store.customRemindersSync
        run = store.customRemindersRun
        // v0.29 reminders have no updatedAt: stamped once, so they take part in last-writer-wins (and get uploaded).
        var stamped = false
        let now = Date()
        for i in reminders.indices where reminders[i].updatedAt == nil {
            reminders[i].updatedAt = now
            reminders[i].device = env.deviceId
            reminders[i].snoozeUntil = nil
            stamped = true
        }
        if stamped { store.customReminders = reminders }
    }

    var synced: Bool { sync != nil }

    func start() {
        observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.refreshSoon(reason: "wake") }
        })
        if let demo = Self.demoArg() {
            let parts = demo.split(separator: ",", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
            if let title = parts.first.flatMap(R.checkTitle), let minutes = parts.count > 1 ? R.parseInterval(parts[1]) : nil,
               !reminders.contains(where: { $0.title == title }) {
                NSLog("[lulu] custom: demo reminder \"%@\" every %ld min", title, minutes)
                apply(reminders + [CustomReminder(title: title, schedule: .interval(minutes: minutes), anchor: Date())])
                return
            }
        }
        step(reason: "launch")
    }

    private static func demoArg() -> String? {
        let a = CommandLine.arguments
        return a.firstIndex(of: "--demo-custom-reminder").flatMap { $0 + 1 < a.count ? a[$0 + 1] : nil }
    }

    // MARK: Housekeeping

    func fill(_ d: inout HousekeepingDeadlines) {
        var due: [TimeInterval] = []
        if !env.blocked(), env.pet() != nil {
            if let w = planWake { due.append(TimeInterval(w) / 1000) }
            if sync != nil { due += presented.values.map { TimeInterval($0.nextWatch) / 1000 } }
        }
        if sync != nil { due.append(nextRefresh) }
        if let r = retryAt { due.append(r) }
        d.customReminders = due.min()
    }

    func run(_ task: HousekeepingTask) {
        guard task == .customReminders else { return }
        step(reason: "timer")
    }

    /// Hide / full screen ended: a reminder that came due meanwhile is looked at now.
    func unblocked() { step(reason: "unblocked") }

    /// The settings sheet came on screen: the list fresh from the server.
    func refreshFromSettings() { refreshSoon(reason: "settings") }

    private func refreshSoon(reason: String) {
        nextRefresh = 0
        step(reason: reason)
    }

    // MARK: Step

    private func step(reason: String) {
        if stepping { stepAgain = true; return }
        stepping = true
        Task { @MainActor in
            await self.stepBody()
            self.stepping = false
            if self.stepAgain { self.stepAgain = false; self.step(reason: "again") }
        }
    }

    private func stepBody() async {
        updateSyncTarget()
        if let sync {
            if !syncData.pendingOcc.isEmpty, (retryAt ?? 0) <= wall { await flushOcc(sync) }
            if nextRefresh <= wall { await refresh(sync) }
            await watchPresented(sync)
        }
        await fire()
        planWake = computeWake()
        env.needsArm()
    }

    /// Every reminder that is due (and not up already) is skipped, held for another device, or shown.
    private func fire() async {
        guard !env.blocked(), env.pet() != nil else { return }
        for r in reminders {
            let id = r.wireId
            guard presented[id] == nil, let item = R.item(r).reminder else { continue }
            let now = nowMs
            switch R.due(item, run: run[id], now: now, tz: tz) {
            case .wait: continue
            case .skip(let occ):
                setRun(id) { $0.handled = max($0.handled, occ); $0.snooze = nil }
                NSLog("[lulu] custom: skip %@ occ %lld (missed by more than 2 h)", id, occ)
            case .show(let occ, _):
                if let h = hold[id], h.occ == occ, h.until > now { continue }
                var decision = R.Claim.show
                var online = false
                if let sync {
                    do {
                        let leaf = try await sync.getOcc(id)
                        online = true
                        let idle = PersonalToolsController.idleSeconds()
                        decision = R.claim(occ: occ, leaf: leaf, me: me, now: nowMs, inUse: idle < EyeDrops.activeIdleS && !env.blocked(), synced: true,
                                           claimMs: claimMs, checkMs: checkMs)
                    } catch {
                        NSLog("[lulu] custom: occ read failed, showing here (%@)", String(describing: error))
                    }
                }
                // The list may have changed while we waited for the network.
                guard let current = reminders.first(where: { $0.wireId == id }), current.anchor == r.anchor, current.schedule == r.schedule,
                      presented[id] == nil, !env.blocked(), env.pet() != nil else { continue }
                switch decision {
                case .show:
                    hold[id] = nil
                    present(current, occ: occ)
                    if online, let sync { putOcc(sync, id, R.Occ(occ: occ, state: .shown, device: me, at: nowMs), pending: false) }
                case .wait(let w):
                    hold[id] = (occ, w)
                    NSLog("[lulu] custom: wait %@ (%@)", id, w - nowMs > checkMs ? "another device shows it" : "not in use")
                case .done, .superseded:
                    setRun(id) { $0.handled = max($0.handled, occ); $0.snooze = nil }
                    NSLog("[lulu] custom: skip %@ (%@-elsewhere)", id, decision == .done ? "done" : "superseded")
                case .snoozed(let u):
                    setRun(id) { $0.handled = max($0.handled, occ); $0.snooze = .init(occ: occ, until: u) }
                    NSLog("[lulu] custom: wait %@ (snoozed-elsewhere)", id)
                }
            }
        }
    }

    private func computeWake() -> Int64? {
        let now = nowMs
        var wakes: [Int64] = []
        for r in reminders {
            let id = r.wireId
            guard presented[id] == nil, let item = R.item(r).reminder else { continue }
            switch R.due(item, run: run[id], now: now, tz: tz) {
            case .wait(let w): if let w { wakes.append(w) }
            case .skip: wakes.append(now + 1000)
            case .show(let occ, _):
                if let h = hold[id], h.occ == occ, h.until > now { wakes.append(h.until) } else { wakes.append(now + 1000) }
            }
        }
        return wakes.min()
    }

    private func setRun(_ id: String, _ change: (inout CustomReminderRun) -> Void) {
        var r = run[id] ?? CustomReminderRun()
        change(&r)
        run[id] = r
        store.customRemindersRun = run
    }

    // MARK: The bubble

    private func present(_ r: CustomReminder, occ: Int64) {
        let id = r.wireId
        serial += 1
        let s = serial
        let now = nowMs
        presented[id] = Presented(occ: occ, claimedAt: now, serial: s, title: r.title, nextWatch: now + checkMs)
        setRun(id) { $0.handled = max($0.handled, occ); $0.snooze = nil }
        NSLog("[lulu] custom: shown %@ occ %lld", id, occ)
        env.showBubble(BubbleItem(
            header: Self.header, content: .text(r.title), message: nil,
            buttons: [BubbleButton(title: "完成了", action: { [weak self] in self?.finish(id, serial: s, snooze: false) }),
                      BubbleButton(title: "等会儿", action: { [weak self] in self?.finish(id, serial: s, snooze: true) })],
            onClose: { [weak self] in self?.finish(id, serial: s, snooze: false) },
            onShown: { [weak self] in
                // Queued behind another bubble and closed elsewhere meanwhile: take it away again.
                guard let self, self.presented[id]?.serial != s else { return }
                DispatchQueue.main.async { self.env.closeBubble(r.title) }
            }))
    }

    /// 完成了 / closing the bubble (done) or 等会儿 (ask again in 10 min); written for my other devices.
    private func finish(_ id: String, serial s: Int, snooze: Bool) {
        guard let p = presented[id], p.serial == s else { return }
        presented[id] = nil
        let now = nowMs
        let leaf: R.Occ
        if snooze {
            let until = now + (testSnoozeDelay.map { Int64($0 * 1000) } ?? R.snoozeMs)
            setRun(id) { $0.snooze = .init(occ: p.occ, until: until) }
            leaf = R.Occ(occ: p.occ, state: .snoozed, device: me, at: now, until: until)
        } else {
            leaf = R.Occ(occ: p.occ, state: .done, device: me, at: now)
        }
        NSLog("[lulu] custom: %@ %@", snooze ? "snoozed" : "done", id)
        if let sync { putOcc(sync, id, leaf, pending: true) }
        step(reason: snooze ? "snoozed" : "done")
    }

    private func close(_ id: String, _ reason: String) {
        guard let p = presented.removeValue(forKey: id) else { return }
        NSLog("[lulu] custom: closed %@ (%@-elsewhere)", id, reason)
        env.closeBubble(p.title)
    }

    /// While a bubble is up: did another of my devices finish, snooze or take it?
    private func watchPresented(_ sync: CustomRemindersSync) async {
        for (id, p) in presented where p.nextWatch <= nowMs {
            let leaf: Any?
            do { leaf = try await sync.getOcc(id) } catch {
                presented[id]?.nextWatch = nowMs + checkMs
                continue
            }
            guard let cur = presented[id], cur.serial == p.serial else { continue }
            let now = nowMs
            let activeAt = now - Int64(PersonalToolsController.idleSeconds() * 1000)
            presented[id]?.nextWatch = now + checkMs
            switch R.watch(occ: cur.occ, leaf: leaf, me: me, now: now, claimedAt: cur.claimedAt, activeAt: activeAt, renewMs: renewMs) {
            case .keep: break
            case .renew:
                presented[id]?.claimedAt = now
                putOcc(sync, id, R.Occ(occ: cur.occ, state: .shown, device: me, at: now), pending: false)
            case .done: close(id, "done")
            case .taken: close(id, "taken")
            case .superseded: close(id, "superseded")
            case .snoozed(let u):
                setRun(id) { $0.snooze = .init(occ: cur.occ, until: u) }
                close(id, "snoozed")
            }
        }
    }

    // MARK: Sync

    private func updateSyncTarget() {
        guard let cfg = env.config(), cfg.effectiveMode != .solo, cfg.isComplete else {
            if syncKey != nil { NSLog("[lulu] custom: local only (solo)") }
            sync = nil
            syncKey = nil
            status = .solo
            return
        }
        let key = "\(cfg.effectiveServer.rawValue)|\(cfg.normalizedDatabaseURL)|\(cfg.pairCode)|\(cfg.role.rawValue)"
        guard key != syncKey else { return }
        syncKey = key
        sync = CustomRemindersSync(client: FirebaseClient.forConfig(cfg, defaults: store.defaults), seat: cfg.role)
        status = .unknown
        nextRefresh = 0
        if syncData.target != key {
            // Another pair / seat (or the first sync at all): occurrence writes for the old one are dropped; the list
            // is merged into the new one and uploaded where it wins.
            syncData.pendingOcc = [:]
            store.customRemindersSync = syncData
        }
    }

    /// Occurrence writes: a claim is fire-and-forget (a stale one is worthless); done / snoozed are queued until written.
    private func putOcc(_ sync: CustomRemindersSync, _ id: String, _ occ: R.Occ, pending: Bool) {
        let leaf = R.occLeaf(occ)
        if pending {
            syncData.pendingOcc[id] = R.jsonValue(leaf)
            store.customRemindersSync = syncData
        }
        Task { @MainActor in
            do {
                try await sync.putOcc(id, leaf)
                if pending, let cur = self.syncData.pendingOcc[id], cur == R.jsonValue(leaf) {
                    self.syncData.pendingOcc[id] = nil
                    self.store.customRemindersSync = self.syncData
                }
            } catch {
                NSLog("[lulu] custom: sync failed (occ %@: %@)", id, String(describing: error))
                if pending { self.scheduleRetry() }
            }
        }
    }

    private func flushOcc(_ sync: CustomRemindersSync) async {
        var failed = false
        for (id, leaf) in syncData.pendingOcc {
            guard let body = R.anyValue(leaf) as? [String: Any] else { syncData.pendingOcc[id] = nil; continue }
            do {
                try await sync.putOcc(id, body)
                if syncData.pendingOcc[id] == leaf { syncData.pendingOcc[id] = nil }
            } catch { failed = true }
        }
        store.customRemindersSync = syncData
        if failed { scheduleRetry() } else { failures = 0; retryAt = nil }
    }

    private func scheduleRetry() {
        failures += 1
        retryAt = wall + min(300, 30 * pow(2, Double(min(failures, 4) - 1)))
        status = .failed
        env.needsArm()
    }

    /// GET the list, merge per reminder (tombstones included), upload what wins here, adopt what wins there.
    private func refresh(_ sync: CustomRemindersSync) async {
        nextRefresh = wall + 1800
        do {
            var remote = R.decodeItems(try await sync.getAll().items)
            let now = nowMs
            var local = syncData.items(reminders)
            // Old tombstones go (on both sides), so they cannot come back from the other one.
            for (id, item) in local.merging(remote, uniquingKeysWith: { R.newer($0, than: $1) ? $0 : $1 }) where R.prunable(item, now: now) {
                try await sync.deleteItem(id)
                local[id] = nil
                remote[id] = nil
                syncData.tombstones[id] = nil
            }
            // Re-read the local copy: the user may have edited while we waited.
            local = syncData.items(reminders).filter { !R.prunable($0.value, now: now) }
            let m = R.mergeItems(local: local, remote: remote)
            for id in m.upload { if let i = m.items[id] { try await sync.putItem(id, R.encodeItem(i)) } }
            adopt(m)
            syncData.target = syncKey
            store.customRemindersSync = syncData
            status = .ok
            if failures > 0, syncData.pendingOcc.isEmpty { failures = 0; retryAt = nil }
            NSLog("[lulu] custom: synced %ld reminder(s) (%ld up, %ld down)", reminders.count, m.upload.count, m.changed.count)
        } catch {
            status = .failed
            NSLog("[lulu] custom: sync failed (%@)", String(describing: error))
            scheduleRetry()
            nextRefresh = retryAt ?? (wall + 60)
        }
        onChange?()
    }

    /// The merged list becomes the local copy (live reminders sorted like on every device: by anchor, then id).
    private func adopt(_ m: R.Merge) {
        guard !m.changed.isEmpty else { return }
        let before = Dictionary(uniqueKeysWithValues: reminders.map { ($0.wireId, $0) })
        var live: [(R.Reminder, CustomReminder)] = []
        syncData.tombstones = [:]
        syncData.unknown = [:]
        for (id, item) in m.items {
            switch item {
            case .reminder(let w):
                // Mine (unchanged) stays as is (keeps its exact Date); a changed one comes from the wire.
                let cache = m.changed.contains(id) ? R.cache(w) : before[id]
                if let cache { live.append((w, cache)) }
            case .tombstone(_, let u, let d): syncData.tombstones[id] = .init(updatedAt: u, device: d)
            case .unknown(_, let raw, _, _): syncData.unknown[id] = raw
            }
        }
        live.sort { $0.0.anchor != $1.0.anchor ? $0.0.anchor < $1.0.anchor : $0.0.id < $1.0.id }
        reminders = live.map(\.1)
        store.customReminders = reminders
        for id in m.changed {
            let now = reminders.first { $0.wireId == id }
            if before[id]?.anchor != now?.anchor || before[id]?.schedule != now?.schedule { setRun(id) { $0.snooze = nil }; hold[id] = nil }
            if now == nil || now?.enabled == false { close(id, "deleted") }
        }
        for id in run.keys where !reminders.contains(where: { $0.wireId == id }) { run[id] = nil }
        store.customRemindersRun = run
        NSLog("[lulu] custom: %ld change(s) from my other devices", m.changed.count)
    }

    // MARK: Editing (the settings sheet)

    /// The sheet's new list: changed reminders are stamped (now, this Mac), removed ones become tombstones; uploaded at once.
    func apply(_ new: [CustomReminder]) {
        let now = Date()
        let old = Dictionary(uniqueKeysWithValues: reminders.map { ($0.wireId, $0) })
        var list = new
        for i in list.indices {
            if let o = old[list[i].wireId], o.sameContent(list[i]) { continue }
            list[i].updatedAt = now
            list[i].device = me
            list[i].snoozeUntil = nil
            let id = list[i].wireId
            if old[id]?.anchor != list[i].anchor || old[id]?.schedule != list[i].schedule {
                setRun(id) { $0.snooze = nil }
                hold[id] = nil
                if let p = presented.removeValue(forKey: id) { env.closeBubble(p.title) }   // the old schedule's bubble goes
            }
        }
        let ids = Set(list.map(\.wireId))
        for id in old.keys where !ids.contains(id) {
            syncData.tombstones[id] = .init(updatedAt: R.ms(now), device: me)
            run[id] = nil
            if presented[id] != nil { close(id, "deleted") }
        }
        guard list != reminders || !old.keys.allSatisfy(ids.contains) else { return }
        reminders = list
        store.customReminders = list
        store.customRemindersSync = syncData
        store.customRemindersRun = run
        onChange?()
        refreshSoon(reason: "edit")
    }

    /// The sheet's note.
    var syncLine: String {
        switch status {
        case .solo: return "solo"
        case .ok: return "ok"
        case .failed: return "failed"
        case .unknown: return "unknown"
        }
    }
}
