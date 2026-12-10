import AppKit
import SwiftUI

/// Hidden hooks for scripted demo recordings (the 小红书 demo video: `design/xhs/…/scripts/record_v2.py`). Nothing here
/// runs unless `--demo-hooks` is on the command line; without it the app behaves exactly as before.
///
///     --demo-hooks                     master switch: "[lulu] hook: …" log lines (unix ms + screen rects), and a
///                                      compose panel / notice that a recording can rely on (see below)
///     --demo-open-compose 1.0,14       the pet's double-click handler at these seconds after launch
///     --demo-type "忙完|记得|吃饭呀@1.6+0.33[;…]"   typed into the compose panel's text field chunk by chunk (like
///                                      committing an IME candidate): the first at 1.6 s, then every 0.33 s
///     --demo-press send@3.1,water@9,heart@1   a real click (mouse down, mouse up) on that compose-panel button
///                                      (`sticker:<id>@6` = that sticker's cell, wherever the panel shows it)
///     --demo-ack-after 1.3             「收到 ❤️」 this long after a text / sticker bubble shows (the button darkens first)
///     --demo-reply-after 1.2           the first button (喝了 ✓ / 好的 ✓) this long after a 叫你喝水 bubble shows
///     --demo-decode-delay 600          a lazily decoded clip reports "ready" this many ms later (tests: widens the
///                                      decode window so a race with it can be hit on purpose)
///
/// With `--demo-hooks` the compose panel is shown without activating the app or becoming key (a recording instance
/// must never take the keyboard from whoever is using the Mac) and nothing the user does elsewhere (a click in another
/// app) closes the panel or a notice; other LuluPet instances' pets are ignored when placing panels (the two
/// recorded instances stand for two different Macs).
@MainActor
enum DemoHooks {
    nonisolated static let enabled = CommandLine.arguments.contains("--demo-hooks")

    static let typeNote = Notification.Name("LuluDemoHooksType")
    static let pressNote = Notification.Name("LuluDemoHooksPress")

    nonisolated private static func value(_ flag: String) -> String? {
        let a = CommandLine.arguments
        return a.firstIndex(of: flag).flatMap { $0 + 1 < a.count ? a[$0 + 1] : nil }
    }

    /// Seconds after a bubble shows (nil = never by itself).
    nonisolated static let ackAfter = value("--demo-ack-after").flatMap(TimeInterval.init)
    nonisolated static let replyAfter = value("--demo-reply-after").flatMap(TimeInterval.init)
    nonisolated static let decodeDelay: TimeInterval = enabled ? (value("--demo-decode-delay").flatMap(TimeInterval.init) ?? 0) / 1000 : 0

    // MARK: Log

    /// "[lulu] hook: <event> ms=<unix ms> <fields>".
    static func log(_ event: String, _ fields: String = "") {
        guard enabled else { return }
        NSLog("[lulu] hook: %@ ms=%lld %@", event, Int64(Date().timeIntervalSince1970 * 1000), fields)
    }

    /// "x,y,w,h" (screen points, Cocoa bottom-left origin, one decimal).
    static func fmt(_ r: NSRect) -> String { String(format: "%.1f,%.1f,%.1f,%.1f", r.minX, r.minY, r.width, r.height) }

    static func screenRect(of view: NSView) -> NSRect? {
        guard let w = view.window else { return nil }
        return w.convertToScreen(view.convert(view.bounds, to: nil))
    }

    // MARK: Anchors (where the compose panel's controls are)

    private final class Weak { weak var view: NSView?; init(_ v: NSView) { view = v } }
    private static var anchors: [String: Weak] = [:]

    static func register(_ name: String, _ view: NSView) { anchors[name] = Weak(view) }

    static func anchorRect(_ name: String) -> NSRect? {
        guard let v = anchors[name]?.view, v.window?.isVisible == true else { return nil }
        return screenRect(of: v)
    }

    /// "field=x,y,w,h send=…" for every control that is on screen now.
    static func anchorFields() -> String {
        anchors.keys.sorted().compactMap { k in anchorRect(k).map { "\(k)=\(fmt($0))" } }.joined(separator: " ")
    }

