import Foundation
import CoreGraphics

/// v0.25 「放个屁」 gas puff: when 噜噜's fart clip starts in a prank meeting (the moment its bound sound 「噗～」 plays),
/// a few soft, translucent, pale yellow-green cartoon puffs come out from behind his bottom, grow, wobble up and over
/// towards the pet he farted at, and fade out; a 💨 pops out with the first one and two little wavy stink lines rise with them. Drawn procedurally (Mac:
/// `GasPuffWindow`, a click-through window ordered just below the farting pet's window so the puffs start behind him;
/// web: `Actor.gas` in web/js/ui/world/pet.js, the same numbers in web/js/core/gas.js).
///
/// Only the prank meeting asks for it (VisitController.playPrank / web Visits.prank), only for a clip whose bound sound
/// is in `soundKeys` — so never for 噜妹's stomp, a click / poke / fidget, nor in the 客厅 (it never plays these clips).
/// Geometry is in the sprite's own units: `h` = the displayed height of the clip, y up from the sprite's bottom.
public enum GasPuff {
    /// clips.json `"sound"` keys whose clip lets out gas as it starts (噜噜's `lulu_fart_01` is bound to `fart`).
    public static let soundKeys: Set<String> = ["fart"]

    /// Whether a prank clip that just started, with bound sound `boundSound`, lets out gas (same moment as the sound).
    public static func emits(boundSound: String?) -> Bool {
        boundSound.map(soundKeys.contains) ?? false
    }

    /// The rear, as fractions of the sprite: beside his seat (he sits facing us), on the side of the pet he farts at.
    public static let rearX: CGFloat = 0.34
    public static let rearY: CGFloat = 0.11

    /// The puffs' start point in the sprite's coordinate space (`sprite` = the displayed clip's rect, y up).
    /// `towardRight` = the other pet stands to the right (the puffs come out and drift that way).
    public static func anchor(sprite: CGRect, towardRight: Bool) -> CGPoint {
        CGPoint(x: sprite.midX + (towardRight ? 1 : -1) * sprite.width * rearX, y: sprite.minY + sprite.height * rearY)
    }

    /// One puff (or stink line): offsets from the anchor in points (x already signed by the side), sizes in points.
    public struct Particle: Equatable, Sendable {
        public var delay: TimeInterval
        public var duration: TimeInterval
        public var start: CGPoint
        public var end: CGPoint
        /// Sideways wobble at the 1/3 and 2/3 points (signed, alternates between puffs).
        public var wobble: CGFloat
        /// Width at the start / at the end (puffs grow; stink lines keep their size).
        public var startSize: CGFloat
        public var endSize: CGFloat
    }

    /// (delay s, duration s, start dx, dy, end dx, dy, wobble, start size, end size); x / y / sizes × h, dx × side.
    private static let puffTable: [(Double, Double, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat)] = [
        (0.00, 1.45, 0.00, 0.00, 0.32, 0.42, 0.035, 0.24, 0.55),
        (0.09, 1.55, 0.03, -0.02, 0.54, 0.60, -0.040, 0.21, 0.48),
        (0.18, 1.65, 0.01, 0.02, 0.22, 0.78, 0.045, 0.19, 0.43),
        (0.28, 1.55, 0.04, 0.00, 0.64, 0.90, -0.035, 0.16, 0.36),
    ]
    private static let lineTable: [(Double, Double, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat)] = [
        (0.20, 1.30, 0.10, 0.16, 0.18, 0.52, 0.020, 0.07, 0.07),
        (0.34, 1.25, 0.24, 0.10, 0.34, 0.44, -0.020, 0.06, 0.06),
    ]

    private static func particles(_ table: [(Double, Double, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat)],
                                  height h: CGFloat, towardRight: Bool) -> [Particle] {
        let side: CGFloat = towardRight ? 1 : -1
        return table.map { t in
            Particle(delay: t.0, duration: t.1, start: CGPoint(x: side * t.2 * h, y: t.3 * h), end: CGPoint(x: side * t.4 * h, y: t.5 * h),
                     wobble: side * t.6 * h, startSize: t.7 * h, endSize: t.8 * h)
        }
    }

    /// The cartoon puffs for a clip displayed `h` points tall.
    public static func puffs(height h: CGFloat, towardRight: Bool) -> [Particle] { particles(puffTable, height: h, towardRight: towardRight) }

    /// The wavy stink lines (size = their height).
    public static func stinkLines(height h: CGFloat, towardRight: Bool) -> [Particle] { particles(lineTable, height: h, towardRight: towardRight) }

    /// Everything is gone this long after the clip starts.
    public static var total: TimeInterval { max((puffTable + lineTable).map { $0.0 + $0.1 }.max() ?? 0, dash(height: 1, towardRight: true).duration) }

    /// Opacity keyframes of a puff (times as fractions of its duration): soft, never fully opaque.
    public static let opacityValues: [Double] = [0, 0.92, 0.8, 0]
    public static let opacityTimes: [Double] = [0, 0.06, 0.6, 1]

    /// The 💨: pops out with the first puff at his rear (a bit further out, so it shows beside him), grows quickly,
    /// drifts with the gas and fades with it. Size = the emoji's box.
    public static let dashEmoji = "💨"
    public static func dash(height h: CGFloat, towardRight: Bool) -> Particle {
        particles([(0.00, 1.40, 0.10, 0.03, 0.42, 0.40, 0.02, 0.10, 0.30)], height: h, towardRight: towardRight)[0]
    }
    /// Scale keyframes of the 💨 (fractions of its end size / of its duration): pops to full size fast, then swells a little.
    public static func dashScale(grow: CGFloat) -> (values: [CGFloat], times: [Double]) { ([grow, 1, 1.08], [0, 0.15, 1]) }
    /// Opacity keyframes of the 💨: fully there at once, fades with the puffs.
    public static let dashOpacityValues: [Double] = [0, 1, 0.85, 0]
    public static let dashOpacityTimes: [Double] = [0, 0.05, 0.55, 1]
    /// Whether to mirror the glyph so its cloud points away from him, towards the other pet. `glyphPointsRight`: the
    /// platform's 💨 blows to the right (Apple's does: trails on the left, cloud on the right).
    public static func mirrorDash(towardRight: Bool, glyphPointsRight: Bool = true) -> Bool { towardRight != glyphPointsRight }

    /// The cloud's lobes in a 100 × 80 box (x, y up, radius): drawn outline first, then filled, so only the outer edge shows.
    public static let lobes: [(x: CGFloat, y: CGFloat, r: CGFloat)] = [(28, 34, 20), (50, 46, 25), (72, 34, 19), (50, 26, 21)]
}
