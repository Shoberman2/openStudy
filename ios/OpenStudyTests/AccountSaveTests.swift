import XCTest

/// Spec 35: the copy the iPhone saves to the account keeps everything only the account's copy has.
final class AccountSaveTests: XCTestCase {
    func phoneLibrary() -> Library {
        var lib = Library()
        lib.profile.onboarded = true
        lib.projects = [Project(id: "p1", title: "Biology", color: .green, goalDate: nil)]
        lib.pages = [Page(id: "pg1", projectId: "p1", kind: "screenshot", text: "Cells make energy.", image: "pg1.jpg")]
        lib.lessons = [Lesson(id: "l1", projectId: "p1", title: "Cells", summary: "", order: 0, level: 2)]
        lib.cards = [Card(id: "c1", lessonId: "l1", projectId: "p1", pageId: "pg1", kind: "fact", statement: "Mitochondria make energy.")]
        lib.stats.xp = 10
        lib.stats.dayXP = ["2026-12-03": 4]
        lib.log("session_done", ["xp": 4])
        return lib
    }

    /// The account's copy as the web saved it: a page and a picture card this iPhone doesn't have, fields
    /// the iPhone doesn't read, and a page still waiting to be built.
    func webCopy() -> [String: Any] {
        [
            "version": 1,
            "profile": ["onboarded": true, "bringing": [], "goals": [], "practice": [], "dailyGoalXP": 20, "pendingGoalDate": "2027-01-10"],
            "stats": ["xp": 25, "streak": 1, "longestStreak": 3, "freezes": 0, "dayXP": ["2026-12-01": 7, "2026-12-03": 2]],
            "projects": [["id": "p1", "title": "Biology (web)", "color": "green", "createdAt": "2026-12-01T00:00:00.000Z", "focus": "ideas", "quotesAsked": false, "goalDate": "2027-01-10"]],
            "pages": [
                ["id": "pg1", "projectId": "p1", "kind": "screenshot", "text": "old", "createdAt": "2026-12-01T00:00:00.000Z", "sourceTitle": "Campbell Biology", "kindleLocation": [10, 12], "setFrom": "folder"],
                ["id": "pg2", "projectId": "p1", "kind": "pdf", "text": "Ribosomes build proteins.", "createdAt": "2026-12-01T00:00:00.000Z", "sourceBook": "Campbell"],
            ],
            "lessons": [["id": "l1", "projectId": "p1", "title": "Cells (web)", "summary": "", "kind": "theme", "order": 0, "level": 1, "sessions": 1]],
            "cards": [
                ["id": "c9", "lessonId": "l1", "projectId": "p1", "pageId": "pg2", "kind": "picture", "statement": "A cell diagram",
                 "srs": ["state": "new", "ease": 2.5, "interval": 0, "due": "2026-12-01T00:00:00.000Z", "reps": 0, "lapses": 0]],
            ],
            "events": [],
            "webStudy": ["schema": 1, "unbuilt": ["pg2": ["at": "2026-12-01T00:00:00.000Z"]]],
        ]
    }

    func ids(_ copy: [String: Any], _ part: String) -> [String] { (copy[part] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String } }
    func record(_ copy: [String: Any], _ part: String, _ id: String) -> [String: Any]? {
        (copy[part] as? [[String: Any]] ?? []).first { $0["id"] as? String == id }
    }

    func testWithoutACopyItIsTheBackupFormWithoutPicturesOrUsageHistory() throws {
        let copy = try AccountSave.copy(phoneLibrary(), over: nil)
        XCTAssertEqual(ids(copy, "pages"), ["pg1"])
        XCTAssertNil(record(copy, "pages", "pg1")?["image"], "the picture file stays on the iPhone")
        XCTAssertEqual((copy["events"] as? [Any])?.count, 0, "usage history leaves only as Settings allows")
        XCTAssertNotNil(AccountSave.body(copy))
    }

