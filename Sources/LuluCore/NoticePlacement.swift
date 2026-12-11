import CoreGraphics

/// Where the small notice beside the pet may go (NoticeWindow): left of the pet window, else right, top 10 pt above
/// the sprite. v0.27.1: it sits *outside* the pet window with a small gap — it used to reach 6 pt into it and could
/// cover the resize handle (which sits on the visible sprite's top corner, at most at the window's edge) while it was up.
public enum NoticePlacement {
    public static let gap: CGFloat = 2

    /// Candidate origins (Cocoa coordinates): [left, right]. `pet` = the pet window's sprite rect (full window width).
    public static func besideOrigins(pet: CGRect, size: CGSize, visible: CGRect) -> [CGPoint] {
        var y = pet.maxY - size.height + 10
        y = min(max(y, visible.minY + 4), visible.maxY - size.height - 4)
        return [CGPoint(x: pet.minX - size.width - gap, y: y), CGPoint(x: pet.maxX + gap, y: y)]
    }
}
