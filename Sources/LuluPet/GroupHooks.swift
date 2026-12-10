import AppKit
import LuluCore
import LuluSync

/// Hidden test hooks for 噜噜客厅 (groups P1), same conventions as `DemoHooks`: nothing runs without `--demo-hooks`.
///
///     --group-control FILE     read commands from FILE (one per line, appended by a test script; polled every 0.2 s)
///                              and append one JSON line per command to FILE.out (`state` = the whole group state)
///     --group-heartbeat S      heartbeat every S s instead of 45 (tests)
///     --group-no-wander        my pet never wanders by itself (position tests)
///
/// Commands (arguments separated by single spaces; `-` = none):
///     create hosted|firebase <url|-> <nick> <lulu|lumei> <color 0-7> [name]
///     join <code> hosted|firebase <url|-> <nick> <lulu|lumei> <color>
///     rejoin <code> hosted|firebase <url|-> <slot>        (a second device of that member)
///     open | collapse | close | size S|M|L
///     drag <x 0-1> <seconds> <steps>                       (my pet, through the same code as the mouse)
///     text <slot|all> <text…> | sticker <slot|all> <id> | poke <slot|all> | emote <token>
///     gather | reply in|later|out | rename <name> | profile <nick> <character> <color> [outfit]
///     idle <seconds>|real                                  (last input that long ago: the seat rule's activeAt)
///     sendfault on|off | resend                             (message PUTs fail; 「重发」 of the newest unsent line)
///     housekeep                                            (own Firebase: clean messages older than a year now)
///     leave | recode | delete | state | snapshot <png path> | settings
extension DemoHooks {
    nonisolated static let groupControl: String? = enabled ? flagValue("--group-control") : nil
    nonisolated static let groupHeartbeat: TimeInterval? = enabled ? flagValue("--group-heartbeat").flatMap(TimeInterval.init) : nil
    nonisolated static let groupNoWander = enabled && CommandLine.arguments.contains("--group-no-wander")

    nonisolated static func flagValue(_ flag: String) -> String? {
        let a = CommandLine.arguments
        return a.firstIndex(of: flag).flatMap { $0 + 1 < a.count ? a[$0 + 1] : nil }
    }
}

@MainActor
enum GroupHooks {
    private static var offset = 0
    private static var timer: Timer?
    private static weak var controller: GroupController?
    private static var settingsWindow: NSWindow?

    static func start(_ c: GroupController) {
        guard let path = DemoHooks.groupControl else { return }
        controller = c
        FileManager.default.createFile(atPath: path, contents: (try? Data(contentsOf: URL(fileURLWithPath: path))) ?? Data())
        timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { _ in MainActor.assumeIsolated { poll(path) } }
    }

