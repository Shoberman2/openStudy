import Foundation

/// Owns the account session, the server's entitlement answer and its offline cache (spec 11.4,
/// 11.5). One instance for the app; screens read `state` through AccountService.
@MainActor
final class AccountController: ObservableObject {
    static let shared = AccountController()

    @Published private(set) var state: AccountState = .billingOff
    @Published private(set) var loaded = false

    private var remote: ServerConfig.Remote?
    private var remoteAt: Date?
    /// When the answer came on the uptime clock, which setting the device clock back does not move.
    private var remoteUptime: TimeInterval?
    /// The server's answer is over 5 minutes old (or missing), read on both clocks (spec 24).
    private var configStale: Bool {
        guard let at = remoteAt, let up = remoteUptime else { return true }
        return -at.timeIntervalSinceNow > 300 || ProcessInfo.processInfo.systemUptime - up > 300
    }
    /// While Plus is for sale, the answer is asked again once it is 5 minutes old (spec 24), so an open
    /// screen (Profile's Start free trial) follows the switch without a reload or a return to the app.
    private var recheck: Task<Void, Never>?
    private let cacheKey = "entitlementCache"
    private let forSaleKey = "plusForSale"
    /// Whether Plus was for sale when the server last answered; free when it never has.
    private var lastForSale: Bool {
        get { UserDefaults.standard.bool(forKey: forSaleKey) }
        set { UserDefaults.standard.set(newValue, forKey: forSaleKey) }
    }

    var server: URL? { ServerConfig.base }
    private var auth: SupabaseAuth? {
        guard let r = remote, r.billing || r.accounts == true, let u = r.supabaseUrl.flatMap(URL.init(string:)), let k = r.supabaseKey else { return nil }
        return SupabaseAuth(url: u, key: k)
    }

    // MARK: Loading

    /// Bumped by every reload: only the newest one's answer is used, so a slow older `/api/me` cannot
    /// bring back a lock a newer config answer cleared.
    private var reloads = 0
    /// Bumped by sign in, sign out and account deletion. Work begun under an earlier session never writes
    /// the session, the entitlement cache or the state afterwards (a late refresh cannot undo Sign out).
    private(set) var epoch = 0
    /// Config answers count in the order they were asked for: an older one that arrives late is ignored.
    private var configAsked = 0
    private var configUsed = 0
    /// `/api/me` answers count in the order they were asked for, for the offline entitlement cache.
    private var meAsked = 0
    private var meUsed = 0

    func reload() async {
        reloads += 1
        let mine = reloads
        let era = epoch
        defer { loaded = true }
        let next = await freshState(era)
        if mine == reloads, era == epoch { state = next }
    }

    /// `era`: the account epoch when the reload began; nothing stored is changed once it has moved on.
    private func freshState(_ era: Int) async -> AccountState {
        guard let server else { return .billingOff }
        // Asked again every few minutes, so a change on the server (Plus going on or off sale) reaches a running app.
        if remote == nil || configStale { await refreshConfig(server) }
        guard let remote else {
            // Server unreachable: use the cached answer for a signed-in user.
            if let s = Keychain.session {
                return AccountState(billingOn: true, signedIn: true, userId: s.userId, email: s.email,
                                    entitlement: Billing.offline(cached, userId: s.userId) ?? Self.none, plusForSale: lastForSale)
            } else if lastForSale {
                // Plus was for sale when the server last answered: still locked offline, as when signed in.
                return AccountState(billingOn: true, signedIn: false, entitlement: Self.none, plusForSale: true)
            }
            return .billingOff
        }
        guard remote.billing || remote.accounts == true else { return .billingOff }
        guard let checked = await checkedSession(era) else {
            return AccountState(billingOn: true, signedIn: false, entitlement: Self.none, plusForSale: self.remote?.billing ?? remote.billing)
        }
        return await fetchMe(checked.session, unrenewed: checked.unrenewed, era: era)
    }

    static let none = Entitlement(active: false, status: "none")

