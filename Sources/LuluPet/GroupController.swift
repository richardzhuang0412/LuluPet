import AppKit
import LuluCore
import LuluSync

/// 噜噜客厅 on the Mac (groups P1): owns the group's `GroupChannel`, the 客厅 window (`LoungeWindow`) and its pill, the
/// room choreography (my pet: drag ≤ 2 Hz + final sample, idle wandering one sample per walk; everyone's pets:
/// tweens with `dur`, walk in / out, status poses, 开黑集合), the group record and the Settings 「群」 page model.
/// Independent of the pair: the desktop pet stays the pair's; a person keeps their pair AND one group.
@MainActor
final class GroupController {
    struct Env {
        var store: ConfigStore
        var profile: String?
        var sprites: SpriteCatalog
        var stickers: StickerCatalog
        var appVersion: () -> String?
        /// 勿扰 / 专注 now (only the pill lights up for a 集合 then; also published in presence).
        var dnd: () -> DNDStatus?
        var focus: () -> FocusStatus?
        var fullscreen: () -> Bool
        var idleSeconds: () -> TimeInterval
        var menuChanged: () -> Void
        /// A small notice from my desktop pet (「小王 @了你：…」 / 「小王喊大家开黑！」, 「去客厅」 opens the room); nil hides
        /// it. Returns whether it showed (no pet / pet hidden → false).
        var petCue: (String?) -> Bool = { _ in false }
    }

    let env: Env
    private(set) var channel: GroupChannel?
    private(set) var config: GroupConfig?
    private var lounge: LoungeWindow?
    private let pill = LoungePill()
    private(set) var loungeState: LoungeState = .closed
    enum LoungeState: String { case closed, open, collapsed }

    /// Settings 「群」 page.
    private(set) lazy var settings = GroupSettingsModel(controller: self)

    // Scene
    private struct PetState {
        var motion: RoomMotion
        var gate = PlayGate()
        var leaving = false
        var character: PetCharacter = .lulu
        var outfit = ""
        var restKey = ""
    }
    private var scene: [String: PetState] = [:]
    private var ticker: Timer?
    private var drag = DragThrottle()
    private var dragging = false
    private var wanderTimer: Timer?
    private var housekeeping: Timer?
    private var unread = 0
    private var lastLine: String?
    private var atMe = false
    private var gatherSeen: String?
    private var lastComing: [String] = []
    private var rng = SystemRandomNumberGenerator()
    private var uptime: TimeInterval { ProcessInfo.processInfo.systemUptime }
    private var nowMs: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    static let sizeKey = "groupLoungeSize"
    /// Hooks only (`idle <seconds>`): pretend the last input was this long ago (seat hand-over tests).
    var idleOverride: TimeInterval?

    init(env: Env) {
        self.env = env
        pill.onOpen = { [weak self] in self?.openLounge() }
    }

    var inGroup: Bool { config != nil }
    var groupName: String { config?.name.flatMap { $0.isEmpty ? nil : $0 } ?? "噜噜客厅" }

    // MARK: Lifecycle

