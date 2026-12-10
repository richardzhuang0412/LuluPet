import AppKit
import LuluCore

/// v0.25 「放个屁」: the cartoon gas puff and its 💨 (numbers and rules: `GasPuff` in LuluCore). A click-through borderless window
/// ordered just below the farting pet's window — so the puffs come out from behind him — big enough for them to drift
/// up and over towards the other pet without being clipped by the pet window. Core Animation only (render server); the
/// window closes itself when the last puff is gone. Skipped with the system's 减弱动态效果 (Reduce motion).
@MainActor
final class GasPuffWindow: NSPanel {
    /// Open puffs (each window keeps itself alive until it closes).
    private static var live: Set<GasPuffWindow> = []

    /// Lets out a puff from behind `pet`'s bottom (its current clip, as displayed), drifting `towardRight` or left.
    static func emit(from pet: PetWindow, towardRight: Bool) {
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let sprite = pet.currentSpriteScreenRect
        guard sprite.height > 1 else { return }
        let w = GasPuffWindow(sprite: sprite, towardRight: towardRight)
        live.insert(w)
        w.order(.below, relativeTo: pet.windowNumber)
        w.animate()
        DispatchQueue.main.asyncAfter(deadline: .now() + GasPuff.total + 0.15) { [weak w] in
            guard let w else { return }
            w.orderOut(nil)
            live.remove(w)
        }
    }

    private let h: CGFloat
    private let towardRight: Bool
    /// The anchor (the rear) in this window's coordinates.
    private let origin: CGPoint

