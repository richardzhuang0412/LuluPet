import Foundation

/// §38 statistics (v0.29.1): what this app tells 噜噜中转 it is, so the relay's daily counts can tell versions apart
/// (the User-Agent only carries the build number). Platform + version only — `X-LuluPet-Client: mac/0.29.1` — never
/// a device, pair or person. Only on requests to rooms on 噜噜中转 (rooms with a socket pool), never to a self-hosted
/// Firebase. Not a browser, so the header costs no CORS preflight.
public enum RelayClientTag {
    public static let header = "X-LuluPet-Client"

    /// The app version ("0.29.1"); AppDelegate sets it from `AppVersionSource` (so `--fake-app-version` counts too).
    nonisolated(unsafe) public static var version: String? = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String

    /// "mac/x.y.z", or nil when the version is not x.y.z (a dev build without a bundle: the User-Agent decides).
    public static var value: String? { value(version: version) }

    public static func value(version: String?) -> String? {
        guard let v = version?.trimmingCharacters(in: .whitespaces),
              v.range(of: #"^\d{1,4}\.\d{1,4}\.\d{1,4}$"#, options: .regularExpression) != nil else { return nil }
        return "mac/\(v)"
    }

    /// Adds the header (when there is a value).
    public static func apply(_ req: inout URLRequest) {
        if let value { req.setValue(value, forHTTPHeaderField: header) }
    }

    /// The WebSocket upgrade request of a room socket.
    public static func request(_ url: URL) -> URLRequest {
        var req = URLRequest(url: url)
        apply(&req)
        return req
    }
}
