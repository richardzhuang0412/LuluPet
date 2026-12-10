// Checks relay/spec/e2e-vectors.json with CryptoKit (the Mac app's crypto), so the design is proven on both sides
// before phase 2:  swift relay/spec/check_vectors.swift relay/spec/e2e-vectors.json
// Groups (docs/group-protocol.md): swift relay/spec/check_vectors.swift relay/spec/group-vectors.json — that file
// carries its own `routeInfo` / `keyInfo` / `aadPrefix` (pairs: the defaults below).
import CryptoKit
import Foundation

func fail(_ s: String) -> Never { print("FAIL: \(s)"); exit(1) }
func hex(_ d: some Sequence<UInt8>) -> String { d.map { String(format: "%02x", $0) }.joined() }
func b64url(_ d: Data) -> String {
    d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
}
func unb64url(_ s: String) -> Data {
    var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while t.count % 4 != 0 { t += "=" }
    return Data(base64Encoded: t)!
}
func base32lower(_ bytes: [UInt8]) -> String {
    let a = Array("abcdefghijklmnopqrstuvwxyz234567")
    var out = "", acc = 0, bits = 0
    for b in bytes {
        acc = (acc << 8) | Int(b); bits += 8
        while bits >= 5 { out.append(a[(acc >> (bits - 5)) & 31]); bits -= 5 }
        acc &= (1 << bits) - 1
    }
    if bits > 0 { out.append(a[(acc << (5 - bits)) & 31]) }
    return out
}
/// Sorted keys, no whitespace, integers and short ASCII tokens only (same restriction as canonical() in e2e.mjs).
func canonical(_ outer: [String: Any]) -> String {
    let parts = outer.keys.sorted().map { k -> String in
        let v = outer[k]!
        if let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() { return "\"\(k)\":\(n.int64Value)" }
        return "\"\(k)\":\"\(v as! String)\""
    }
    return "{" + parts.joined(separator: ",") + "}"
}

let file = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "relay/spec/e2e-vectors.json"
let v = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: file))) as! [String: Any]
let secret = SymmetricKey(data: Data((v["secret"] as! String).utf8))
let salt = Data("lulupet-hosted-v1".utf8)
func hkdf(_ info: String, _ n: Int) -> SymmetricKey {
    HKDF<SHA256>.deriveKey(inputKeyMaterial: secret, salt: salt, info: Data(info.utf8), outputByteCount: n)
}
let routeInfo = v["routeInfo"] as? String ?? "lulupet/route/v1"
let keyInfo = v["keyInfo"] as? String ?? "lulupet/e2e/v1"
let aadPrefix = v["aadPrefix"] as? String ?? "lulupet/e2e/v1"
let rid = hkdf(routeInfo, 20).withUnsafeBytes { base32lower(Array($0)) }
guard rid == v["routingId"] as! String else { fail("routingId \(rid)") }
let key = hkdf(keyInfo, 32)
guard key.withUnsafeBytes({ hex($0) }) == v["keyHex"] as! String else { fail("key") }

for case let c as [String: Any] in v["cases"] as! [Any] {
    let path = c["path"] as! String
    var outer = c["envelope"] as! [String: Any]
    let n = unb64url(outer.removeValue(forKey: "n") as! String)
    let ct = unb64url(outer.removeValue(forKey: "c") as! String)
    let canon = canonical(outer)
    guard canon == c["aadOuter"] as! String else { fail("canonical \(path): \(canon)") }
    let aad = Data("\(aadPrefix)\n\(rid)\n\(path)\n\(canon)".utf8)
    // decrypt what WebCrypto sealed
    let box = try! AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: n), ciphertext: ct.dropLast(16), tag: ct.suffix(16))
    let pt = try! AES.GCM.open(box, using: key, authenticating: aad)
    let inner = try! JSONSerialization.jsonObject(with: pt) as! NSDictionary
    guard inner == (c["inner"] as! NSDictionary) else { fail("inner \(path)") }
    // seal the same plaintext bytes with the same nonce: identical ciphertext
    let again = try! AES.GCM.seal(pt, using: key, nonce: AES.GCM.Nonce(data: n), authenticating: aad)
    guard b64url(again.ciphertext + again.tag) == b64url(ct) else { fail("ciphertext \(path)") }
    guard hex(n) == c["nonceHex"] as! String else { fail("nonce \(path)") }
    // tampering: the same envelope at another path must not open
    let wrong = Data("\(aadPrefix)\n\(rid)\n\(path)x\n\(canon)".utf8)
    if (try? AES.GCM.open(box, using: key, authenticating: wrong)) != nil { fail("moved envelope opened \(path)") }
    print("ok \(path)")
}
print("ok routingId \(rid), key, \((v["cases"] as! [Any]).count) envelopes (CryptoKit)")
