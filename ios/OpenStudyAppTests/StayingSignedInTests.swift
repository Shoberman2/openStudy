import XCTest
@testable import OpenStudy

/// What signs this iPhone out (spec 11.4), with the server's and Supabase's answers replaced.
@MainActor
final class StayingSignedInTests: XCTestCase {
    private var before: AuthSession?

    override func setUp() async throws {
        before = Keychain.session
        URLProtocol.registerClass(Answers.self)
    }

    override func tearDown() async throws {
        URLProtocol.unregisterClass(Answers.self)
        Answers.of = { _ in nil }
        Keychain.session = before
    }

    /// `renewal`: Supabase's answer to a renewal (nil: none). `me`: the server's, by access token.
    private func answer(renewal: (Int, String)?, me: @escaping (String) -> Int) {
        Answers.of = { r in
            switch r.url?.path {
            case "/api/config": return (200, #"{"billing":false,"accounts":true,"supabaseUrl":"https://supabase.test","supabaseKey":"key"}"#)
            case "/auth/v1/token": return renewal
            case "/api/me":
                let token = r.value(forHTTPHeaderField: "Authorization")?.replacingOccurrences(of: "Bearer ", with: "") ?? ""
                return (me(token), #"{"user":{"id":"u1","email":"me@x.com"},"entitlement":{"active":true,"status":"comp"}}"#)
            default: return (404, "{}")
            }
        }
    }

    private func signedIn(for seconds: TimeInterval) -> AuthSession {
        let s = AuthSession(accessToken: "old", refreshToken: "r1", expiresAt: Date().addingTimeInterval(seconds), userId: "u1", email: "me@x.com")
        Keychain.session = s
        XCTAssertNotNil(Keychain.session, "This build can't reach the keychain. It has to be signed.")
        return s
    }

    func testARenewalSupabaseCouldntDoSignsNobodyOut() async {
        // No answer, too many requests, down, or something in front of Supabase Auth.
        let failures: [(Int, String)?] = [
            nil, (429, #"{"error_code":"over_request_rate_limit"}"#), (503, ""), (409, #"{"error_code":"conflict"}"#),
            (401, #"{"message":"Invalid API key"}"#), (404, #"{"message":"no Route matched with those values"}"#),
        ]
        for renewal in failures {
            // The token has run out, or is about to: by Supabase's clock it can be over a little earlier.
            for seconds in [-60, 60] as [TimeInterval] {
                let s = signedIn(for: seconds)
                answer(renewal: renewal) { _ in 401 }
                let account = AccountController()
                await account.reload()
                XCTAssertTrue(account.state.signedIn, "renewal: \(String(describing: renewal)), \(seconds)")
                XCTAssertEqual(Keychain.session?.refreshToken, s.refreshToken)
            }
        }
        // Supabase is back: the same session goes on.
        answer(renewal: (200, #"{"access_token":"new","refresh_token":"r2","expires_in":3600,"user":{"id":"u1","email":"me@x.com"}}"#)) { $0 == "new" ? 200 : 401 }
        let account = AccountController()
        await account.reload()
        XCTAssertEqual(account.state.entitlement.status, "comp")
        XCTAssertEqual(Keychain.session?.refreshToken, "r2")
    }

    func testASessionThatIsOverSignsOut() async {
        // Supabase turns the renewal down, in today's words or its older ones.
        let refusals = [
            #"{"code":400,"error_code":"refresh_token_not_found"}"#, #"{"code":"session_expired"}"#, #"{"error_code":"user_banned"}"#,
            #"{"error":"invalid_grant","error_description":"Invalid Refresh Token"}"#,
        ]
        for refusal in refusals {
            _ = signedIn(for: -60)
            answer(renewal: (400, refusal)) { _ in 401 }
            let account = AccountController()
            await account.reload()
            XCTAssertFalse(account.state.signedIn, refusal)
            XCTAssertNil(Keychain.session, refusal)
        }
        // The server turns a token away that hadn't run out: signed out on every device, or the account is gone.
        _ = signedIn(for: 3600)
        answer(renewal: nil) { _ in 401 }
        let account = AccountController()
        await account.reload()
        XCTAssertFalse(account.state.signedIn)
        XCTAssertNil(Keychain.session)
        // Also when the token was good for the check and became due while the answer was on its way.
        _ = signedIn(for: 125)
        answer(renewal: nil) { _ in
            Thread.sleep(forTimeInterval: 6)
            return 401
        }
        await account.reload()
        XCTAssertFalse(account.state.signedIn)
        XCTAssertNil(Keychain.session)
    }
}

/// Answers every request itself, so nothing leaves the simulator.
private final class Answers: URLProtocol {
    nonisolated(unsafe) static var of: (URLRequest) -> (Int, String)? = { _ in nil }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url, let (status, body) = Self.of(request),
              let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil) else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
