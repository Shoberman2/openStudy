import XCTest

/// Real-account check of spec 31 against a live server: sign in on the iPhone and bring in the library
/// that account saved on the web. Runs only when a throwaway account is given
/// (`TEST_RUNNER_PROBE_EMAIL`, `TEST_RUNNER_PROBE_PASSWORD`, `TEST_RUNNER_PROBE_PROJECT`) and the app is
/// built with `OPENSTUDY_SERVER` set to that server; skipped otherwise. The app runs with `-demo`, whose
/// library stays in memory and is never written, so the first bring-in is never marked done and each run
/// starts as a first sign-in; use a fresh throwaway account per run all the same.
final class AccountBringInUITests: XCTestCase {
    let env = ProcessInfo.processInfo.environment

    override func setUp() { continueAfterFailure = false }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func labels(_ app: XCUIApplication) -> String {
        (app.staticTexts.allElementsBoundByIndex.map(\.label) + app.buttons.allElementsBoundByIndex.map { "[\($0.label)]" }).joined(separator: " | ")
    }

    private func tap(_ app: XCUIApplication, _ label: String, timeout: TimeInterval = 15) {
        let b = app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
        XCTAssertTrue(b.waitForExistence(timeout: timeout), "no button \(label): \(labels(app))")
        let deadline = Date().addingTimeInterval(timeout)
        while !b.isHittable && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.2)) }
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        b.tap()
    }

    private func see(_ app: XCUIApplication, _ text: String, timeout: TimeInterval = 20) {
        let t = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(t.waitForExistence(timeout: timeout), "no text \(text): \(labels(app))")
    }

    func testSignInBringsInTheWebLibraryOnce() throws {
        guard let email = env["PROBE_EMAIL"], let password = env["PROBE_PASSWORD"], let project = env["PROBE_PROJECT"] else {
            throw XCTSkip("No throwaway account given")
        }
        // Signed out first (a session left from an earlier run is signed out).
        let app = XCUIApplication()
        app.launchArguments = ["-demo", "-screen", "profile"]
        app.launch()
        if app.buttons["Sign out"].waitForExistence(timeout: 8) { tap(app, "Sign out") }
        see(app, "Sign in to bring in the library you saved on the web.")
        shot("profile-signed-out")
        app.terminate()

        // Signed in at launch: the first sign-in on this iPhone brings the web's project in, once.
        app.launchEnvironment = ["DEBUG_SIGN_IN_EMAIL": email, "DEBUG_SIGN_IN_PASSWORD": password]
        app.launch()
        see(app, "Brought in")
        shot("profile-brought-in")
        see(app, "Signed in as")
        shot("profile-signed-in")
        tap(app, "Bring in from your account")
        see(app, "Nothing new in your account.")
        shot("profile-nothing-new")

        // The brought-in project is on Home.
        tap(app, "Back")
        see(app, project)
        shot("home-with-web-project")
    }
}