    func testKeepsWhatOnlyTheAccountsCopyHasAndThisIPhoneWinsWhereBothHaveIt() throws {
        let copy = try AccountSave.copy(phoneLibrary(), over: webCopy())
        // Records only the copy has, as it has them, picture cards too.
        XCTAssertEqual(ids(copy, "pages"), ["pg1", "pg2"])
        XCTAssertEqual(record(copy, "pages", "pg2")?["sourceBook"] as? String, "Campbell")
        XCTAssertEqual(ids(copy, "cards"), ["c1", "c9"])
        XCTAssertEqual(record(copy, "cards", "c9")?["kind"] as? String, "picture")
        // Where both have a record, this iPhone's version wins.
        XCTAssertEqual(record(copy, "pages", "pg1")?["text"] as? String, "Cells make energy.")
        XCTAssertEqual(record(copy, "projects", "p1")?["title"] as? String, "Biology")
        XCTAssertEqual(record(copy, "lessons", "l1")?["level"] as? Int, 2)
        // ...but fields the iPhone doesn't read stay as the copy has them.
        XCTAssertEqual(record(copy, "pages", "pg1")?["sourceTitle"] as? String, "Campbell Biology")
        XCTAssertEqual(record(copy, "pages", "pg1")?["kindleLocation"] as? [Int], [10, 12])
        XCTAssertEqual(record(copy, "pages", "pg1")?["setFrom"] as? String, "folder", "a folder's mark made on the web stays")
        XCTAssertEqual((copy["profile"] as? [String: Any])?["pendingGoalDate"] as? String, "2027-01-10")
        XCTAssertNotNil((copy["webStudy"] as? [String: Any])?["unbuilt"], "a page still waiting to be built keeps waiting")
        // A field the iPhone reads and cleared stays cleared.
        XCTAssertNil(record(copy, "projects", "p1")?["goalDate"])
        // XP and the days studied merge as an import does.
        let stats = copy["stats"] as? [String: Any]
        XCTAssertEqual(stats?["xp"] as? Int, 25)
        XCTAssertEqual(stats?["dayXP"] as? [String: Int], ["2026-12-01": 7, "2026-12-03": 4])
        // And the result reads back as a library on both.
        let data = try XCTUnwrap(AccountSave.body(copy))
        let back = try Library.decode(data)
        XCTAssertEqual(back.pages.count, 2)
        XCTAssertEqual(back.cards.count, 2)
    }

    func testTheSameIdTwiceOnEitherSideIsKeptAndNeverCrashes() throws {
        // This iPhone holds the same card twice: both are saved as they are.
        var lib = phoneLibrary()
        lib.cards.append(lib.cards[0])
        var web = webCopy()
        // The account's copy holds a page twice, under an id this iPhone has, with a different unread
        // field in each, and a card it doesn't have twice.
        web["pages"] = [
            ["id": "pg1", "projectId": "p1", "kind": "screenshot", "text": "a", "createdAt": "2026-12-01T00:00:00.000Z", "sourceTitle": "First"],
            ["id": "pg1", "projectId": "p1", "kind": "screenshot", "text": "b", "createdAt": "2026-12-01T00:00:00.000Z", "sourceTitle": "Second", "sourceBook": "Kept"],
        ]
        let picture: [String: Any] = ["id": "c9", "lessonId": "l1", "projectId": "p1", "kind": "picture", "statement": "A cell diagram",
                                      "srs": ["state": "new", "ease": 2.5, "interval": 0, "due": "2026-12-01T00:00:00.000Z", "reps": 0, "lapses": 0]]
        web["cards"] = [picture, picture]
        let copy = try AccountSave.copy(lib, over: web)
        XCTAssertEqual(ids(copy, "cards"), ["c1", "c1", "c9", "c9"], "nothing on either side is dropped")
        XCTAssertEqual(ids(copy, "pages"), ["pg1"], "this iPhone's page wins over both of the copy's")
        XCTAssertEqual(record(copy, "pages", "pg1")?["text"] as? String, "Cells make energy.")
        XCTAssertEqual(record(copy, "pages", "pg1")?["sourceTitle"] as? String, "First", "the first of the copy's records wins")
        XCTAssertEqual(record(copy, "pages", "pg1")?["sourceBook"] as? String, "Kept", "an unread field only the second has is kept")
    }

    /// The iPhone reads a page's file title (spec 37). A page brought in before it did has none here, so the
    /// copy's stays; a page that has one keeps its own.
    func testAPagesFileTitleIsKept() throws {
        var lib = phoneLibrary()
        let copy = try AccountSave.copy(lib, over: webCopy())
        XCTAssertEqual(record(copy, "pages", "pg1")?["sourceTitle"] as? String, "Campbell Biology")
        lib.pages[0].sourceTitle = "Biology Notes"
        let mine = try AccountSave.copy(lib, over: webCopy())
        XCTAssertEqual(record(mine, "pages", "pg1")?["sourceTitle"] as? String, "Biology Notes")
        let decoded = try Library.decode(JSONSerialization.data(withJSONObject: mine))
        XCTAssertEqual(decoded.pages.first { $0.id == "pg1" }?.sourceTitle, "Biology Notes")
    }

