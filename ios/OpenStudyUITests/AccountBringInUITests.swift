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
        see(app, "Sign in to save your library to your account.")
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

    /// Spec 35 against a live server: once this iPhone has saved the account's first copy, a relaunch with a
    /// cleared library (as after Reset) does not bring that copy back in. Runs only when
    /// `TEST_RUNNER_PROBE_NO_COPY` is given too, with a throwaway account that has no copy yet.
    func testTheIPhonesOwnSaveIsNotBroughtBackAfterAReset() throws {
        guard let email = env["PROBE_EMAIL"], let password = env["PROBE_PASSWORD"], env["PROBE_NO_COPY"] != nil else {
            throw XCTSkip("No throwaway account without a copy given")
        }
        let app = XCUIApplication()
        app.launchEnvironment = ["DEBUG_SIGN_IN_EMAIL": email, "DEBUG_SIGN_IN_PASSWORD": password]
        // The account has no copy: this iPhone's save makes the first one.
        app.launchArguments = ["-demo", "-screen", "profile"]
        app.launch()
        see(app, "Saved just now", timeout: 30)
        shot("first-copy-saved")
        app.terminate()
        // A cleared library, still signed in to the same account (the stored session, no new sign-in): the
        // copy is this iPhone's own save, so it stays out.
        app.launchEnvironment = [:]
        app.launchArguments = ["-screen", "welcome"]
        app.launch()
        XCTAssertTrue(app.buttons["Get started"].waitForExistence(timeout: 15))
        RunLoop.current.run(until: Date().addingTimeInterval(15))
        XCTAssertTrue(app.buttons["Get started"].exists, "the library was filled from the account: \(labels(app))")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Brought in'")).firstMatch.exists)
        shot("still-cleared")
    }

    /// Spec 35 against a live server: with the app left open, an edit is saved to the account about 20
    /// seconds later, without going to the background. Runs only when `TEST_RUNNER_PROBE_SAVE_NAME` is
    /// given too (the name it sets), with a throwaway account already signed in once on this iPhone.
    func testAnEditIsSavedToTheAccountWhileTheAppStaysOpen() throws {
        guard let email = env["PROBE_EMAIL"], let password = env["PROBE_PASSWORD"], let name = env["PROBE_SAVE_NAME"] else {
            throw XCTSkip("No throwaway account given")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-demo", "-screen", "profile"]
        app.launchEnvironment = ["DEBUG_SIGN_IN_EMAIL": email, "DEBUG_SIGN_IN_PASSWORD": password]
        app.launch()
        // The launch's own bring-in and save finish first (the line shows the stored status before them).
        see(app, "Signed in as")
        RunLoop.current.run(until: Date().addingTimeInterval(15))
        // The last save is at least a minute old, so "Saved just now" below can only be the edit's save.
        let old = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'minute ago' OR label CONTAINS 'minutes ago'")).firstMatch
        XCTAssertTrue(old.waitForExistence(timeout: 150), "no older save: \(labels(app))")
        shot("profile-saved-earlier")
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("\(name)\n")
        print("PROBE edited at \(Date())")
        // Saved while the app stays open: about 20 seconds after the edit.
        see(app, "Saved just now", timeout: 45)
        print("PROBE saved seen at \(Date())")
        shot("profile-saved-after-edit")
    }

    /// Spec 54.8 against a live server: the assistant key's switch and Disconnect in Profile, each still so
    /// after a relaunch. Runs only when `TEST_RUNNER_PROBE_ASSISTANT` names an assistant the throwaway account
    /// connected; the account also has a key that may not read its pages yet.
    func testAssistantsInProfile() throws {
        guard let email = env["PROBE_EMAIL"], let password = env["PROBE_PASSWORD"], let assistant = env["PROBE_ASSISTANT"] else {
            throw XCTSkip("No throwaway account with an assistant given")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-demo", "-screen", "assistants"]
        app.launchEnvironment = ["DEBUG_SIGN_IN_EMAIL": email, "DEBUG_SIGN_IN_PASSWORD": password]
        func reading() -> XCUIElement { app.switches["Can read your pages and write lessons"] }
        func row() -> XCUIElement { app.buttons["Disconnect \(assistant)"] }
        app.launch()
        see(app, "Your assistant key")
        XCTAssertEqual(reading().value as? String, "0")
        XCTAssertTrue(row().exists, labels(app))
        shot("assistants")
        // The switch itself is at the end of its row.
        reading().coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        XCTAssertTrue(expect(reading(), "value == '1' AND enabled == YES"), labels(app))
        row().tap()
        see(app, "It loses access right away. What it saved stays.")
        shot("disconnect")
        app.sheets.buttons["Disconnect"].firstMatch.tap()
        XCTAssertTrue(row().waitForNonExistence(timeout: 15), labels(app))

        app.terminate()
        app.launch()
        see(app, "Your assistant key")
        XCTAssertEqual(reading().value as? String, "1")
        XCTAssertFalse(row().exists, labels(app))
        shot("assistants-after")
    }

    private func expect(_ element: XCUIElement, _ format: String, timeout: TimeInterval = 15) -> Bool {
        XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: format), object: element)], timeout: timeout) == .completed
    }
}
