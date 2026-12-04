import Foundation

/// The web server's AI rules, as this app follows them (spec 30): which requests carry the signed-in
/// account, which are not sent at all, and how long to stop asking after the server says no.
enum AIRules {
    /// Same scheme, host and port.
    static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        func key(_ u: URL) -> String {
            let scheme = u.scheme?.lowercased() ?? ""
            return "\(scheme)://\(u.host?.lowercased() ?? ""):\(u.port ?? (scheme == "http" ? 80 : 443))"
        }
        return key(a) == key(b)
    }

    /// The same server: the same origin and the same path, so another app under a path on the same host is
    /// a different server.
    static func sameServer(_ a: URL, _ b: URL) -> Bool {
        func path(_ u: URL) -> String {
            var p = u.path
            while p.hasSuffix("/") { p.removeLast() }
            return p
        }
        return sameOrigin(a, b) && path(a) == path(b)
    }

    /// A server on this Mac (the simulator's localhost): the only place AI may run without an account.
    static func isLocal(_ u: URL) -> Bool { ["localhost", "127.0.0.1", "::1", "[::1]"].contains(u.host?.lowercased() ?? "") }

    enum Send: Equatable { case withToken(String), withoutToken, skip }

    /// On the account server, AI needs the signed-in account: signed out, nothing is sent and the offline
    /// engine does the work, unless that server runs on this Mac and says it needs no account. Another
    /// server (the learner's own) never gets the account's token, and gets nothing until its
    /// `/api/health` has said it needs no account. `serverNeedsAccount` is the server's last `/api/health`
    /// answer, nil when not known yet.
    static func send(accountServer: Bool, local: Bool, serverNeedsAccount: Bool?, token: String?) -> Send {
        guard accountServer else { return serverNeedsAccount == false ? .withoutToken : .skip }
        if let token { return .withToken(token) }
        return local && serverNeedsAccount == false ? .withoutToken : .skip
    }

    /// How long to stop asking after a refused request: `retryIn` seconds after `ai_limit` (the time left
    /// in the server's day, so this device's clock does not matter), or until the next UTC day when it is
    /// missing; 10 minutes after `ai_paused`; nil for anything else.
    static func quietSeconds(status: Int, body: Data, now: Date = Date()) -> TimeInterval? {
        struct No: Decodable { var error: String?; var retryIn: Double? }
        guard status == 429 || status == 503, let no = try? JSONDecoder().decode(No.self, from: body) else { return nil }
        switch no.error {
        case "ai_limit":
            if let r = no.retryIn, r.isFinite, r >= 0 { return r }
            var utc = Calendar(identifier: .gregorian)
            utc.timeZone = TimeZone(identifier: "UTC")!
            return utc.startOfDay(for: now).addingTimeInterval(86_400).timeIntervalSince(now)
        case "ai_paused":
            return 600
        default:
            return nil
        }
    }
}

/// What the app remembers between AI requests (spec 30): when it may ask again, whether each server said
/// it needs an account, and the tokens the server turned down (a session signed out elsewhere), which are
/// never sent again. A shorter wait never shortens a longer one. The wait is kept on the device clock and
/// on the time since the iPhone started, and ends when either says it is over, so a clock set back or a
/// phone left asleep does not stretch it.
final class AIGate: @unchecked Sendable {
    static let shared = AIGate()
    private let lock = NSLock()
    private var wallUntil = Date.distantPast
    private var upUntil: TimeInterval = 0
    private var needs: [String: Bool] = [:]
    private var rejected: Set<String> = []

    func quiet(now: Date = Date(), uptime: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool {
        lock.withLock { now < wallUntil && uptime < upUntil }
    }
    func wait(_ seconds: TimeInterval, now: Date = Date(), uptime: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        lock.withLock {
            wallUntil = max(wallUntil, now.addingTimeInterval(seconds))
            upUntil = max(upUntil, uptime + seconds)
        }
    }
    func needsAccount(_ server: URL) -> Bool? { lock.withLock { needs[server.absoluteString] } }
    func setNeedsAccount(_ server: URL, _ value: Bool?) { lock.withLock { needs[server.absoluteString] = value } }
    func usable(_ token: String?) -> String? { lock.withLock { token.flatMap { rejected.contains($0) ? nil : $0 } } }
    func reject(_ token: String) { _ = lock.withLock { rejected.insert(token) } }
}
