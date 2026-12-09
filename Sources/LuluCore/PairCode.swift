import Foundation

/// The shared secret both partners type in; it is also the Firebase path segment.
public enum PairCode {
    public static let length = 24
    /// Base32-ish alphabet without look-alikes (0/O, 1/I).
    public static let alphabet = Array("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")

    public static func generate() -> String {
        var rng = SystemRandomNumberGenerator()
        return String((0..<length).map { _ in alphabet.randomElement(using: &rng)! })
    }

    public static func normalize(_ raw: String) -> String {
        raw.uppercased().filter { !$0.isWhitespace }
    }

    public static func isValid(_ code: String) -> Bool {
        code.count == length && code.allSatisfy { alphabet.contains($0) }
    }

    /// What Settings shows instead of the code (like the web's 设置 → 连接): the first and last 4 characters with
    /// " •••• " between them; a 噜噜中转 code keeps its `R1-` too ("R1-ABCD •••• WXYZ"). Anything too short to hide at
    /// least 4 characters is all dots, so a half-typed code is never shown either.
    public static func masked(_ raw: String) -> String {
        let code = HostedCode.normalize(raw) ?? normalize(raw)
        let head = HostedCode.looksHosted(code) ? HostedCode.prefix.count + 1 + 4 : 4
        guard code.count >= head + 4 + 4 else { return "••••" }
        return code.prefix(head) + " •••• " + code.suffix(4)
    }
}
