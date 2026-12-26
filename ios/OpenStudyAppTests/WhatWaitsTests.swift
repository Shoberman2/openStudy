import XCTest
@testable import OpenStudy

/// What the account waits for (spec 54.4, 54.8): the password question, and the end of a drill.
@MainActor
final class WhatWaitsTests: XCTestCase {
    private var before: AuthSession?
    private var store: Store!
    private var dir: URL!
    /// The account's own addresses asked for, in order.
    nonisolated(unsafe) private static var asked: [String] = []
    /// The library in the account, and what an assistant sent.
    nonisolated(unsafe) private static var copy: String?
    nonisolated(unsafe) private static var rows = "[]"
    private let defaults = ["offerPasswordFor", "accountSave.u1", "accountSync.lastAccount", "accountBroughtIn.u1", "studyInbox.u1", "rememberInbox.u1"]

    override func setUp() async throws {
        before = Keychain.session
        await AccountController.shared.signOut()
        for key in defaults { UserDefaults.standard.removeObject(forKey: key) }
        Self.asked = []; Self.copy = nil; Self.rows = "[]"
        URLProtocol.registerClass(Answers.self)
        Answers.of = { r in
            let path = r.url?.path ?? "", versionOnly = r.url?.query?.contains("select=version&") ?? false || r.url?.query?.hasSuffix("select=version") ?? false
            if path.hasPrefix("/rest/v1/") { Self.asked.append("\(r.httpMethod ?? "") \(path.dropFirst("/rest/v1/".count))") }
            switch path {
            case "/api/config": return (200, #"{"billing":false,"accounts":true,"supabaseUrl":"https://supabase.test","supabaseKey":"key"}"#)
            case "/auth/v1/token": return (200, #"{"access_token":"a","refresh_token":"r","expires_in":3600,"user":{"id":"u1","email":"me@x.com","created_at":"2026-10-20T09:00:00.1Z","last_sign_in_at":"2026-12-26T12:00:01.2Z","identities":[{"provider":"email","created_at":"2026-10-20T09:00:00.1Z"},{"provider":"apple","created_at":"2026-12-26T12:00:01.1Z"}]}}"#)
            case "/api/me": return (200, #"{"user":{"id":"u1","email":"me@x.com"},"entitlement":{"active":true,"status":"comp"}}"#)
            case "/rest/v1/library_backups":
                if r.httpMethod == "POST" { return (201, "") }
                if r.httpMethod == "PATCH" { return (200, #"[{"version":2}]"#) }
                guard let copy = Self.copy else { return (200, "[]") }
                return (200, versionOnly ? #"[{"version":1}]"# : #"[{"version":1,"library":\#(copy)}]"#)
            case "/rest/v1/study_inbox": return (200, Self.rows)
            case "/rest/v1/remember_inbox", "/rest/v1/remember_forgotten": return (200, "[]")
            default: return (200, "{}")
            }
        }
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("waits-\(UUID().uuidString)")
        store = Store(persist: true, directory: dir)
        store.library.profile.onboarded = true
        store.library.projects = [Project(id: "p", title: "The Red Mirror", color: .blue)]
        store.library.pages = [Page(id: "page", projectId: "p", kind: "screenshot", text: "A page only this iPhone has.")]
        store.accountSaver.store = store
        InboxReader.shared.store = store
    }

    override func tearDown() async throws {
        await AccountController.shared.signOut()
        URLProtocol.unregisterClass(Answers.self)
        Answers.of = { _ in nil }
        for key in defaults { UserDefaults.standard.removeObject(forKey: key) }
        InboxReader.shared.store = nil
        try? FileManager.default.removeItem(at: dir)
        Keychain.session = before
    }

    private func signIn(answered: Bool) async {
        let problem = await AccountController.shared.signInWithApple(idToken: "t", nonce: "n")
        XCTAssertNil(problem)
        XCTAssertTrue(AccountController.shared.offerPassword)
        if answered { AccountController.shared.passwordAnswered() }
        XCTAssertTrue(AccountController.shared.state.signedIn)
    }

    /// Until `done`, at most five seconds.
    private func wait(_ done: () -> Bool) async {
        for _ in 0..<100 where !done() { try? await Task.sleep(for: .milliseconds(50)) }
    }

    func testNothingLeavesOrArrivesWhileThePasswordIsInQuestion() async {
        await signIn(answered: false)
        await store.accountSaver.requestSync().value
        store.accountSaver.saveInBackground()
        let line = await store.accountSaver.bringInManually()
        InboxReader.shared.check()
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertNil(line)
        XCTAssertEqual(Self.asked, [], "Whoever made the account could read what went there")
        XCTAssertNil(store.accountSaver.status)

        AccountController.shared.passwordAnswered()
        await store.accountSaver.requestSync().value
        XCTAssertEqual(store.accountSaver.status, .saved)
        XCTAssertTrue(Self.asked.contains("POST library_backups"))
    }

    func testSigningInWithThePasswordAnswersTheQuestion() async {
        await signIn(answered: false)
        await AccountController.shared.signOut()
        let problem = await AccountController.shared.submit(.signIn, email: "me@x.com", password: "the old password")
        XCTAssertNil(problem)
        XCTAssertFalse(AccountController.shared.offerPassword)
        XCTAssertFalse(AccountController().offerPassword, "Nor the next time the app starts")
    }

    func testADrillKeepsTheQuestionsItBeganWith() async throws {
        var theirs = Library()
        theirs.projects = [Project(id: "q", title: "From the website", color: .red)]
        Self.copy = String(decoding: try theirs.encoded(), as: UTF8.self)
        Self.rows = #"[{"id":"11111111-0000-4000-8000-000000000001","kind":"lessons","created_at":"2026-12-26T10:00:00.5+00:00","body":{"setId":"p","pageIds":["page"],"themes":[{"title":"Defining Us","idea":"A leader wins by defining who we are.","teach":"It is explained here.","questions":[{"form":"recall","question":"How does a leader win?","answer":"By defining who we are."}]}]}}]"#
        store.session = SessionLaunch(exercises: [], title: "Practice")
        let own = store.library
        await signIn(answered: true)
        await store.accountSaver.requestSync().value
        InboxReader.shared.check()
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(store.library, own)
        XCTAssertFalse(Self.asked.contains("GET study_inbox"))

        // Over: both come in by themselves. The app these tests run in follows the same account with a library of its
        // own, and shares this record of the last step with it.
        UserDefaults.standard.removeObject(forKey: "accountSave.u1")
        store.session = nil
        await wait { store.library.projects.count == 2 && store.library.lessons.contains(where: \.isWritten) }
        XCTAssertEqual(store.library.projects.map(\.id), ["p", "q"])
        XCTAssertEqual(store.library.lessons.map(\.title), ["Defining Us"])
        XCTAssertEqual(store.library.pages.map(\.id), ["page"])
    }
}