    func start() {
        config = GroupConfig.load(env.store.defaults)
        if let c = config, c.isComplete { startChannel(c) }
        housekeeping = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick5s() }
        }
        GroupHooks.start(self)
    }

    func signOff() { channel?.signOffBlocking() }

    /// Mac sleep: sign off (the streams end with it); wake: start again.
    func sleep() { channel?.signOffBlocking() }

    func wake() {
        guard let c = config, c.isComplete, channel?.isRunning != true, channel?.isHalted != true else { return }
        startChannel(c)
    }

    private func historyStore(_ c: GroupConfig) -> GroupHistoryStore? {
        c.keys.map { GroupHistoryStore(directory: GroupHistoryStore.directory(profile: env.profile, routingId: $0.routingId)) }
    }

    private func startChannel(_ c: GroupConfig) {
        channel?.stop()
        guard let client = GroupClient.forConfig(c, defaults: env.store.defaults), let history = historyStore(c) else { return }
        let ch = GroupChannel(config: c, client: client, history: history, device: env.store.deviceId)
        ch.appVersion = env.appVersion()
        ch.idleSeconds = { [weak self] in self?.idleOverride ?? self?.env.idleSeconds() ?? 0 }
        if let s = DemoHooks.groupHeartbeat { ch.heartbeatInterval = s }
        ch.onChange = { [weak self] in self?.channelChanged() }
        ch.onRoom = { [weak self] slot, pos in self?.roomSample(slot, pos) }
        ch.onMessages = { [weak self] msgs, live in self?.received(msgs, live: live) }
        // a message of mine that did not go out (or went out after all): the record says so (「没发出去 · 重发」)
        ch.onSendFailed = { [weak self, weak ch] m, trouble in
            guard let self, let ch else { return }
            // v0.26: once per session (shared with the pair) the helper under the line (hosted: 自建数据库 → 怎么建)
            if self.unsentHelper == nil, m.kind != .emote, OnceGate.unsentHelper.take() {
                let h = UnsentHelp.line(trouble, hosted: ch.config.server == .hosted)
                self.unsentHelper = (m.id, UnsentHelpLine(text: h.text, link: h.link))
            }
            self.refreshLog(); self.updatePill()
        }
        ch.onUnsentChanged = { [weak self] in self?.refreshLog() }
        if DemoHooks.groupControl != nil { ch.sendRetryBase = 0.1 }   // test runs: a failed send shows within ~1 s
        channel = ch
        channelStartedAt = uptime
        membersSig = ""
        publishStatus()
        ch.start()
        NSLog("[lulu] group: started (server=%@ slot=%@ code=%@)", c.server.rawValue, c.slot, Redact.groupCode(c.code))
        refreshLog()
        env.menuChanged()
    }

    /// A new config (created / joined / re-coded); nil = left.
    func adopt(_ c: GroupConfig?) {
        channel?.stop()
        channel = nil
        config = c
        GroupConfig.save(c, env.store.defaults)
        scene.keys.forEach { lounge?.removePet($0) }
        scene = [:]
        gatherSeen = nil
        if let c { startChannel(c) } else { closeLounge() }
        settings.refresh()
        env.menuChanged()
    }

    private func channelChanged() {
        guard let ch = channel else { return }
        if let name = ch.meta?.name, config?.name != name {
            config?.name = name
            if let config { GroupConfig.save(config, env.store.defaults) }
        }
        lounge?.model.status = channelStatus
        updateTitle()   // v0.26: 「· 中转太挤了，等它空出来」 follows the connection
        // The member list arrived / changed: record lines written before it (a new member's 「加入了群」 came before
        // the members were read again) get their colour now instead of the grey of a former member.
        let sig = ch.members.values.map { "\($0.slot)/\($0.k)/\($0.nick)/\($0.color)" }.sorted().joined(separator: ",")
        if sig != membersSig { membersSig = sig; refreshLog() }
        syncScene()
        settings.refresh()
        updatePill()
    }
    private var membersSig = ""

    private func tick5s() {
        publishStatus()
        guard channel != nil else { return }
        syncScene()   // online = lastSeen within 120 s: members time out without any event
        updateGather()
        updatePill()
        housekeep()
    }

    static let housekeptKey = "groupHousekeptAt"
    private var channelStartedAt: TimeInterval = 0
    private var cleaning = false
    /// Messages cleaned by `housekeep` (tests).
    private(set) var housekept = -1

    /// Own Firebase has no server-side housekeeping (the relay deletes messages older than a year itself): whoever is
    /// online cleans them, at most once a day per device, a minute after the group started (group-protocol §7). The
    /// documented `groups` rules let any member delete messages (docs/firebase-setup.md).
    func housekeep(force: Bool = false) {
        guard let ch = channel, ch.config.server == .firebase, ch.state == .connected, !cleaning else { return }
        let d = env.store.defaults
        let now = Date().timeIntervalSince1970
        guard force || (uptime - channelStartedAt > 60 && now - d.double(forKey: Self.housekeptKey) > 86_400) else { return }
        cleaning = true
        let client = ch.client, before = nowMs - 365 * 86_400_000
        Task { @MainActor [weak self] in
            defer { self?.cleaning = false }
            guard let n = try? await client.deleteMessages(before: before) else { return }
            d.set(now, forKey: Self.housekeptKey)
            self?.housekept = n
            if n > 0 { NSLog("[lulu] group: cleaned %ld messages older than a year (own Firebase)", n) }
        }
    }

    private func publishStatus() {
        guard let ch = channel else { return }
        var s = GroupChannel.Status()
        s.dnd = env.dnd()
        s.focus = env.focus()
        s.outfit = config?.profile.outfit
        s.pose = s.dnd != nil ? .dnd : s.focus != nil ? .focus : .idle
        s.roomOpen = loungeState == .open
        ch.setStatus(s)
    }

    // MARK: Lounge window

    var loungeWindow: LoungeWindow? { lounge }
    var pillWindow: LoungePill { pill }

    /// The red line under the record: closed / removed (deleted) / a problem people must fix.
    private var channelStatus: String? {
        switch channel?.state {
        case .closed?: return "这个群换了新群码，问问朋友要新码"
        case .removed(let r)?: return r
        case .problem(let p)?: return p
        default: return nil
        }
    }

    private func makeLounge() -> LoungeWindow {
        if let lounge { return lounge }
        let w = LoungeWindow()
        let m = w.model
        m.status = channelStatus   // a 客厅 opened after the group closed / went away says so too
        m.size = RoomLayout.Size(rawValue: env.store.defaults.string(forKey: Self.sizeKey) ?? "") ?? .m
        m.stickers = ContentPolicy.groupStickers(env.stickers.stickers)   // groups never show intimate stickers
        m.stickerURL = { [weak self] id in self?.env.stickers.url(for: id) }
        m.onGather = { [weak self] in self?.gather() }
        m.onAnswer = { [weak self] a in self?.answerGather(a) }
        m.onSize = { [weak self] s in self?.setSize(s) }
        m.onCollapse = { [weak self] in self?.collapseLounge() }
        m.onClose = { [weak self] in self?.closeLounge() }
        m.onSend = { [weak self] t in self?.sendText(t, to: self?.lounge?.model.to) }
        m.onSticker = { [weak self] id in self?.sendSticker(id, to: self?.lounge?.model.to) }
        m.onPoke = { [weak self] in self?.sendPoke(to: self?.lounge?.model.to) }
        m.onEmote = { [weak self] e in self?.emote(e) }
        m.onResend = { [weak self] id in self?.resend(id) }
        w.relayout()
        if let screen = NSScreen.main?.visibleFrame {
            w.setFrameTopLeftPoint(NSPoint(x: screen.midX - w.frame.width / 2, y: screen.minY + w.frame.height + 140))
        }
        lounge = w
        return w
    }

    func openLounge() {
        guard inGroup else { return }
        let w = makeLounge()
        pill.orderOut(nil)
        loungeState = .open
        unread = 0
        atMe = false
        _ = env.petCue(nil)   // the pet's 「去客厅」 notice has done its job
        w.relayout()
        w.orderFrontRegardless()
        rebuildScene()
        refreshLog()
        updateGather()
        publishStatus()
        scheduleWander()
        if let ts = channel?.history.newestTs { channel?.markRead(ts) }
        DemoHooks.log("lounge", "state=open frame=\(DemoHooks.fmt(w.frame))")
    }

    func collapseLounge() {
        guard inGroup else { return }
        if let w = lounge {
            pill.setFrameTopLeftPoint(NSPoint(x: w.frame.minX, y: w.frame.maxY))
            w.orderOut(nil)
        } else if let screen = NSScreen.main?.visibleFrame {
            pill.setFrameTopLeftPoint(NSPoint(x: screen.maxX - 260, y: screen.minY + 80))
        }
        loungeState = .collapsed
        stopTicker()
        wanderTimer?.invalidate()
        updatePill()
        pill.orderFrontRegardless()
        publishStatus()
        DemoHooks.log("lounge", "state=collapsed")
    }

    func closeLounge() {
        lounge?.orderOut(nil)
        pill.orderOut(nil)
        loungeState = .closed
        stopTicker()
        wanderTimer?.invalidate()
        publishStatus()
    }

    func setSize(_ s: RoomLayout.Size) {
        guard let w = lounge else { return }
        w.model.size = s
        env.store.defaults.set(s.rawValue, forKey: Self.sizeKey)
        w.relayout()
        for slot in scene.keys { restyle(slot, force: true) }
        layoutPets()
    }

    private func updatePill() {
        guard inGroup else { pill.orderOut(nil); return }
        let n = channel?.onlineSlots().count ?? 0
        let t = NSMutableAttributedString(string: "🏠 客厅 · \(n) 人在", attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .medium), .foregroundColor: NSColor(hex: "#3b2f25")])
        if unread > 0 || atMe {
            t.append(NSAttributedString(string: "  ●", attributes: [.foregroundColor: NSColor(hex: "#ff5d5d"), .font: NSFont.systemFont(ofSize: 11)]))
        }
        if let l = lastLine {
            t.append(NSAttributedString(string: "  " + l, attributes: [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: NSColor(hex: "#8a7a6a")]))
        }
        pill.set(text: t)
    }

    /// The 客厅 may pop up by itself (开黑集合) unless 勿扰 / 专注 / a fullscreen app (then only the pill lights up).
    private var mayPopUp: Bool { env.dnd() == nil && env.focus() == nil && !env.fullscreen() }

    // MARK: Scene

    private var visible: Bool { loungeState == .open && lounge != nil }

    /// Which pets are in the room: online members, and mine while my 客厅 is open.
    private func presentSlots() -> Set<String> {
        guard let ch = channel else { return [] }
        var s = Set(ch.onlineSlots())
        if ch.members[ch.mySlot] != nil || config != nil { s.insert(ch.mySlot) }
        return s.filter { ch.members[$0] != nil || $0 == ch.mySlot }
    }

    private func targetPos(_ slot: String) -> RoomPos {
        channel?.book.latest[slot] ?? RoomPos(x: RoomLayout.homeX(slot: slot), facing: "l", action: "idle", at: 0)
    }

    /// Brings the pet set in line with who is here (walk in from the door / walk out).
    private func syncScene() {
        guard visible, let w = lounge else { return }
        let want = presentSlots()
        let now = uptime
        for slot in want where scene[slot] == nil || scene[slot]?.leaving == true {
            let target = targetPos(slot)
            let entering = scene[slot] == nil && slot != channel?.mySlot
            var st = scene[slot] ?? PetState(motion: .at(target, now: now))
            st.leaving = false
            if entering {
                let walk = RoomWander.walk(from: RoomLayout.doorX, to: target.x, at: target.at)
                st.motion = RoomMotion(fromX: RoomLayout.doorX, fromY: 0, target: RoomPos(x: walk.x, facing: "l", action: "walk", at: target.at, dur: walk.dur), start: now)
                DemoHooks.log("group-enter", "slot=\(slot)")
            } else if scene[slot] != nil {
                st.motion = st.motion.retarget(target, now: now)
            }
            scene[slot] = st
            _ = w.pet(slot)
            restyle(slot, force: true)
        }
        for (slot, st) in scene where !want.contains(slot) && !st.leaving {
            var s = st
            s.leaving = true
            let x = s.motion.position(now).x
            s.motion = s.motion.retarget(RoomWander.walk(from: x, to: RoomLayout.doorX, at: nowMs), now: now)
            scene[slot] = s
            DemoHooks.log("group-leave", "slot=\(slot)")
        }
        for slot in scene.keys { restyle(slot, force: false) }
        updatePlate()
        updateTitle()
        startTicker()
    }

    private func rebuildScene() {
        guard let w = lounge else { return }
        for slot in scene.keys { w.removePet(slot) }
        scene = [:]
        let now = uptime
        for slot in presentSlots() {
            scene[slot] = PetState(motion: .at(targetPos(slot), now: now))
            let v = w.pet(slot)
            if slot == channel?.mySlot { wireMine(v) }
            restyle(slot, force: true)
        }
        updatePlate()
        updateTitle()
        layoutPets()
        startTicker()
    }

    private func wireMine(_ v: LoungePetView) {
        v.isMine = true
        v.onDrag = { [weak self] p in self?.dragMine(to: p) }
        v.onDrop = { [weak self] p in self?.dropMine(at: p) }
        v.onTap = { [weak self] in self?.toggleEmoteBar() }
    }

    private func updatePlate() {
        guard let ch = channel, let w = lounge else { return }
        let here = presentSlots()
        w.stage.plate = ch.members.values.filter { !here.contains($0.slot) }.sorted { $0.slot < $1.slot }.map { ($0.nick, $0.color) }
    }

    private func updateTitle() {
        guard let w = lounge, let ch = channel else { return }
        w.model.title = "🏠 " + groupName
        w.model.who = "\(presentSlots().count) 人在 · 共 \(ch.members.count) 人"
            + (ch.state == .offline ? " · " + (ch.trouble ?? .unreachable).loungeNote : "")   // v0.26: the real reason
        w.model.recipients = ch.members.values.filter { $0.slot != ch.mySlot }.sorted { $0.slot < $1.slot }.map { .init(id: $0.slot, nick: $0.nick) }
    }

    /// The look and rest pose of a pet from its member record and presence (the member's own character + outfit;
    /// 勿扰 / 专注 = the quiet still; away = sleep / frozen idle).
    private func restyle(_ slot: String, force: Bool) {
        guard let ch = channel, let w = lounge, var st = scene[slot], let v = w.pets[slot] else { return }
        let m = ch.members[slot]
        let p = ch.presence[slot]
        let mine = slot == ch.mySlot
        let character = m?.character ?? config?.profile.character ?? .lulu
        let role = Role(rawValue: character.rawValue) ?? .lulu
        let available = env.sprites.outfits(for: role)
        let wanted = (mine ? config?.profile.outfit : nil) ?? p?.info.outfit ?? m?.outfit
        let outfit = wanted.flatMap { available.contains($0) ? $0 : nil } ?? env.sprites.preferredOutfit(for: role) ?? "classic"
        let now = nowMs
        let dnd = mine ? env.dnd() : p?.info.dnd.flatMap { $0.isActive(nowMs: now) ? $0 : nil }
        let focus = mine ? env.focus() : p?.info.focus.flatMap { $0.isActive(nowMs: now) ? $0 : nil }
        let away = !mine && RoomStatus.isAway(activeAt: p?.activeAt, now: now)
        let badge = dnd.map { DNDMood(rawValue: $0.mood)?.emoji ?? "🔕" } ?? (focus != nil ? "📖" : away ? "💤" : nil)
        let rest = dnd != nil ? "quiet" : focus != nil ? "focus" : away ? "sleep" : "idle"
        let coming = currentGather().map { $0.comingSlots.contains(slot) } ?? false
        v.setNick((m?.nick ?? config?.profile.nick ?? "?") + (mine ? "（我）" : ""), color: m?.color ?? config?.profile.color ?? 0, mark: coming ? " ✓" : "")
        v.setBadge(badge)
        let key = "\(character.rawValue)/\(outfit)/\(rest)/\(w.model.size.rawValue)"
        let lookChanged = st.character != character || st.outfit != outfit
        st.character = character
        st.outfit = outfit
        if lookChanged || force {
            var core = [Action.idle, .happy, .quiet, .react, .sleep].compactMap { env.sprites.exactClip(role, outfit: outfit, action: $0) }
            if let f = roomClip(role, outfit, "focus") { core.append(f) }
            SpritePlayer.retain(core, owner: v)
            if let idle = env.sprites.clip(role, outfit: outfit, action: .idle) {
                v.sprite.pointScale = CGFloat(w.model.size.petHeight) / max(1, idle.size.height)
            }
        }
        if st.restKey != key || lookChanged || force {
            st.restKey = key
            scene[slot] = st
            if !v.sprite.isPlayingOneShot && !st.gate.isPending { showRest(slot) }
        } else {
            scene[slot] = st
        }
    }

    private var namedCache: [String: [NamedClip]] = [:]

    private func named(_ role: Role, _ outfit: String) -> [NamedClip] {
        let key = "\(role.rawValue)/\(outfit)"
        if let c = namedCache[key] { return c }
        let c = env.sprites.namedClips(role, outfit: outfit, list: .clips)
        namedCache[key] = c
        return c
    }

    /// The clip of a room action in the member's own outfit (docs/group-protocol.md §4a; web: ui/lounge/clips.js).
    /// `focus` has no fallback: without a reading clip the rest pose is the quiet still.
    private func roomClip(_ role: Role, _ outfit: String, _ action: String) -> SpriteClip? {
        let s = env.sprites
        func exact(_ a: Action) -> SpriteClip? { s.exactClip(role, outfit: outfit, action: a) }
        let idle = s.clip(role, outfit: outfit, action: .idle)
        switch action {
        case "idle", "walk": return idle
        case "drag", "react": return exact(.react) ?? idle
        case "wave": return named(role, outfit).first { $0.name.contains("wave") }?.clip ?? exact(.react) ?? exact(.happy) ?? idle
        case "quiet", "dnd": return exact(.quiet) ?? idle
        case "sleep": return exact(.sleep) ?? exact(.quiet) ?? idle
        case "focus": return named(role, outfit).first { ToolClips.pool(.focus, for: role).contains($0.name) }?.clip
        default: return exact(.happy) ?? exact(.react) ?? idle   // happy, jump, unknown tokens
        }
    }

    /// The rest pose (§4a): 勿扰 = quiet still; 专注 = reading loop, else quiet still; away = sleep loop, else quiet still.
    private func showRest(_ slot: String) {
        guard let w = lounge, let st = scene[slot], let v = w.pets[slot], let role = Role(rawValue: st.character.rawValue) else { return }
        let rest = st.restKey.split(separator: "/").dropFirst(2).first.map(String.init) ?? "idle"
        let quiet = env.sprites.exactClip(role, outfit: st.outfit, action: .quiet) ?? env.sprites.clip(role, outfit: st.outfit, action: .idle)
        switch rest {
        case "quiet":
            if let q = quiet { v.sprite.idle(q, still: true) }
        case "focus":
            if let f = roomClip(role, st.outfit, "focus") { v.sprite.idle(f) } else if let q = quiet { v.sprite.idle(q, still: true) }
        case "sleep":
            if let s = env.sprites.exactClip(role, outfit: st.outfit, action: .sleep) { v.sprite.idle(s) } else if let q = quiet { v.sprite.idle(q, still: true) }
        default:
            if let i = env.sprites.clip(role, outfit: st.outfit, action: .idle) { v.sprite.idle(i) }
        }
        v.needsLayout = true
    }

    /// A one-shot clip of the pet's own outfit for a room action (§4a), then back to its rest pose.
    func playOnce(_ slot: String, _ action: String, after delay: TimeInterval = 0) {
        guard visible else { return }
        if delay > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in self?.playOnce(slot, action) }
            return
        }
        guard let w = lounge, var st = scene[slot], let v = w.pets[slot], let role = Role(rawValue: st.character.rawValue) else { return }
        guard let clip = roomClip(role, st.outfit, action) ?? roomClip(role, st.outfit, "happy") else { return }
        let token = st.gate.wait()
        scene[slot] = st
        DemoHooks.log("group-play", "slot=\(slot) action=\(action)")
        SpritePlayer.prefetch(clip, owner: v) { [weak self, weak v] in
            guard let self, let v, var s = self.scene[slot], s.gate.claim(token) else { return }
            self.scene[slot] = s
            _ = s
            v.sprite.play(clip, loop: false) { [weak self] in
                guard let self, var s2 = self.scene[slot] else { return }
                s2.gate.supersede()
                self.scene[slot] = s2
                self.showRest(slot)
            }
        }
    }

    // MARK: Ticker (tweens)

    private func startTicker() {
        guard visible, ticker == nil else { return }
        let t = Timer(timeInterval: 1.0 / 30, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.layoutPets() } }
        RunLoop.main.add(t, forMode: .common)
        ticker = t
    }

    private func stopTicker() {
        ticker?.invalidate()
        ticker = nil
    }

    private func layoutPets() {
        guard let w = lounge, visible else { stopTicker(); return }
        let now = uptime
        var moving = false
        for (slot, st) in scene {
            let p = st.motion.position(now)
            let isMoving = st.motion.isMoving(now)
            moving = moving || isMoving
            let walking = isMoving && st.motion.target.action == "walk"
            let bob: CGFloat = walking ? CGFloat(abs(sin(now * 9))) * 5 : 0
            w.place(slot, x: p.x, y: p.y, bob: bob)
            if st.leaving && !isMoving {
                if let v = w.pets[slot] { SpritePlayer.retain([], owner: v) }   // its frames may be released
                w.removePet(slot)
                scene[slot] = nil
            }
        }
        w.unstackPills()
        w.unstackBubbles()
        if !moving && !dragging && !scene.values.contains(where: { $0.leaving }) && !scene.keys.contains(where: { w.hasBubble($0) }) { stopTicker() }
    }

    /// The displayed x of a slot's pet (tests: positions must converge on every instance).
    func shownX(_ slot: String) -> Double? { scene[slot].map { $0.motion.position(uptime).x } }

    // MARK: Room samples

    private func roomSample(_ slot: String, _ pos: RoomPos) {
        DemoHooks.log("group-room", "slot=\(slot) x=\(String(format: "%.3f", pos.x)) action=\(pos.action) dur=\(pos.dur ?? 0)")
        guard visible, var st = scene[slot], !(slot == channel?.mySlot && dragging) else { return }
        st.motion = st.motion.retarget(pos, now: uptime)
        scene[slot] = st
        if ["happy", "wave", "react", "quiet", "sleep"].contains(pos.action) { playOnce(slot, pos.action) }
        startTicker()
    }

    /// My pet's new position (local tween at once; the sample goes out through the channel).
    private func moveMine(_ pos: RoomPos, takeOver: Bool = false) {
        guard let ch = channel else { return }
        if var st = scene[ch.mySlot] {
            st.motion = st.motion.retarget(pos, now: uptime)
            scene[ch.mySlot] = st
        }
        ch.moveRoom(pos, takeOver: takeOver)
        startTicker()
    }

    private var myX: Double {
        guard let ch = channel else { return 0.5 }
        return scene[ch.mySlot]?.motion.position(uptime).x ?? targetPos(ch.mySlot).x
    }

    func dragMine(to p: NSPoint) {
        guard let w = lounge, let ch = channel else { return }
        dragging = true
        wanderTimer?.invalidate()
        let x = RoomLayout.clampX(w.stage.unitX(p.x))
        let y = min(1, max(0, Double((p.y - w.stage.floorY - CGFloat(w.model.size.petHeight) * 0.5) / w.stage.liftRange)))
        if var st = scene[ch.mySlot] {
            st.motion = .at(RoomPos(x: x, y: y, facing: "r", action: "drag", at: nowMs), now: uptime)
            scene[ch.mySlot] = st
        }
        if let s = drag.offer(x: x, y: y, now: uptime, at: nowMs) { ch.moveRoom(s, takeOver: true) }
        startTicker()
    }

    func dropMine(at p: NSPoint) {
        guard let w = lounge else { return }
        dragging = false
        let s = drag.drop(x: RoomLayout.clampX(w.stage.unitX(p.x)), at: nowMs)
        moveMine(s, takeOver: true)
        scheduleWander()
    }

    /// Hooks: a drag of my pet to unit position `x` over `seconds` (`steps` pointer samples), like the mouse does.
    func simulateDrag(to x: Double, seconds: TimeInterval, steps: Int) {
        guard let w = lounge else { return }
        let x0 = myX
        let floor = w.stage.floorY + CGFloat(w.model.size.petHeight) * 0.5
        for i in 1...max(1, steps) {
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds * Double(i) / Double(steps)) { [weak self] in
                guard let self, let w = self.lounge else { return }
                let xi = x0 + (x - x0) * Double(i) / Double(steps)
                let pt = NSPoint(x: w.stage.pointX(xi), y: floor + w.stage.liftRange * 0.3)
                if i == steps {
                    self.dropMine(at: pt)
                    DemoHooks.log("group-drop", "x=\(String(format: "%.3f", xi))")
                } else {
                    self.dragMine(to: pt)
                }
            }
        }
    }

    private func scheduleWander() {
        wanderTimer?.invalidate()
        guard visible else { return }
        let gap = DemoHooks.groupNoWander ? 3600 : RoomWander.nextGap(using: &rng)
        wanderTimer = Timer.scheduledTimer(withTimeInterval: gap, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.wander() }
        }
    }

    /// Idle wandering: only while my 客厅 is open, this device holds my slot, nothing else is going on.
    private func wander() {
        defer { scheduleWander() }
        guard visible, !dragging, let ch = channel, ch.isActiveDevice, env.dnd() == nil, env.focus() == nil,
              !(currentGather()?.comingSlots.contains(ch.mySlot) ?? false), ch.state == .connected else { return }
        moveMine(RoomWander.walk(from: myX, at: nowMs, using: &rng))
    }

    private func toggleEmoteBar() {
        guard let w = lounge else { return }
        w.model.emoteBar.toggle()
        w.relayout()
        layoutPets()
    }

    // MARK: Sending

    private func recipient(_ to: String?) -> String? { to.flatMap { $0.isEmpty ? nil : $0 } }

    func sendText(_ text: String, to: String?) {
        guard let ch = channel else { return }
        let t = WireLimits.clipUTF16(text, max: WireLimits.maxText)
        ch.send(.text, to: recipient(to), extra: ["text": .string(t)])
    }

    func sendSticker(_ id: String, to: String?) {
        guard let ch = channel, let s = ContentPolicy.groupStickers(env.stickers.stickers).first(where: { $0.id == id }) else { return }   // no intimate ones
        ch.send(.sticker, to: recipient(to), extra: ["stickerId": .string(id)])
    }

    func sendPoke(to: String?) { channel?.send(.poke, to: recipient(to)) }

    func emote(_ token: String) {
        guard let ch = channel, RoomPos.isAction(token) else { return }
        ch.send(.emote, extra: ["emote": .string(token)])
    }

    /// 🎮 开黑集合: a `gather` (lasts 30 min); my pet walks to the middle.
    func gather() {
        guard let ch = channel else { return }
        if loungeState != .open { openLounge() }
        ch.send(.gather, extra: ["until": .int(nowMs + GroupMessage.gatherMs)])
    }

    func answerGather(_ a: GroupMessage.GatherAnswer) {
        guard let ch = channel, let g = currentGather() else { return }
        ch.send(.gatherReply, extra: ["of": .string(g.gather.id), "answer": .string(a.rawValue)])
        // Not coming (yet): my pet makes room in the middle for those who are.
        if a != .in, abs(myX - 0.46) < 0.3, ch.isActiveDevice {
            moveMine(RoomWander.walk(from: myX, to: myX < 0.46 ? 0.1 : 0.8, at: nowMs))
        }
    }

    private func currentGather() -> GatherState? {
        guard let ch = channel else { return nil }
        return GatherState.current(ch.history.all(), now: nowMs)
    }

    /// Banner, ✓ on the pills, the coming pets' places in the middle (each member moves only their own pet).
    private func updateGather() {
        guard let ch = channel else { return }
        let g = currentGather()
        if let w = lounge {
            let had = w.model.banner != nil
            if let g {
                let caller = ch.members[g.gather.from]?.nick ?? g.gather.nick
                let mine = g.gather.from == ch.mySlot
                let coming = g.comingSlots.compactMap { ch.members[$0]?.nick }.joined(separator: " ✓ ")
                w.model.banner = .init(text: mine ? "你喊大家开黑！🎮" : "\(caller)喊大家开黑！🎮", canAnswer: !mine,
                                       answer: g.answers[ch.mySlot], coming: coming.isEmpty ? "" : "来了：\(coming) ✓")
            } else {
                w.model.banner = nil
            }
            if had != (w.model.banner != nil) { w.relayout(); layoutPets() }
        }
        let coming = g?.comingSlots ?? []
        if coming != lastComing {
            let newcomers = coming.filter { !lastComing.contains($0) }
            lastComing = coming
            for slot in scene.keys { restyle(slot, force: false) }
            if let i = coming.firstIndex(of: ch.mySlot), ch.isActiveDevice, !dragging {
                let x = RoomLayout.gatherX(index: i, count: coming.count)
                if abs(myX - x) > 0.01 { moveMine(RoomWander.walk(from: myX, to: x, at: nowMs)) }
            }
            if !newcomers.isEmpty, visible {
                // Everyone who comes jumps once they are in the middle: a wave, left to right.
                var xs: [String: Double] = [:]
                for (i, s) in coming.enumerated() where scene[s] != nil { xs[s] = RoomLayout.gatherX(index: i, count: coming.count) }
                for (slot, d) in RoomLayout.waveDelays(xs) { playOnce(slot, "happy", after: 2.6 + d) }
            }
        }
    }

    // MARK: Receiving

    private func received(_ msgs: [GroupMessage], live: Bool) {
        guard let ch = channel else { return }
        for m in msgs {
            let mine = m.from == ch.mySlot && m.k == ch.config.k
            DemoHooks.log("group-msg", "kind=\(m.kind.raw) from=\(m.from) to=\(m.to ?? "all") mine=\(mine) live=\(live)")
            let isLive = live || mine
            guard isLive else { continue }
            if m.kind == .emote, let e = m.emote {
                playOnce(m.from, e)
                if visible { lounge?.bubble(m.from, text: RoomEmote.emoji(e), sticker: nil); startTicker(); layoutPets() }   // same bubble everywhere
                continue
            }
            if let line = GroupLogLine.text(m, members: ch.members, stickerLabel: { [weak self] id in self?.env.stickers.label(for: id) }) {
                lastLine = "\(m.nick)：\(line)".count > 28 ? String("\(m.nick)：\(line)".prefix(27)) + "…" : "\(m.nick)：\(line)"
            }
            let toMe = m.to == ch.mySlot
            let wasOpen = loungeState == .open
            switch m.kind {
            case .text, .sticker, .poke:
                bubble(for: m)
                if toMe { atMe = true; playOnce(ch.mySlot, "react", after: 0.4) }
                if loungeState != .open { unread += 1 }
                if toMe, !mine, !wasOpen, let text = GroupCue.atMe(m, stickerLabel: { [weak self] id in self?.env.stickers.label(for: id) }) {
                    petCue(text)
                }
            case .gather:
                if !mine, loungeState != .open {
                    if mayPopUp { openLounge() } else { if loungeState == .closed { collapseLounge() }; unread += 1 }
                }
                if !mine, !wasOpen { petCue(GroupCue.gather(nick: m.nick)) }
                if visible {
                    let xs = scene.mapValues { $0.motion.position(uptime).x }
                    for (slot, d) in RoomLayout.waveDelays(xs) { playOnce(slot, "happy", after: d) }
                }
                gatherSeen = m.id
            default: break
            }
        }
        refreshLog()
        updateGather()
        updatePill()
        if visible, let ts = ch.history.newestTs { ch.markRead(ts) }
    }

    /// Pet cues shown (tests).
    private(set) var petCues: [String] = []

    /// A notice from my desktop pet while the 客厅 is closed; held back during 勿扰 / 专注 / a fullscreen app (as the
    /// pill: the record and the pill still count it).
    private func petCue(_ text: String) {
        guard GroupCue.allowed(dnd: env.dnd() != nil, focus: env.focus() != nil, fullscreen: env.fullscreen(), loungeOpen: false) else {
            DemoHooks.log("group-cue", "held (勿扰 / 专注 / fullscreen)")
            return
        }
        let shown = env.petCue(text)
        if shown { petCues.append(text) }
        DemoHooks.log("group-cue", "shown=\(shown)")
    }

    private func bubble(for m: GroupMessage) {
        guard visible, let w = lounge, let ch = channel else { return }
        let at = m.to.flatMap { ch.members[$0]?.nick }.map { "@\($0) " } ?? ""
        switch m.kind {
        case .text:
            let t = at + (m.text ?? "")
            w.bubble(m.from, text: t.count > 26 ? String(t.prefix(25)) + "…" : t, sticker: nil)
        case .sticker:
            let img = m.stickerId.flatMap { env.stickers.url(for: $0) }.flatMap(NSImage.init(contentsOf:))
            w.bubble(m.from, text: at.isEmpty ? nil : at, sticker: img)
        case .poke:
            w.bubble(m.from, text: "👉 戳了戳" + (m.to.flatMap { ch.members[$0]?.nick } ?? "大家"), sticker: nil)
        default: return
        }
        startTicker()
        layoutPets()
    }

    /// v0.26: the helper under the first group line of this session that did not go out.
    private var unsentHelper: (id: String, line: UnsentHelpLine)?

    private func refreshLog() {
        guard let w = lounge, let ch = channel else { return }
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        let unsent = ch.history.unsent.subtracting(ch.sending)
        let lines = ch.history.all().suffix(120).compactMap { m -> LoungeModel.LogLine? in
            guard let text = GroupLogLine.text(m, members: ch.members, stickerLabel: { [weak self] id in self?.env.stickers.label(for: id) }) else { return nil }
            return .init(id: m.id, nick: m.nick, color: m.color ?? ch.members[m.from]?.color ?? 0, text: text,
                         time: f.string(from: Date(timeIntervalSince1970: Double(m.ts) / 1000)), system: m.kind.isSystem || m.kind == .gatherReply,
                         former: GroupSender.isFormer(m, members: ch.members), unsent: unsent.contains(m.id),
                         helper: unsent.contains(m.id) && self.unsentHelper?.id == m.id ? self.unsentHelper?.line : nil)
        }
        w.model.log = Array(lines.suffix(60))
    }

    /// 「没发出去 · 重发」: the message goes again as a new one (the old line leaves the record).
    func resend(_ id: String) {
        guard let ch = channel, ch.resend(id) != nil else { return }
        if unsentHelper?.id == id { unsentHelper = nil }
        refreshLog()
    }

    // MARK: Group life (Settings 「群」)

    func rename(_ name: String) async throws { try await channel?.rename(name); settings.refresh() }

    func updateProfile(_ p: GroupProfile) async throws {
        guard let ch = channel else { return }
        try await ch.updateProfile(p)
        config = ch.config
        GroupConfig.save(config, env.store.defaults)
        if let slot = channel?.mySlot { restyle(slot, force: true) }
        settings.refresh()
    }

    /// Leaves the group (order: `leave` message, presence, read, member record); optionally deletes the local record.
    func leave(deleteLocal: Bool) async throws {
        guard let ch = channel else { adopt(nil); return }
        try await ch.leave()
        if deleteLocal { ch.history.deleteAll() }
        adopt(nil)
    }

    /// 换新群码: a new group with the same profile (new code, new key), then `recode` + `meta/closed` on the old one.
    /// Returns the new code to share privately.
    func recode() async throws -> String {
        guard let old = channel, let cfg = config else { throw GroupSetup.Failure.bad("还没有群") }
        let fresh = try await GroupSetup.create(server: cfg.server, databaseURL: cfg.databaseURL, profile: cfg.profile, name: cfg.name,
                                                app: env.appVersion(), defaults: env.store.defaults)
        try await old.closeForRecode()
        adopt(fresh)
        return fresh.code
    }

    func deleteGroupData() async throws {
        guard let ch = channel else { return }
        try await ch.deleteGroup()
        ch.history.deleteAll()
        adopt(nil)
    }

    // MARK: Hooks / state for tests

    func stateJSON() -> [String: Any] {
        var d: [String: Any] = ["lounge": loungeState.rawValue]
        guard let ch = channel else { d["inGroup"] = false; return d }
        d["inGroup"] = true
        d["slot"] = ch.mySlot
        d["state"] = "\(ch.state)"
        if let s = lounge?.model.status { d["status"] = s }
        d["active"] = ch.isActiveDevice
        d["online"] = ch.onlineSlots()
        d["members"] = ch.members.mapValues { $0.nick }
        d["name"] = groupName
        d["shown"] = scene.compactMapValues { $0.leaving ? nil : $0.motion.position(uptime).x }
        d["book"] = ch.book.latest.mapValues(\.x)
        d["log"] = ch.history.all().suffix(30).map { m in
            ["kind": m.kind.raw, "from": m.from, "to": m.to ?? "", "text": m.text ?? m.stickerId ?? m.answer?.rawValue ?? ""]
        }
        d["logLines"] = lounge?.model.log.map(\.text) ?? []
        d["bubbles"] = scene.keys.filter { lounge?.hasBubble($0) == true }.sorted()
        d["bubbleFrames"] = lounge?.bubbleFrames ?? [:]
        if let g = currentGather() { d["gather"] = ["from": g.gather.from, "coming": g.comingSlots, "answers": g.answers.mapValues(\.rawValue)] }
        d["banner"] = lounge?.model.banner?.text ?? ""
        d["unread"] = unread
        d["atMe"] = atMe
        d["nicks"] = lounge.map { w in w.pets.mapValues { $0.nickText } } ?? [:]
        d["dropped"] = ch.client.dropped.total
        d["holder"] = ch.presence[ch.mySlot]?.device ?? ""
        d["device"] = ch.device
        d["rest"] = scene.compactMapValues { $0.leaving ? nil : $0.restKey.split(separator: "/").dropFirst(2).first.map(String.init) }
        d["unsent"] = ch.history.unsent.subtracting(ch.sending).sorted()
        d["unsentLines"] = lounge?.model.log.filter(\.unsent).map(\.text) ?? []
        d["logOrder"] = lounge?.model.log.map(\.id) ?? []
        d["formerLines"] = lounge?.model.log.filter(\.former).map(\.text) ?? []
        d["petCues"] = petCues
        d["housekept"] = housekept
        return d
    }
}