    func testACardsScheduleKeepsWhatTheIPhoneDoesNotReadInIt() throws {
        var web = webCopy()
        web["cards"] = [["id": "c1", "lessonId": "l1", "projectId": "p1", "kind": "fact", "statement": "old",
                         "srs": ["state": "review", "ease": 2.1, "interval": 9, "due": "2026-12-20T00:00:00.000Z", "reps": 4, "lapses": 1,
                                 "stability": 12.5]]]
        let copy = try AccountSave.copy(phoneLibrary(), over: web)
        let srs = record(copy, "cards", "c1")?["srs"] as? [String: Any]
        XCTAssertEqual(srs?["stability"] as? Double, 12.5, "a field the web adds to the schedule later survives")
        XCTAssertEqual(srs?["state"] as? String, "new", "this iPhone's schedule wins where both have a field")
    }

    func testAWordListsEntriesKeepWhatTheIPhoneDoesNotReadInThem() throws {
        var lib = phoneLibrary()
        lib.pages[0].words = [WordEntry(term: "sanguine", definition: "hopeful"), WordEntry(term: "laconic", definition: "brief")]
        var web = webCopy()
        web["pages"] = [["id": "pg1", "projectId": "p1", "kind": "screenshot", "text": "old", "createdAt": "2026-12-01T00:00:00.000Z",
                         "words": [["term": "laconic", "definition": "terse", "pronunciation": "luh-KON-ik"],
                                   ["term": "sanguine", "definition": "optimistic", "pronunciation": "SANG-gwin"],
                                   ["term": "taciturn", "definition": "quiet", "pronunciation": "TAS-i-turn"]]]]
        let copy = try AccountSave.copy(lib, over: web)
        let words = record(copy, "pages", "pg1")?["words"] as? [[String: Any]] ?? []
        XCTAssertEqual(words.map { $0["term"] as? String }, ["sanguine", "laconic"], "this iPhone's entries, in its order; one it removed stays removed")
        XCTAssertEqual(words.map { $0["definition"] as? String }, ["hopeful", "brief"], "this iPhone wins where both have a field")
        XCTAssertEqual(words.map { $0["pronunciation"] as? String }, ["SANG-gwin", "luh-KON-ik"], "matched by term, unread fields kept")
    }

    func testTheProfileAndStatsMergeLeavesRecordsAlone() {
        var lib = phoneLibrary()
        lib.cards.append(lib.cards[0])
        var other = phoneLibrary()
        other.stats.xp = 99
        other.cards = []
        lib.mergeProfileAndStats(other)
        XCTAssertEqual(lib.stats.xp, 99)
        XCTAssertEqual(lib.cards.count, 2)
        XCTAssertEqual(lib.events.count, 1)
    }

    func testACopyThatIsNotALibraryIsNeverReplaced() {
        XCTAssertThrowsError(try AccountSave.copy(phoneLibrary(), over: ["projects": "not a list"]))
    }

    func testTheFingerprintIgnoresUsageHistoryAndPictureFiles() {
        let lib = phoneLibrary()
        var logged = lib
        logged.log("library_saved", ["kind": "first"])
        XCTAssertEqual(AccountSave.fingerprint(lib), AccountSave.fingerprint(logged))
        var picture = lib
        picture.pages[0].image = "other.jpg"
        XCTAssertEqual(AccountSave.fingerprint(lib), AccountSave.fingerprint(picture))
        var edited = lib
        edited.cards[0].statement = "Mitochondria make ATP."
        XCTAssertNotEqual(AccountSave.fingerprint(lib), AccountSave.fingerprint(edited))
    }

    func testACopyOverEightMegabytesIsNotSaved() throws {
        var lib = Library()
        lib.pages = [Page(projectId: nil, kind: "note", text: String(repeating: "a", count: AccountSave.limit))]
        XCTAssertNil(AccountSave.body(try AccountSave.copy(lib, over: nil)))
    }

    func testProfileSaysWhenItWasSaved() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        XCTAssertEqual(AccountSave.savedLine(nil, savedAt: nil, now: now), "Your library is saved to your account soon after each change.")
        XCTAssertEqual(AccountSave.savedLine(.saved, savedAt: now.addingTimeInterval(-20), now: now), "Your library is saved to your account. Saved just now.")
        XCTAssertEqual(AccountSave.savedLine(.saved, savedAt: now.addingTimeInterval(-300), now: now), "Your library is saved to your account. Saved 5 minutes ago.")
        XCTAssertEqual(AccountSave.savedLine(.saved, savedAt: now.addingTimeInterval(-3 * 3600), now: now), "Your library is saved to your account. Saved 3 hours ago.")
        XCTAssertTrue(AccountSave.savedLine(.saved, savedAt: now.addingTimeInterval(-3 * 86400), now: now).hasPrefix("Your library is saved to your account. Saved on "))
        XCTAssertEqual(AccountSave.savedLine(.tooLarge, savedAt: nil, now: now), "Your library is too large to save to your account (over 8 MB).")
        XCTAssertEqual(AccountSave.savedLine(.failed, savedAt: now, now: now), "Your library is not saved to your account yet. It tries again after the next change.")
    }
}