    // MARK: Script

    /// Schedules everything the flags ask for. `openCompose` = the pet's double-click handler; `petRect` = its sprite
    /// rect on screen (for the log).
    static func start(openCompose: @escaping () -> Void, petRect: @escaping () -> NSRect?) {
        guard enabled else { return }
        func seconds(_ s: Substring) -> TimeInterval? { TimeInterval(s.trimmingCharacters(in: .whitespaces)) }
        for part in (value("--demo-open-compose") ?? "").split(separator: ",") {
            guard let t = seconds(part) else { continue }
            DispatchQueue.main.asyncAfter(deadline: .now() + t) {
                log("dblclick", "pet=\(petRect().map(fmt) ?? "-")")
                openCompose()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { log("compose-open", anchorFields()) }
            }
        }
        for script in (value("--demo-type") ?? "").split(separator: ";") {
            guard let at = script.lastIndex(of: "@") else { continue }
            let times = script[script.index(after: at)...].split(separator: "+")
            guard let t0 = times.first.flatMap(seconds) else { continue }
            let step = times.count > 1 ? seconds(times[1]) ?? 0.33 : 0.33
            for (i, chunk) in script[..<at].split(separator: "|", omittingEmptySubsequences: true).enumerated() {
                DispatchQueue.main.asyncAfter(deadline: .now() + t0 + Double(i) * step) {
                    NotificationCenter.default.post(name: typeNote, object: String(chunk))
                }
            }
        }
        for part in (value("--demo-press") ?? "").split(separator: ",") {
            guard let at = part.lastIndex(of: "@"), let t = seconds(part[part.index(after: at)...]) else { continue }
            let name = String(part[..<at])
            DispatchQueue.main.asyncAfter(deadline: .now() + t) { press(name) }
        }
    }

    /// A real click on the compose-panel control `name`: mouse down at its centre, mouse up 90 ms later. Should the
    /// click not reach the button (the panel is still open afterwards), the button's action is run directly.
    static func press(_ name: String) {
        guard let view = anchors[name]?.view, let window = view.window, window.isVisible, let rect = screenRect(of: view) else {
            log("press", "name=\(name) phase=missing")
            return
        }
        let inWindow = view.convert(view.bounds, to: nil)
        let p = NSPoint(x: inWindow.midX, y: inWindow.midY)
        log("press", "name=\(name) phase=down rect=\(fmt(rect)) win=\(fmt(window.frame))")
        send(.leftMouseDown, at: p, in: window)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.09) {
            log("press", "name=\(name) phase=up rect=\(fmt(rect))")
            send(.leftMouseUp, at: p, in: window)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
                guard window.isVisible else { log("press", "name=\(name) phase=done"); return }
                log("press", "name=\(name) phase=fallback")
                NotificationCenter.default.post(name: pressNote, object: name)
            }
        }
    }

    private static var eventNumber = 0

    private static func send(_ type: NSEvent.EventType, at p: NSPoint, in window: NSWindow) {
        eventNumber += 1
        guard let e = NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                         windowNumber: window.windowNumber, context: nil, eventNumber: eventNumber, clickCount: 1,
                                         pressure: type == .leftMouseDown ? 1 : 0) else { return }
        window.sendEvent(e)
    }
}

/// An invisible view behind a compose-panel control: tells `DemoHooks` where that control is.
private struct DemoAnchor: NSViewRepresentable {
    let name: String

    final class Marker: NSView {
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }

    func makeNSView(context: Context) -> Marker {
        let v = Marker()
        DemoHooks.register(name, v)
        return v
    }

    func updateNSView(_ v: Marker, context: Context) { DemoHooks.register(name, v) }
}

extension View {
    /// Marks a control for `DemoHooks` (nothing without `--demo-hooks`).
    @ViewBuilder
    func demoAnchor(_ name: String) -> some View {
        if DemoHooks.enabled { background(DemoAnchor(name: name)) } else { self }
    }
}

/// `--demo-hooks`: the compose panel's content takes a click although the panel is not key (it never is while
/// recording).
final class DemoFirstClickHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
