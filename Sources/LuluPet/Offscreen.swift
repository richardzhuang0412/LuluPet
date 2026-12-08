import AppKit

/// Hidden `--offscreen` test flag: this instance's windows stay "on screen" for AppKit (same frames, same
/// geometry, `--snapshot` renders them as usual) but sit below the desktop picture and ignore the mouse, and
/// the 🍊 menu-bar item is hidden — so test instances never show up on the user's real desktop.
/// (Moving windows off every screen instead would change the visit geometry, which is measured against the
/// screen the pet is on.)
enum Offscreen {
    static let enabled = CommandLine.arguments.contains("--offscreen")
    static let level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopWindow)) - 1)
}

/// Global overlay level for the pet and its floating bubbles / panels.
/// When `alwaysOnTopFullscreen` is enabled, elevates `.floating` windows to `.statusBar` so they stay
/// visible above fullscreen apps and video overlays without breaking `--offscreen`.
@MainActor
enum LuluWindowLevel {
    static var alwaysOnTopFullscreen = false
    /// Window level used for pet / bubble / compose / notice windows.
    static var overlay: NSWindow.Level { alwaysOnTopFullscreen ? .statusBar : .floating }
}

extension NSWindow {
    /// `level = normal`, or below the desktop picture with `--offscreen`.
    @MainActor
    func setLuluLevel(_ normal: NSWindow.Level) {
        if Offscreen.enabled {
            level = Offscreen.level
            ignoresMouseEvents = true
        } else {
            level = (normal == .floating) ? LuluWindowLevel.overlay : normal
        }
    }
}