    private init(sprite: NSRect, towardRight: Bool) {
        h = sprite.height
        self.towardRight = towardRight
        // Room: a little behind the rear, most of a pet height towards the other pet, a pet height up.
        let a = GasPuff.anchor(sprite: sprite, towardRight: towardRight)
        let back = 0.3 * h, ahead = 1.05 * h
        let frame = NSRect(x: towardRight ? a.x - back : a.x - ahead, y: a.y - 0.25 * h, width: back + ahead, height: 1.45 * h)
        origin = CGPoint(x: a.x - frame.minX, y: a.y - frame.minY)
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        backgroundColor = .clear
        isOpaque = false
        hasShadow = false
        setLuluLevel(.floating)
        ignoresMouseEvents = true   // never takes a click
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        let root = NSView(frame: NSRect(origin: .zero, size: frame.size))
        root.wantsLayer = true
        root.layer?.backgroundColor = .clear
        contentView = root
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    private func animate() {
        guard let host = contentView?.layer else { return }
        let now = CACurrentMediaTime()
        for p in GasPuff.puffs(height: h, towardRight: towardRight) {
            add(Self.cloudImage, size: CGSize(width: p.endSize, height: p.endSize * 0.8), particle: p, grow: p.startSize / p.endSize,
                to: host, at: now)
        }
        for p in GasPuff.stinkLines(height: h, towardRight: towardRight) {
            add(Self.lineImage, size: CGSize(width: p.endSize * 0.45, height: p.endSize), particle: p, grow: 1, to: host, at: now)
        }
        // The 💨, on top: Apple's glyph blows to the right, mirrored when he farts towards the left.
        let d = GasPuff.dash(height: h, towardRight: towardRight)
        add(GasPuff.mirrorDash(towardRight: towardRight) ? Self.dashMirrored : Self.dashImage, size: CGSize(width: d.endSize, height: d.endSize),
            particle: d, grow: d.startSize / d.endSize, to: host, at: now, dash: true)
    }

    private func add(_ image: CGImage?, size: CGSize, particle p: GasPuff.Particle, grow: CGFloat, to host: CALayer, at now: CFTimeInterval,
                     dash: Bool = false) {
        guard let image else { return }
        let layer = CALayer()
        layer.contents = image
        layer.contentsScale = 2
        layer.bounds = CGRect(origin: .zero, size: size)
        let start = CGPoint(x: origin.x + p.start.x, y: origin.y + p.start.y)
        let end = CGPoint(x: origin.x + p.end.x, y: origin.y + p.end.y)
        layer.position = start
        layer.opacity = 0
        host.addSublayer(layer)

        // Up and over, wobbling a little sideways on the way.
        let path = CGMutablePath()
        path.move(to: start)
        let dx = end.x - start.x, dy = end.y - start.y
        path.addCurve(to: end, control1: CGPoint(x: start.x + dx * 0.33 + p.wobble, y: start.y + dy * 0.33),
                      control2: CGPoint(x: start.x + dx * 0.66 - p.wobble, y: start.y + dy * 0.66))
        let move = CAKeyframeAnimation(keyPath: "position")
        move.path = path
        move.timingFunction = CAMediaTimingFunction(name: .easeOut)
        let fade = CAKeyframeAnimation(keyPath: "opacity")
        fade.values = dash ? GasPuff.dashOpacityValues : GasPuff.opacityValues
        fade.keyTimes = (dash ? GasPuff.dashOpacityTimes : GasPuff.opacityTimes).map { NSNumber(value: $0) }
        let scale = CAKeyframeAnimation(keyPath: "transform.scale")
        if dash {
            let k = GasPuff.dashScale(grow: grow)
            scale.values = k.values
            scale.keyTimes = k.times.map { NSNumber(value: $0) }
        } else {
            scale.values = [grow, grow + (1 - grow) * 0.7, 1]   // pops out, then keeps swelling
            scale.keyTimes = [0, 0.25, 1]
        }
        let group = CAAnimationGroup()
        group.animations = [move, fade, scale]
        group.duration = p.duration
        group.beginTime = now + p.delay
        group.fillMode = .both
        group.isRemovedOnCompletion = false
        layer.add(group, forKey: "gas")
    }

    // MARK: Art (drawn once)

    /// A soft cartoon cloud: pale yellow-green lobes with an olive outline around the whole shape, a white highlight.
    private static let cloudImage: CGImage? = draw(size: CGSize(width: 100, height: 80)) { ctx in
        ctx.setFillColor(NSColor(calibratedRed: 0.45, green: 0.54, blue: 0.14, alpha: 1).cgColor)
        for l in GasPuff.lobes { ctx.fillEllipse(in: CGRect(x: l.x - l.r - 2.5, y: l.y - l.r - 2.5, width: 2 * l.r + 5, height: 2 * l.r + 5)) }
        ctx.setFillColor(NSColor(calibratedRed: 0.80, green: 0.89, blue: 0.38, alpha: 1).cgColor)
        for l in GasPuff.lobes { ctx.fillEllipse(in: CGRect(x: l.x - l.r, y: l.y - l.r, width: 2 * l.r, height: 2 * l.r)) }
        ctx.setFillColor(NSColor(calibratedWhite: 1, alpha: 0.65).cgColor)
        ctx.fillEllipse(in: CGRect(x: 36, y: 50, width: 16, height: 10))
        ctx.fillEllipse(in: CGRect(x: 55, y: 56, width: 6, height: 5))
    }

    /// A little wavy stink line (vertical squiggle).
    private static let lineImage: CGImage? = draw(size: CGSize(width: 18, height: 40)) { ctx in
        ctx.setStrokeColor(NSColor(calibratedRed: 0.47, green: 0.56, blue: 0.16, alpha: 1).cgColor)
        ctx.setLineWidth(3)
        ctx.setLineCap(.round)
        ctx.move(to: CGPoint(x: 9, y: 3))
        ctx.addCurve(to: CGPoint(x: 9, y: 20), control1: CGPoint(x: 16, y: 8), control2: CGPoint(x: 16, y: 15))
        ctx.addCurve(to: CGPoint(x: 9, y: 37), control1: CGPoint(x: 2, y: 25), control2: CGPoint(x: 2, y: 32))
        ctx.strokePath()
    }

    /// The 💨 emoji (system emoji font), as is (blowing right) and mirrored.
    private static let dashImage: CGImage? = emoji(mirrored: false)
    private static let dashMirrored: CGImage? = emoji(mirrored: true)

    private static func emoji(mirrored: Bool) -> CGImage? {
        draw(size: CGSize(width: 64, height: 64)) { ctx in
            if mirrored {
                ctx.translateBy(x: 64, y: 0)
                ctx.scaleBy(x: -1, y: 1)
            }
            let text = NSAttributedString(string: GasPuff.dashEmoji, attributes: [.font: NSFont.systemFont(ofSize: 50)])
            let b = text.size()
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)
            text.draw(at: CGPoint(x: (64 - b.width) / 2, y: (64 - b.height) / 2))
            NSGraphicsContext.restoreGraphicsState()
        }
    }

    private static func draw(size: CGSize, _ body: (CGContext) -> Void) -> CGImage? {
        let scale: CGFloat = 3
        guard let ctx = CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8,
                                  bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.scaleBy(x: scale, y: scale)
        body(ctx)
        return ctx.makeImage()
    }
}