    @discardableResult
    private func refreshConfig(_ server: URL) async -> ServerConfig.Remote? {
        configAsked += 1
        let mine = configAsked
        guard let fresh = await ServerConfig.fetch(server) else {
            // No answer while the last one (over 5 minutes old) said Plus was for sale: asked again in 30
            // seconds, so a lock the server has lifted meanwhile does not stay up until something else
            // asks (spec 24). A fresher answer keeps its own 5-minute re-check.
            if mine > configUsed, configStale, remote?.billing == true || lastForSale { askAgain(after: 30) }
            return nil
        }
        // A newer answer is already in use: this one is out of date.
        guard mine > configUsed else { return remote }
        configUsed = mine
        remote = fresh
        remoteAt = Date()
        remoteUptime = ProcessInfo.processInfo.systemUptime
        lastForSale = fresh.billing
        recheck?.cancel()
        if fresh.billing { askAgain(after: 301) }
        // Off sale unlocks at once; the rest of the account (sign-in, entitlement) catches up after.
        if !fresh.billing, state.plusForSale { state.plusForSale = false }
        return fresh
    }

    /// Reloads after `seconds`. Only the wait can be canceled (by a newer re-check): once the reload
    /// begins, the task lets go of `recheck`, so a re-check scheduled during it never cancels its requests.
    private func askAgain(after seconds: UInt64) {
        recheck?.cancel()
        recheck = Task { [weak self] in
            try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
            guard !Task.isCancelled, let self else { return }
            self.recheck = nil
            await self.reload()
        }
    }

    /// Asks the server right before a purchase or restore whether Plus is for sale (spec 24). An app
    /// left open cannot start a purchase the server stopped selling; with no answer, nothing is bought.
    func confirmForSale() async -> Bool {
        guard let server, let fresh = await refreshConfig(server) else { return false }
        if !fresh.billing { Task { await reload() } }
        return fresh.billing
    }

    /// A token with less than this left is renewed before it is used.
    private static let renewAhead: TimeInterval = 120

    private func validSession(_ asOf: Int? = nil) async -> AuthSession? { await checkedSession(asOf)?.session }

    /// The session to use. `unrenewed`: it was due, and Supabase couldn't renew it just now.
    private func checkedSession(_ asOf: Int? = nil) async -> (session: AuthSession, unrenewed: Bool)? {
        let era = asOf ?? epoch
        guard era == epoch, var s = Keychain.session else { return nil }
        if s.expiresAt.timeIntervalSinceNow < Self.renewAhead, let auth {
            do {
                s = try await auth.refresh(s)
                // Signed out, or in as someone else, meanwhile: this session is gone, so it is not saved back.
                guard era == epoch else { return nil }
                Keychain.session = s
            } catch SupabaseAuth.AuthError.invalid {
                if era == epoch { Keychain.session = nil }
                return nil
            } catch {
                // Offline: keep it, the server call below falls back to the cache.
                return era == epoch ? (s, true) : nil
            }
        }
        return (s, false)
    }

