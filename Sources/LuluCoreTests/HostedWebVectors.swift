import CryptoKit
import Foundation
import LuluCore

/// relay/spec/vectors-web-extra.json (web client, WebCrypto; lands with the web/Windows phase-2 branch): open each
/// envelope, reseal byte for byte, and check that the Mac derives the same plain outer fields (push hint `p`, `q`, the
/// presence split) from the same body. Skipped (with a note) while the file is not in this tree yet.
func runWebExtraVectors() {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let file = root.appendingPathComponent("relay/spec/vectors-web-extra.json")
    func obj(_ d: Data) -> Any? { try? JSONSerialization.jsonObject(with: d, options: [.fragmentsAllowed]) }
    func outerOf(_ e: [String: Any]) -> [String: OuterValue] {
        var o: [String: OuterValue] = [:]
        for (k, x) in e where k != "n" && k != "c" {
            if let s = x as? String { o[k] = .string(s) } else if let n = x as? NSNumber { o[k] = .int(n.int64Value) }
        }
        return o
    }
    guard let data = try? Data(contentsOf: file) else { print("note: \(file.lastPathComponent) not in this tree yet; skipped"); return }
    guard let v = obj(data) as? [String: Any], let sets = v["sets"] as? [[String: Any]], !sets.isEmpty else {
        check(false, "web extra vectors: unreadable"); return
    }
    for set in sets {
        guard let code = set["code"] as? String, let keys = PairKeys(code: code), let cases = set["cases"] as? [[String: Any]] else {
            check(false, "web extra vectors: set shape"); continue
        }
        check(keys.routingId == set["routingId"] as? String, "web extra: routing id")
        let sealer = Sealer(keys: keys)
        for c in cases {
            guard let path = c["path"] as? String, let env = c["envelope"] as? [String: Any], let body = c["body"],
                  let nonceHex = c["nonceHex"] as? String, let aadOuter = c["aadOuter"] as? String else { check(false, "web extra: case shape"); continue }
            let pt = try? sealer.openBytes(path: path, envelope: env)
            check(pt.flatMap(obj) as? NSDictionary == c["inner"] as? NSDictionary, "web extra: open \(path)")
            let nonceBytes = Data(stride(from: 0, to: nonceHex.count, by: 2).map { i -> UInt8 in
                let s = nonceHex.index(nonceHex.startIndex, offsetBy: i)
                return UInt8(nonceHex[s..<nonceHex.index(s, offsetBy: 2)], radix: 16)!
            })
            let nonce = try! AES.GCM.Nonce(data: nonceBytes)
            if let pt, let again = try? sealer.seal(path: path, outer: outerOf(env), plaintext: pt, nonce: nonce) {
                check(again["c"] as? String == env["c"] as? String, "web extra: reseal byte for byte \(path)")
            } else { check(false, "web extra: reseal \(path)") }
            // What the Mac itself writes for the same body.
            var mine: [String: Any]?
            if path.hasPrefix("messages/") {
                let key = String(path.dropFirst("messages/".count))
                if let m = Message.decode(firebaseKey: key, value: body, now: 1_765_100_000_000) {
                    mine = (try? sealer.sealMessage(m, nonce: nonce)).flatMap(obj) as? [String: Any]
                }
            } else if path.hasPrefix("presence/"), let b = body as? [String: Any], let seat = Role(rawValue: String(path.dropFirst("presence/".count))) {
                let now = (b["lastSeen"] as? NSNumber)?.int64Value ?? 0
                mine = (try? sealer.sealPresence(seat: seat, payload: b, nowMs: now, nonce: nonce)).flatMap(obj) as? [String: Any]
                check(mine.flatMap { try? sealer.open(path: path, envelope: $0) } as? NSDictionary == c["inner"] as? NSDictionary,
                      "web extra: Mac presence inner = body minus lastSeen / device \(path)")
            } else {
                mine = try? sealer.sealLeaf(path: path, value: body, nonce: nonce)
            }
            let canon = mine.flatMap { try? Sealer.canonical(outerOf($0)) }
            check(canon == aadOuter, "web extra: Mac derives the same outer fields \(path) (\(canon ?? "-"))")
        }
    }
}
