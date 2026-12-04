import XCTest

/// The web server's AI rules as the app follows them (spec 30).
final class AIRulesTests: XCTestCase {
    func testSameOriginIgnoresPathsAndDefaultPorts() {
        XCTAssertTrue(AIRules.sameOrigin(URL(string: "https://openstudy-psi.vercel.app")!, URL(string: "https://OpenStudy-psi.vercel.app/")!))
        XCTAssertTrue(AIRules.sameOrigin(URL(string: "https://a.app:443/x")!, URL(string: "https://a.app")!))
        XCTAssertFalse(AIRules.sameOrigin(URL(string: "http://localhost:3000")!, URL(string: "http://localhost:3001")!))
        XCTAssertFalse(AIRules.sameOrigin(URL(string: "https://openstudy-psi.vercel.app")!, URL(string: "https://openstudy-psi.vercel.app.evil.com")!))
    }

    func testAnotherAppUnderAPathIsAnotherServer() {
        XCTAssertTrue(AIRules.sameServer(URL(string: "https://openstudy-psi.vercel.app")!, URL(string: "https://openstudy-psi.vercel.app/")!))
        XCTAssertFalse(AIRules.sameServer(URL(string: "https://study.example.com")!, URL(string: "https://study.example.com/personal")!))
        XCTAssertTrue(AIRules.sameServer(URL(string: "https://study.example.com/app/")!, URL(string: "https://study.example.com/app")!))
    }

    func testTheAccountServerNeedsTheAccount() {
        XCTAssertEqual(AIRules.send(accountServer: true, local: false, serverNeedsAccount: true, token: "t"), .withToken("t"))
        XCTAssertEqual(AIRules.send(accountServer: true, local: false, serverNeedsAccount: true, token: nil), .skip)
        // A hosted account server always needs one, whatever it last said.
        XCTAssertEqual(AIRules.send(accountServer: true, local: false, serverNeedsAccount: false, token: nil), .skip)
        XCTAssertEqual(AIRules.send(accountServer: true, local: false, serverNeedsAccount: nil, token: nil), .skip)
        // On this Mac, a server without accounts runs AI signed out.
        XCTAssertEqual(AIRules.send(accountServer: true, local: true, serverNeedsAccount: false, token: nil), .withoutToken)
        XCTAssertEqual(AIRules.send(accountServer: true, local: true, serverNeedsAccount: nil, token: nil), .skip)
    }

    func testAnotherServerNeverGetsTheToken() {
        XCTAssertEqual(AIRules.send(accountServer: false, local: false, serverNeedsAccount: false, token: "t"), .withoutToken)
        // Not checked yet (an address just typed in Settings): nothing is sent.
        XCTAssertEqual(AIRules.send(accountServer: false, local: false, serverNeedsAccount: nil, token: "t"), .skip)
        XCTAssertEqual(AIRules.send(accountServer: false, local: false, serverNeedsAccount: true, token: "t"), .skip)
    }

    func testQuietPeriods() {
        let body = { (s: String) in Data(s.utf8) }
        XCTAssertEqual(AIRules.quietSeconds(status: 429, body: body(#"{"error":"ai_limit","resetAt":"x","retryIn":7200}"#)), 7200)
        XCTAssertEqual(AIRules.quietSeconds(status: 503, body: body(#"{"error":"ai_paused"}"#)), 600)
        XCTAssertNil(AIRules.quietSeconds(status: 503, body: body(#"{"error":"no_ai"}"#)))
        XCTAssertNil(AIRules.quietSeconds(status: 401, body: body(#"{"error":"sign_in"}"#)))
        XCTAssertNil(AIRules.quietSeconds(status: 500, body: body("oops")))
        // Without retryIn: until the next UTC day by this device's clock.
        let now = ISO8601DateFormatter().date(from: "2026-12-04T23:00:00Z")!
        XCTAssertEqual(AIRules.quietSeconds(status: 429, body: body(#"{"error":"ai_limit"}"#), now: now), 3600)
    }

    func testTheWaitEndsWhenEitherClockSaysSo() {
        let gate = AIGate()
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        gate.wait(60, now: t0, uptime: 100)
        XCTAssertTrue(gate.quiet(now: t0.addingTimeInterval(30), uptime: 130))
        // The device clock set back an hour: the time since start still ends it.
        XCTAssertFalse(gate.quiet(now: t0.addingTimeInterval(-3600 + 61), uptime: 161))
        // Asleep (uptime stood still): the device clock ends it.
        XCTAssertFalse(gate.quiet(now: t0.addingTimeInterval(61), uptime: 101))
        // A shorter wait never shortens a longer one.
        gate.wait(600, now: t0, uptime: 100)
        gate.wait(10, now: t0, uptime: 100)
        XCTAssertTrue(gate.quiet(now: t0.addingTimeInterval(300), uptime: 400))
    }

    func testATurnedDownTokenIsNeverSentAgain() {
        let gate = AIGate()
        XCTAssertEqual(gate.usable("old"), "old")
        gate.reject("old")
        XCTAssertNil(gate.usable("old"))
        XCTAssertEqual(gate.usable("new"), "new")
        XCTAssertNil(gate.usable(nil))
    }
}