    private var cached: Billing.Cached? {
        get { UserDefaults.standard.data(forKey: cacheKey).flatMap { try? JSONDecoder().decode(Billing.Cached.self, from: $0) } }
        set { UserDefaults.standard.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: cacheKey) }
    }

    /// `era`: the account epoch the caller began under (a reload, or a purchase being recorded).
    private func fetchMe(_ s: AuthSession, unrenewed: Bool, era: Int) async -> AccountState {
        struct Me: Decodable { struct U: Decodable { var id: String; var email: String? }; var user: U; var entitlement: Billing.WireEntitlement }
        // Read when the answer arrives, not when it was asked for: the config may have changed meanwhile.
        var forSale: Bool { remote?.billing ?? lastForSale }
        var offline: AccountState {
            AccountState(billingOn: true, signedIn: true, userId: s.userId, email: s.email,
                         entitlement: Billing.offline(cached, userId: s.userId) ?? Self.none, plusForSale: forSale)
        }
        guard let server else { return offline }
        meAsked += 1
        let asked = meAsked
        var r = URLRequest(url: server.appendingPathComponent("api/me"))
        r.timeoutInterval = 15
        r.setValue("Bearer \(s.accessToken)", forHTTPHeaderField: "Authorization")
        guard let (data, resp) = try? await URLSession.shared.data(for: r), let http = resp as? HTTPURLResponse else { return offline }
        // An answer about a session that has since been signed out (or replaced) changes nothing stored.
        // Only the newest answer for the current session changes what is stored. A 401 signs out only
        // when no newer check is on its way (that one answers for the session).
        let current = era == epoch && asked > meUsed
        if current { meUsed = asked }
        if http.statusCode == 401 {
            // Turning away a token that was due says nothing about the session. The next renewal settles it.
            guard !unrenewed else { return offline }
            if current, asked == meAsked {
                Keychain.session = nil
                cached = nil
            }
            return AccountState(billingOn: true, signedIn: false, entitlement: Self.none, plusForSale: forSale)
        }
        guard http.statusCode == 200, let me = try? JSONDecoder().decode(Me.self, from: data) else { return offline }
        if current { cached = Billing.Cached(entitlement: me.entitlement, userId: me.user.id, fetchedAt: ISO.now()) }
        return AccountState(billingOn: true, signedIn: true, userId: me.user.id, email: me.user.email ?? s.email, entitlement: me.entitlement.entitlement, plusForSale: forSale)
    }

    // MARK: Sign in (spec 12.1)

    enum Mode { case create, signIn }

    /// What the sign-in screen says for an error.
    static func message(for error: SupabaseAuth.AuthError) -> String {
        switch error {
        case .alreadyExists: return "That email already has an account. Sign in instead."
        case .wrongCredentials, .invalid: return "Wrong email or password."
        case .weakPassword: return "Use at least 8 characters."
        case .rateLimited: return "Too many tries. Wait a minute and try again."
        case .network, .server: return "Could not reach OpenStudy. Check your connection."
        }
    }

    /// Checks the form before it goes to the server. Returns a message, or nil when it can be sent.
    static func check(email: String, password: String) -> String? {
        let e = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard e.contains("@"), e.contains(".") else { return "Enter your email address." }
        guard password.count >= SupabaseAuth.minPassword else { return "Use at least 8 characters." }
        return nil
    }

    /// Creates the account or signs in. Returns a message to show, or nil when signed in.
    func submit(_ mode: Mode, email: String, password: String) async -> String? {
        if let problem = Self.check(email: email, password: password) { return problem }
        let e = email.trimmingCharacters(in: .whitespacesAndNewlines)
        // Through refreshConfig, like every other ask: an answer that arrives after a newer one is not
        // used, and the one used is timed and re-checked (spec 24).
        if remote == nil, let server { await refreshConfig(server) }
        guard let auth else { return "Could not reach OpenStudy. Check your connection." }
        do {
            let s = mode == .create ? try await auth.signUp(email: e, password: password) : try await auth.signIn(email: e, password: password)
            Keychain.session = s
            epoch += 1
            // Whoever signs in with the password knows it: there is nothing left to ask.
            if UserDefaults.standard.string(forKey: Self.offerKey) == s.userId { passwordAnswered() }
            if mode == .create { welcome(s) }
            await reload()
            return nil
        } catch let error as SupabaseAuth.AuthError {
            return Self.message(for: error)
        } catch {
            return Self.message(for: .server)
        }
    }

    /// Signs in with Apple, creating the account the first time (spec 54.8). Returns a message to show, or nil when
    /// signed in.
    func signInWithApple(idToken: String, nonce: String) async -> String? {
        if remote == nil, let server { await refreshConfig(server) }
        guard let auth else { return "Could not reach OpenStudy. Check your connection." }
        do {
            let r = try await auth.signInWithApple(idToken: idToken, nonce: nonce)
            Keychain.session = r.session
            epoch += 1
            if r.isNew { welcome(r.session) }
            if r.hadPassword { UserDefaults.standard.set(r.session.userId, forKey: Self.offerKey) }
            offerPassword = Self.unanswered
            await reload()
            return nil
        } catch SupabaseAuth.AuthError.network, SupabaseAuth.AuthError.rateLimited {
            return "Could not reach OpenStudy. Check your connection."
        } catch { return "Could not sign in with Apple. Try your email instead." }
    }

    /// Apple just opened an account that was made with a password before. An address is not checked when an
    /// account is made with a password, so its owner is told, and can set a new one, which signs out everyone else.
    /// It stays until it is answered, also when the app is closed on it. Until then nothing of the library here goes
    /// to the account and nothing comes from it: whoever made the account could read along.
    @Published private(set) var offerPassword = AccountController.unanswered
    private var leftOpen = AccountController.unanswered
    /// The account it is kept for.
    private static let offerKey = "offerPasswordFor"
    private static var unanswered: Bool { Keychain.session.map { UserDefaults.standard.string(forKey: offerKey) == $0.userId } ?? false }

    /// A new password was set, or the old one stays.
    func passwordAnswered() {
        UserDefaults.standard.removeObject(forKey: Self.offerKey)
        offerPassword = false
    }
    /// Whether the app was closed on it last time. True once: Home asks again.
    func asksPasswordAgain() -> Bool {
        defer { leftOpen = false }
        return leftOpen && offerPassword
    }
    #if DEBUG
    func debugOfferPassword() { offerPassword = true }
    #endif

    /// Sets the password this account signs in to the website with. Returns a message to show, or nil when it is set.
    func setPassword(_ password: String) async -> String? {
        guard password.count >= SupabaseAuth.minPassword else { return Self.message(for: .weakPassword) }
        guard let auth, let s = await validSession() else { return "Could not reach OpenStudy. Check your connection." }
        do { try await auth.setPassword(password, session: s); passwordAnswered(); return nil } catch SupabaseAuth.AuthError.weakPassword {
            return "Choose a longer password that is harder to guess."
        } catch SupabaseAuth.AuthError.invalid {
            return "That password did not work. Use a different one from the last, with at least 8 characters."
        } catch { return "Could not reach OpenStudy. Check your connection." }
    }

    /// `POST /api/welcome`: the server sends the welcome email once. Never blocks sign-up.
    private func welcome(_ s: AuthSession) {
        guard let server else { return }
        var r = URLRequest(url: server.appendingPathComponent("api/welcome"))
        r.httpMethod = "POST"
        r.timeoutInterval = 20
        r.setValue("Bearer \(s.accessToken)", forHTTPHeaderField: "Authorization")
        Task.detached { _ = try? await URLSession.shared.data(for: r) }
    }

    /// `POST /api/auth/reset`. Returns what to show.
    func resetPassword(email: String) async -> String {
        let e = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard e.contains("@"), e.contains(".") else { return "Enter your email address first." }
        guard let server else { return "Could not reach OpenStudy. Check your connection." }
        var r = URLRequest(url: server.appendingPathComponent("api/auth/reset"))
        r.httpMethod = "POST"
        r.timeoutInterval = 20
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try? JSONEncoder().encode(["email": e])
        guard let (_, resp) = try? await URLSession.shared.data(for: r), let http = resp as? HTTPURLResponse else {
            return "Could not reach OpenStudy. Check your connection."
        }
        if http.statusCode == 503 { return "Password reset by email is not set up yet. Write to support." }
        if http.statusCode == 200 { return "If that email has an account, we sent a link to reset the password." }
        return "Could not reach OpenStudy. Check your connection."
    }

    /// The current access token (refreshed when needed), for calls that work signed in or out.
    func accessToken() async -> String? { await validSession()?.accessToken }

    // MARK: The library saved from the web (spec 29, spec 31)

    enum AccountCopy { case copy(userId: String, Library), none(userId: String), signedOut, failed }

    /// This iPhone is still signed in to this account: no sign-out here, no sign-out the server reported
    /// (a 401), and no other sign-in since.
    func isSignedIn(as userId: String) -> Bool { Keychain.session?.userId == userId }

    /// The library this account saved from the web, read with the account's own token: the table's
    /// row-level security lets only its owner read it. Signed out, or signed in as someone else while
    /// it was read, it is `signedOut`, so another account's library never comes in.
    func readAccountCopy() async -> AccountCopy {
        let era = epoch
        if remote == nil, let server { await refreshConfig(server) }
        guard era == epoch else { return .signedOut }
        guard let r = remote, let base = r.supabaseUrl.flatMap(URL.init(string:)), let key = r.supabaseKey else { return .failed }
        guard let s = await validSession(era) else { return .signedOut }
        var c = URLComponents(url: base.appendingPathComponent("rest/v1/library_backups"), resolvingAgainstBaseURL: false)
        c?.queryItems = [URLQueryItem(name: "select", value: "library"), URLQueryItem(name: "user_id", value: "eq.\(s.userId)")]
        guard let url = c?.url else { return .failed }
        var req = URLRequest(url: url)
        req.timeoutInterval = 30
        req.setValue(key, forHTTPHeaderField: "apikey")
        req.setValue("Bearer \(s.accessToken)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, resp) = try? await URLSession.shared.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200,
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return era == epoch ? .failed : .signedOut }
        guard era == epoch else { return .signedOut }
        guard let row = rows.first else { return .none(userId: s.userId) }
        guard let raw = row["library"], JSONSerialization.isValidJSONObject(raw),
              let json = try? JSONSerialization.data(withJSONObject: raw), let copy = try? Library.decode(json) else { return .failed }
        return .copy(userId: s.userId, copy)
    }

    // MARK: Saving the library to the account (spec 35)

    /// The account's saved copy as it is stored, for a save: its JSON and version (spec 29), read with the
    /// account's own token. `versionOnly` reads just the version, so an unchanged copy is not read again.
    enum StoredCopy { case copy(userId: String, json: [String: Any]?, version: Int), none(userId: String), signedOut, failed }

    func readStoredCopy(versionOnly: Bool) async -> StoredCopy {
        let era = epoch
        guard let (s, req) = await backupsRequest(era, query: [URLQueryItem(name: "select", value: versionOnly ? "version" : "library,version")]) else {
            return era == epoch && Keychain.session != nil ? .failed : .signedOut
        }
        guard let (data, resp) = try? await URLSession.shared.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200,
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return era == epoch ? .failed : .signedOut }
        guard era == epoch, isSignedIn(as: s.userId) else { return .signedOut }
        guard let row = rows.first else { return .none(userId: s.userId) }
        guard let version = (row["version"] as? NSNumber)?.intValue, version >= 1 else { return .failed }
        if versionOnly { return .copy(userId: s.userId, json: nil, version: version) }
        guard let json = row["library"] as? [String: Any] else { return .failed }
        return .copy(userId: s.userId, json: json, version: version)
    }

    enum CopyWrite: Equatable { case saved, conflict, cancelled, signedOut, failed }

    /// Saves `library` (JSON) as the account's next version if its copy is still at `prev` (nil: none yet);
    /// `conflict` when another device saved first. Only for `userId`, still signed in.
    func writeStoredCopy(_ library: Data, pages: Int, prev: Int?, userId: String,
                         maySend: () -> Bool) async -> CopyWrite {
        let era = epoch
        guard isSignedIn(as: userId) else { return .signedOut }
        guard let libraryJSON = try? JSONSerialization.jsonObject(with: library) else { return .failed }
        let row: [String: Any] = ["library": libraryJSON, "pages": pages, "saved_at": ISO.now(), "version": (prev ?? 0) + 1]
        let query = prev.map { [URLQueryItem(name: "user_id", value: "eq.\(userId)"), URLQueryItem(name: "version", value: "eq.\($0)"), URLQueryItem(name: "select", value: "version")] } ?? []
        guard let (s, request) = await backupsRequest(era, query: query) else { return Keychain.session == nil || era != epoch ? .signedOut : .failed }
        guard s.userId == userId else { return .signedOut }
        guard maySend() else { return .cancelled }
        var body = row
        if prev == nil { body["user_id"] = userId }
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return .failed }
        var req = request
        req.httpMethod = prev == nil ? "POST" : "PATCH"
        req.httpBody = data
        req.timeoutInterval = 60
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(prev == nil ? "return=minimal" : "return=representation", forHTTPHeaderField: "Prefer")
        guard let (out, resp) = try? await URLSession.shared.data(for: req), let code = (resp as? HTTPURLResponse)?.statusCode else { return .failed }
        guard era == epoch else { return .signedOut }
        if prev == nil {
            // Another device saved the first copy a moment earlier.
            if code == 409 { return .conflict }
            return (200..<300).contains(code) ? .saved : .failed
        }
        guard code == 200, let rows = try? JSONSerialization.jsonObject(with: out) as? [[String: Any]] else { return .failed }
        return rows.isEmpty ? .conflict : .saved
    }

    /// A request to the account's row in `library_backups`, with the account's own token.
    private func backupsRequest(_ era: Int, query: [URLQueryItem]) async -> (AuthSession, URLRequest)? {
        if remote == nil, let server { await refreshConfig(server) }
        guard era == epoch, let r = remote, let base = r.supabaseUrl.flatMap(URL.init(string:)), let key = r.supabaseKey else { return nil }
        guard let s = await validSession(era) else { return nil }
        var c = URLComponents(url: base.appendingPathComponent("rest/v1/library_backups"), resolvingAgainstBaseURL: false)
        let items = query.contains { $0.name == "user_id" } || query.isEmpty ? query : query + [URLQueryItem(name: "user_id", value: "eq.\(s.userId)")]
        c?.queryItems = items.isEmpty ? nil : items
        guard let url = c?.url else { return nil }
        var req = URLRequest(url: url)
        req.timeoutInterval = 30
        req.setValue(key, forHTTPHeaderField: "apikey")
        req.setValue("Bearer \(s.accessToken)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        return (s, req)
    }

    // MARK: What the account's assistants saved (specs 43 and 54)

    /// Rows of one of the account's own tables, read with its own token: row-level security lets only the
    /// owner read them. Nil when they could not be read, or the account changed meanwhile.
    func ownRows<T: Decodable>(_ type: T.Type, table: String, query: [URLQueryItem], userId: String) async -> T? {
        guard let (era, req) = await ownRequest("rest/v1/\(table)", query: query + [URLQueryItem(name: "user_id", value: "eq.\(userId)")], userId: userId) else { return nil }
        guard let (data, resp) = try? await URLSession.shared.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        guard era == epoch, isSignedIn(as: userId) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    /// Takes a fact an assistant saved out of the account, so no device adds it again (spec 51). True once
    /// the account has no such row.
    func forgetFact(rowId: String) async -> Bool {
        guard let userId = Keychain.session?.userId, let (_, request) = await ownRequest("rest/v1/rpc/remember_forget_row", query: [], userId: userId) else { return false }
        var req = request
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONEncoder().encode(["p_row": rowId])
        guard let (data, resp) = try? await URLSession.shared.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200 else { return false }
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) == "true"
    }

    private func ownRequest(_ path: String, query: [URLQueryItem], userId: String) async -> (era: Int, URLRequest)? {
        let era = epoch
        if remote == nil, let server { await refreshConfig(server) }
        guard era == epoch, let r = remote, let base = r.supabaseUrl.flatMap(URL.init(string:)), let key = r.supabaseKey else { return nil }
        guard let s = await validSession(era), s.userId == userId else { return nil }
        var c = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)
        if !query.isEmpty {
            c?.queryItems = query
            // A saved time carries "+00:00": the plus is a plus, not a space.
            let encoded = c?.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            c?.percentEncodedQuery = encoded
        }
        guard let url = c?.url else { return nil }
        var req = URLRequest(url: url)
        req.timeoutInterval = 30
        req.setValue(key, forHTTPHeaderField: "apikey")
        req.setValue("Bearer \(s.accessToken)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        return (era, req)
    }

    // MARK: Your assistants (spec 54.8)

    /// The account's assistant key: when it was last used and what it may do, never the key itself.
    struct AssistantKey: Decodable, Equatable { var createdAt: String; var lastUsedAt: String?; var canStudy: Bool }
    /// An assistant connected by signing in.
    struct ConnectedAssistant: Decodable, Equatable, Identifiable { var id: String; var name: String; var lastUsedAt: String? }
    struct Assistants: Equatable { var key: AssistantKey?; var connected: [ConnectedAssistant] }

    /// What may read this account and write to it, or nil when the server could not say.
    func assistants() async -> Assistants? {
        struct Key: Decodable { var key: AssistantKey? }
        struct Connected: Decodable { var assistants: [ConnectedAssistant] }
        guard let k = await api("api/remember/key", as: Key.self), let c = await api("api/oauth/connected", as: Connected.self) else { return nil }
        return Assistants(key: k.key, connected: c.assistants)
    }

    /// Lets the assistant key read the account's pages and write lessons, or stops it. True once the server has it.
    func letKeyStudy(_ on: Bool) async -> Bool {
        struct Saved: Decodable { var canStudy: Bool }
        return await api("api/remember/key", method: "PATCH", body: ["canStudy": on], as: Saved.self)?.canStudy == on
    }

    /// Disconnects an assistant: it has no access from this moment.
    func disconnect(_ id: String) async -> Bool {
        struct Gone: Decodable { var disconnected: Bool }
        return await api("api/oauth/connected", query: [URLQueryItem(name: "id", value: id)], method: "DELETE", as: Gone.self)?.disconnected == true
    }

    /// What the OpenStudy server answers this account, or nil.
    private func api<T: Decodable>(_ path: String, query: [URLQueryItem] = [], method: String = "GET", body: [String: Bool]? = nil, as type: T.Type) async -> T? {
        guard let server, let s = await validSession() else { return nil }
        let at = server.appendingPathComponent(path)
        var r = URLRequest(url: query.isEmpty ? at : at.appending(queryItems: query))
        r.httpMethod = method
        r.timeoutInterval = 20
        r.setValue("Bearer \(s.accessToken)", forHTTPHeaderField: "Authorization")
        if let body {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try? JSONEncoder().encode(body)
        }
        guard let (data, resp) = try? await URLSession.shared.data(for: r), (resp as? HTTPURLResponse)?.statusCode == 200, isSignedIn(as: s.userId) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    func signOut() async {
        // Signed out here first, so nothing still on its way (a refresh, a reload) can sign this back in.
        let s = Keychain.session
        Keychain.session = nil
        cached = nil
        epoch += 1
        offerPassword = false
        state = AccountState(billingOn: state.billingOn, signedIn: false, entitlement: Self.none, plusForSale: state.plusForSale)
        if let s { await auth?.signOut(s) }
    }

    /// Deletes the server account (the library on this iPhone stays). App Store subscriptions must be
    /// canceled in Settings; the caller says so before asking.
    func deleteAccount() async -> Bool {
        let era = epoch
        guard let server, let s = await validSession(era) else { return false }
        var r = URLRequest(url: server.appendingPathComponent("api/me"))
        r.httpMethod = "DELETE"
        r.setValue("Bearer \(s.accessToken)", forHTTPHeaderField: "Authorization")
        guard let (_, resp) = try? await URLSession.shared.data(for: r), (resp as? HTTPURLResponse)?.statusCode == 200 else { return false }
        // Deleted. If someone else signed in meanwhile, their session stays.
        guard era == epoch else { return true }
        Keychain.session = nil
        cached = nil
        epoch += 1
        state = AccountState(billingOn: true, signedIn: false, entitlement: Self.none, plusForSale: state.plusForSale)
        return true
    }

    // MARK: App Store

    enum TransactionResult: Equatable { case ok, otherAccount, failed }

    /// Sends a verified-on-device StoreKit transaction to the server, which verifies it again with
    /// Apple's certificates and records it on this account.
    func record(jws: String) async -> TransactionResult {
        let era = epoch
        guard let server, let (s, unrenewed) = await checkedSession(era) else { return .failed }
        var r = URLRequest(url: server.appendingPathComponent("api/apple/transaction"))
        r.httpMethod = "POST"
        r.timeoutInterval = 20
        r.setValue("Bearer \(s.accessToken)", forHTTPHeaderField: "Authorization")
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try? JSONEncoder().encode(["jws": jws])
        guard let (_, resp) = try? await URLSession.shared.data(for: r), let http = resp as? HTTPURLResponse else { return .failed }
        if http.statusCode == 409 { return .otherAccount }
        guard http.statusCode == 200 else { return .failed }
        // The server has it: show it, newest of all (a reload still on its way does not replace it),
        // unless the account changed meanwhile (Sign out), when nothing is shown for the old one.
        guard era == epoch else { return .ok }
        let next = await fetchMe(s, unrenewed: unrenewed, era: era)
        guard era == epoch else { return .ok }
        reloads += 1
        state = next
        return .ok
    }
}
