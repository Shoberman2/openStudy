import XCTest
@testable import OpenStudy

/// Your assistants in Profile (spec 54.8), with the server's answers replaced. The answers are the ones
/// web/src/app/api/remember/key and api/oauth/connected give.
@MainActor
final class AssistantsTests: XCTestCase {
    private var before: AuthSession?
    private var asked: [String] = []

    override func setUp() async throws {
        before = Keychain.session
        Keychain.session = AuthSession(accessToken: "token", refreshToken: "r", expiresAt: Date().addingTimeInterval(3600), userId: "u1", email: "me@x.com")
        URLProtocol.registerClass(Answers.self)
    }

    override func tearDown() async throws {
        URLProtocol.unregisterClass(Answers.self)
        Answers.of = { _ in nil }
        Keychain.session = before
    }

    private func answer(_ of: @escaping (String) -> (Int, String)?) {
        Answers.of = { r in
            // The app itself is running too, and asks for other things.
            guard let path = r.url?.path, ["/api/remember/key", "/api/oauth/connected"].contains(path) else { return nil }
            let line = [r.httpMethod, r.url.map { $0.path + ($0.query.map { "?" + $0 } ?? "") }, Answers.body(of: r)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
            XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer token", line)
            DispatchQueue.main.sync { self.asked.append(line) }
            return of(line)
        }
    }

    func testWhatMayReadTheAccountAndHowItIsStopped() async throws {
        answer { line in
            switch line {
            case "GET /api/remember/key": return (200, #"{"key":{"createdAt":"2026-12-05T12:00:00.123456+00:00","lastUsedAt":"2026-12-26T10:11:12.123456+00:00","canStudy":false}}"#)
            case "GET /api/oauth/connected": return (200, #"{"assistants":[{"id":"a1","name":"ChatGPT","scopes":["facts","study"],"createdAt":"2026-12-26T10:00:00+00:00","lastUsedAt":null}]}"#)
            case #"PATCH /api/remember/key {"canStudy":true}"#: return (200, #"{"canStudy":true}"#)
            case "DELETE /api/oauth/connected?id=a1": return (200, #"{"disconnected":true}"#)
            default: return (404, "{}")
            }
        }
        let account = AccountController(), now = await account.assistants(), found = try XCTUnwrap(now)
        XCTAssertEqual(found.key?.canStudy, false)
        XCTAssertNotNil(found.key?.lastUsedAt.flatMap(SupabaseAuth.date))
        XCTAssertEqual(found.connected, [.init(id: "a1", name: "ChatGPT", lastUsedAt: nil)])
        let saved = await account.letKeyStudy(true), gone = await account.disconnect("a1")
        XCTAssertTrue(saved)
        XCTAssertTrue(gone)
        XCTAssertEqual(asked.suffix(2), [#"PATCH /api/remember/key {"canStudy":true}"#, "DELETE /api/oauth/connected?id=a1"])
    }

    func testAnAccountWithoutAnyAndAServerThatCannotSay() async {
        answer { $0.contains("key") ? (200, #"{"key":null}"#) : (200, #"{"assistants":[]}"#) }
        let account = AccountController(), none = await account.assistants()
        XCTAssertEqual(none, .init(key: nil, connected: []))
        for failure in [(500, #"{"error":"server"}"#), (404, #"{"error":"no_key"}"#), nil] as [(Int, String)?] {
            answer { _ in failure }
            let unknown = await account.assistants(), saved = await account.letKeyStudy(true), gone = await account.disconnect("a1")
            XCTAssertNil(unknown)
            XCTAssertFalse(saved)
            XCTAssertFalse(gone)
        }
    }

    func testAnAnswerForSomebodyWhoSignedOutMeanwhileIsNotShown() async {
        answer { line in
            if line.contains("connected") { DispatchQueue.main.sync { Keychain.session = nil } }
            return line.contains("key") ? (200, #"{"key":null}"#) : (200, #"{"assistants":[]}"#)
        }
        let late = await AccountController().assistants()
        XCTAssertNil(late)
    }
}