    private static func poll(_ path: String) {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)), data.count > offset else { return }
        let chunk = data.subdata(in: offset..<data.count)
        guard let lastNL = chunk.lastIndex(of: UInt8(ascii: "\n")) else { return }
        let complete = chunk.subdata(in: chunk.startIndex..<(lastNL + 1))
        offset += complete.count
        for line in String(decoding: complete, as: UTF8.self).split(separator: "\n") where !line.isEmpty {
            run(String(line), out: path + ".out")
        }
    }

    private static func reply(_ out: String, _ obj: [String: Any]) {
        var o = obj
        o["ms"] = Int64(Date().timeIntervalSince1970 * 1000)
        guard let d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return }
        if let h = FileHandle(forWritingAtPath: out) {
            h.seekToEndOfFile()
            h.write(d + Data("\n".utf8))
            try? h.close()
        } else {
            FileManager.default.createFile(atPath: out, contents: d + Data("\n".utf8))
        }
    }

    private static func profile(_ nick: String, _ ch: String, _ color: String, _ outfit: String? = nil) -> GroupProfile {
        GroupProfile(nick: nick, character: PetCharacter(rawValue: ch) ?? .lulu, color: Int(color) ?? 0, outfit: outfit)
    }

    private static func url(_ s: String) -> String? { s == "-" ? nil : s }

    private static func run(_ line: String, out: String) {
        guard let c = controller else { return }
        let a = line.split(separator: " ", omittingEmptySubsequences: true).map(String.init)
        guard let cmd = a.first else { return }
        DemoHooks.log("group-cmd", line.hasPrefix("text") ? "cmd=text" : "cmd=\(line)")
        func arg(_ i: Int) -> String { i < a.count ? a[i] : "" }
        func async(_ work: @escaping @MainActor () async throws -> [String: Any]) {
            Task { @MainActor in
                do { var r = try await work(); r["cmd"] = cmd; r["ok"] = true; reply(out, r) }
                catch { reply(out, ["cmd": cmd, "ok": false, "error": "\(error)"]) }
            }
        }
        let server = ServerKind(rawValue: arg(cmd == "create" ? 1 : 2)) ?? .hosted
        switch cmd {
        case "create":
            async {
                let cfg = try await GroupSetup.create(server: server, databaseURL: url(arg(2)), profile: profile(arg(3), arg(4), arg(5)),
                                                      name: a.count > 6 ? a[6...].joined(separator: " ") : nil, app: c.env.appVersion(), defaults: c.env.store.defaults)
                c.adopt(cfg)
                return ["code": cfg.code, "slot": cfg.slot]
            }
        case "join":
            async {
                let cfg = try await GroupSetup.join(code: arg(1), server: server, databaseURL: url(arg(3)), profile: profile(arg(4), arg(5), arg(6)),
                                                    app: c.env.appVersion(), defaults: c.env.store.defaults)
                c.adopt(cfg)
                return ["slot": cfg.slot]
            }
        case "rejoin":
            async {
                let peek = try await GroupSetup.peek(code: arg(1), server: server, databaseURL: url(arg(3)), defaults: c.env.store.defaults)
                guard let m = peek.members.first(where: { $0.slot == arg(4) }),
                      let cfg = GroupSetup.rejoin(code: arg(1), server: server, databaseURL: url(arg(3)), as: m, name: peek.name) else { throw GroupSetup.Failure.bad("no such member") }
                c.adopt(cfg)
                return ["slot": cfg.slot]
            }
        case "open": c.openLounge(); reply(out, ["cmd": cmd, "ok": true])
        case "collapse": c.collapseLounge(); reply(out, ["cmd": cmd, "ok": true])
        case "close": c.closeLounge(); reply(out, ["cmd": cmd, "ok": true])
        case "size": c.setSize(RoomLayout.Size(rawValue: arg(1)) ?? .m); reply(out, ["cmd": cmd, "ok": true])
        case "drag":
            c.simulateDrag(to: Double(arg(1)) ?? 0.5, seconds: Double(arg(2)) ?? 1, steps: Int(arg(3)) ?? 10)
            reply(out, ["cmd": cmd, "ok": true])
        case "text": c.sendText(a.dropFirst(2).joined(separator: " "), to: arg(1) == "all" ? nil : arg(1)); reply(out, ["cmd": cmd, "ok": true])
        case "sticker": c.sendSticker(arg(2), to: arg(1) == "all" ? nil : arg(1)); reply(out, ["cmd": cmd, "ok": true])
        case "poke": c.sendPoke(to: arg(1) == "all" ? nil : arg(1)); reply(out, ["cmd": cmd, "ok": true])
        case "emote": c.emote(arg(1)); reply(out, ["cmd": cmd, "ok": true])
        case "idle":
            // `idle <seconds>`: the last keyboard / mouse input was that long ago (seat rule); `idle real` = HID idle again.
            c.idleOverride = arg(1) == "real" ? nil : TimeInterval(arg(1))
            c.channel?.heartbeatNow()
            reply(out, ["cmd": cmd, "ok": true])
        case "sendfault":
            // `sendfault on`: every message PUT fails like a dead network (the 「没发出去 · 重发」 line); `off` = normal
            c.channel?.sendFault = arg(1) == "on"
            reply(out, ["cmd": cmd, "ok": true])
        case "resend":
            // `resend` = the newest unsent line's 「重发」 (as the click does)
            let id = c.channel.flatMap { ch in ch.history.all().last { ch.history.unsent.contains($0.id) }?.id }
            if let id { c.resend(id) }
            reply(out, ["cmd": cmd, "ok": id != nil])
        case "housekeep": c.housekeep(force: true); reply(out, ["cmd": cmd, "ok": true])
        case "gather": c.gather(); reply(out, ["cmd": cmd, "ok": true])
        case "reply": c.answerGather(GroupMessage.GatherAnswer(rawValue: arg(1)) ?? .in); reply(out, ["cmd": cmd, "ok": true])
        case "rename": async { try await c.rename(a.dropFirst().joined(separator: " ")); return [:] }
        case "profile": async { try await c.updateProfile(profile(arg(1), arg(2), arg(3), a.count > 4 ? arg(4) : nil)); return [:] }
        case "leave": async { try await c.leave(deleteLocal: false); return [:] }
        case "recode": async { ["code": try await c.recode()] }
        case "delete": async { try await c.deleteGroupData(); return [:] }
        case "state": reply(out, ["cmd": cmd, "ok": true, "state": c.stateJSON()])
        case "settings":
            c.settings.refresh()
            settingsWindow = GroupSettingsWindow.show(model: c.settings)
            reply(out, ["cmd": cmd, "ok": true])
        case "snapshot":
            // `cue` = the desktop pet's 客厅 notice (the only notice a 一个人 test profile shows)
            let cue = NSApp.windows.first { $0 is NoticeWindow && $0.isVisible }
            let target: NSWindow? = arg(2) == "settings" ? settingsWindow : arg(2) == "cue" ? cue : c.loungeState == .collapsed ? c.pillWindow : c.loungeWindow
            guard let w = target, let view = w.contentView,
                  let img = DebugSnapshot.render(view, over: arg(2) == "settings" ? NSColor(white: 0.93, alpha: 1) : c.loungeState == .collapsed ? NSColor(hex: "#b9a3d6") : LoungeStyle.wall),
                  let png = NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:]) else {
                reply(out, ["cmd": cmd, "ok": false]); return
            }
            try? png.write(to: URL(fileURLWithPath: arg(1)))
            reply(out, ["cmd": cmd, "ok": true, "path": arg(1)])
        default:
            reply(out, ["cmd": cmd, "ok": false, "error": "unknown command"])
        }
    }
}
