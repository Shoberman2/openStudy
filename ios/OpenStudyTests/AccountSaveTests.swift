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

    func testTakeReplacesTheLibraryAndKeepsOnlyLocalPicturesAndEvents() throws {
        var phone = phoneLibrary()
        phone.projects.append(Project(id: "deleted", title: "Deleted", color: .green))
        phone.pages.append(Page(id: "gone", projectId: "deleted", kind: "note", text: "Gone", image: "gone.jpg"))
        var remote = try AccountSave.decode(webCopy())
        remote.profile.name = "Web learner"
        remote.pages[0].image = "other-device.jpg"
        remote.pages[1].image = "web-only.jpg"
        remote.log("web_event")
        let localEvents = phone.events

        phone.takeAccountCopy(remote)

        XCTAssertEqual(phone.projects, remote.projects)
        XCTAssertEqual(phone.pages.map(\.id), remote.pages.map(\.id))
        XCTAssertEqual(phone.pages.map(\.text), remote.pages.map(\.text))
        XCTAssertEqual(phone.pages.map(\.image), ["pg1.jpg", nil])
        XCTAssertEqual(phone.lessons, remote.lessons)
        XCTAssertTrue(phone.cards.isEmpty)
        XCTAssertEqual(phone.profile, remote.profile)
        XCTAssertEqual(phone.stats, remote.stats)
        XCTAssertEqual(phone.events, localEvents)
    }

    func testTakeAndMergeKeepThisIPhonesPictureCardsWithProgressMadeElsewhere() {
        var phone = phoneLibrary()
        phone.cards.append(Card(id: "own-picture", lessonId: "l1", projectId: "p1", pageId: "pg1", kind: "picture", statement: "A cell"))
        var remote = phone
        remote.cards[1].srs.reps = 4
        remote.pages.append(Page(id: "web-page", projectId: "p1", kind: "screenshot", text: "Web"))
        remote.cards.append(Card(id: "web-picture", lessonId: "l1", projectId: "p1", pageId: "web-page", kind: "picture", statement: "Web picture"))

        var taken = phone
        taken.takeAccountCopy(remote)
        XCTAssertEqual(taken.cards.map(\.id), ["c1", "own-picture"])
        XCTAssertEqual(taken.cards[1].srs.reps, 4)

        var merged = phone
        merged.mergeAccountCopy(remote)
        XCTAssertEqual(merged.cards.map(\.id), ["c1", "own-picture"])
        XCTAssertEqual(merged.cards[1].srs.reps, 4)
    }

    func testMergeUnionsRecordsAndKeepsTheGreaterProgress() {
        var phone = phoneLibrary()
        phone.profile.name = "Phone"
        phone.cards[0].srs.reps = 3
        phone.lessons[0].sessions = 4
        var remote = phoneLibrary()
        remote.profile.name = "Web"
        remote.projects[0].title = "Web title"
        remote.projects.append(Project(id: "web", title: "Web set", color: .green))
        remote.pages.append(Page(id: "web-page", projectId: "web", kind: "note", text: "New"))
        remote.lessons[0].level = 3
        remote.lessons[0].sessions = 1
        remote.lessons.append(Lesson(id: "web-lesson", projectId: "web", title: "New", summary: "", order: 0))
        remote.cards[0].srs.reps = 1
        remote.cards[0].srs.lapses = 3
        remote.cards[0].srs.interval = 7
        remote.cards.append(Card(id: "web-card", lessonId: "web-lesson", projectId: "web", kind: "fact", statement: "New"))
        remote.cards.append(Card(id: "picture", lessonId: "web-lesson", projectId: "web", kind: "picture", statement: "Picture"))
        remote.stats.xp = 40
        remote.stats.dayXP = ["2026-12-01": 9]

        phone.mergeAccountCopy(remote)

        XCTAssertEqual(phone.projects.map(\.id), ["p1", "web"])
        XCTAssertEqual(phone.projects[0].title, "Biology")
        XCTAssertEqual(phone.pages.map(\.id), ["pg1", "web-page"])
        XCTAssertEqual(phone.lessons.map(\.id), ["l1", "web-lesson"])
        XCTAssertEqual(phone.cards.map(\.id), ["c1", "web-card"])
        XCTAssertEqual(phone.cards[0].srs, remote.cards[0].srs)
        XCTAssertEqual(phone.lessons[0].level, 3)
        XCTAssertEqual(phone.lessons[0].sessions, 4)
        XCTAssertEqual(phone.profile.name, "Phone")
        XCTAssertEqual(phone.stats.xp, 40)
        XCTAssertEqual(phone.stats.dayXP, ["2026-12-01": 9, "2026-12-03": 4])

        var newPhone = Library()
        newPhone.mergeAccountCopy(remote)
        XCTAssertEqual(newPhone.profile, remote.profile)
        XCTAssertTrue(newPhone.profile.onboarded)
        var unfinished = Library()
        remote.profile.onboarded = false
        unfinished.mergeAccountCopy(remote)
        XCTAssertEqual(unfinished.profile, remote.profile)
    }

    /// Spec 54: what was turned down, looked up, connected or answered in a chat on either device is kept.
    func testMergeKeepsWhatBothDevicesDidToAWrittenTheme() {
        var phone = phoneLibrary()
        phone.lessons[0].more = [MoreItem(id: "m1", title: "Mine", text: "x", url: "https://a.org/1", source: "A", at: "2026-12-01T10:00:00.000Z")]
        phone.lessons[0].links = [IdeaLink(id: "k1", lessonId: "z", how: "x", kind: nil)]
        phone.cards[0].answered = "2026-12-01T00:00:00.000Z"
        var web = phone
        web.lessons[0].more = [MoreItem(id: "m2", title: "Theirs", text: "x", url: "https://a.org/2", source: "A", at: "2026-12-02T10:00:00.000Z"), MoreItem(id: "m9", title: "Same page", text: "x", url: "https://a.org/1", source: "A", at: "2026-12-03T10:00:00.000Z")]
        web.lessons[0].links = [IdeaLink(id: "k2", lessonId: "y", how: "x", kind: nil)]
        web.cards[0].bad = true
        web.cards[0].srs.reps = phone.cards[0].srs.reps + 2
        web.cards[0].answered = "2026-12-05T00:00:00.000Z"

        var merged = phone
        merged.mergeAccountCopy(web)
        XCTAssertEqual(merged.lessons[0].more?.map(\.id), ["m2", "m9"], "One per address, the one added last")
        XCTAssertEqual(merged.lessons[0].links?.map(\.id), ["k1", "k2"])
        XCTAssertEqual(merged.cards[0].bad, true)
        XCTAssertEqual(merged.cards[0].answered, web.cards[0].answered, "It comes with the schedule it counted into")
        var back = web
        back.mergeAccountCopy(phone)
        XCTAssertEqual(back.lessons[0].more, merged.lessons[0].more)
        XCTAssertEqual(back.cards[0].bad, true)
        XCTAssertEqual(back.cards[0].answered, web.cards[0].answered)
    }

    func testExactCopyDropsDeletedRecordsAndKeepsPicturesAndUnreadFields() throws {
        var web = webCopy()
        let remotePicture = try XCTUnwrap(record(web, "cards", "c9"))
        var deletedPicture = remotePicture
        deletedPicture["id"] = "deleted-picture"
        deletedPicture["projectId"] = "deleted"
        var deletedSet = try XCTUnwrap(record(web, "projects", "p1"))
        deletedSet["id"] = "deleted"
        var deletedLesson = try XCTUnwrap(record(web, "lessons", "l1"))
        deletedLesson["id"] = "deleted-lesson"
        var deletedCard = remotePicture
        deletedCard["id"] = "deleted-card"
        deletedCard["kind"] = "fact"
        var matchingCard = deletedCard
        matchingCard["id"] = "c1"
        var webSchedule = try XCTUnwrap(matchingCard["srs"] as? [String: Any])
        webSchedule["stability"] = 12.5
        matchingCard["srs"] = webSchedule
        web["projects"] = [try XCTUnwrap(record(web, "projects", "p1")), deletedSet]
        web["lessons"] = [try XCTUnwrap(record(web, "lessons", "l1")), deletedLesson]
        // A picture card whose page this iPhone deleted (its set stays) goes with the page.
        var deletedPagePicture = remotePicture
        deletedPagePicture["id"] = "deleted-page-picture"
        deletedPagePicture["pageId"] = "deleted-page"
        web["cards"] = [remotePicture, deletedPicture, deletedCard, matchingCard, deletedPagePicture]
        // The iPhone has the web page c9 shows (without its picture), as a sync brings it in.
        var phone = phoneLibrary()
        phone.pages.append(Page(id: "pg2", projectId: "p1", kind: "pdf", text: "Ribosomes build proteins."))

        let copy = try AccountSave.exactCopy(phone, over: web)

        XCTAssertEqual(ids(copy, "projects"), ["p1"])
        XCTAssertEqual(ids(copy, "pages"), ["pg1", "pg2"])
        XCTAssertEqual(ids(copy, "lessons"), ["l1"])
        XCTAssertEqual(ids(copy, "cards"), ["c1", "c9"])
        XCTAssertEqual(try JSONSerialization.data(withJSONObject: XCTUnwrap(record(copy, "cards", "c9")), options: .sortedKeys),
                       try JSONSerialization.data(withJSONObject: remotePicture, options: .sortedKeys))
        XCTAssertEqual(record(copy, "pages", "pg1")?["kindleLocation"] as? [Int], [10, 12])
        XCTAssertNil(record(copy, "pages", "pg1")?["image"])
        XCTAssertNil(record(copy, "projects", "p1")?["goalDate"])
        XCTAssertEqual((record(copy, "cards", "c1")?["srs"] as? [String: Any])?["stability"] as? Double, 12.5)
        XCTAssertEqual((copy["stats"] as? [String: Any])?["xp"] as? Int, 10)
        XCTAssertEqual((copy["profile"] as? [String: Any])?["pendingGoalDate"] as? String, "2027-01-10")
        XCTAssertEqual((copy["events"] as? [Any])?.count, 0)
        XCTAssertThrowsError(try AccountSave.exactCopy(phoneLibrary(), over: ["cards": "invalid"]))
    }

    func testSyncSequenceAcrossTwoDevices() throws {
        struct Device {
            var library: Library
            var state = AccountSave.DeviceState()
        }
        let initial = phoneLibrary()
        var a = Device(library: initial)
        var b = Device(library: Library())
        var version: Int?
        var copy: [String: Any]?

        func sync(_ device: inout Device) throws -> AccountSave.SyncStep {
            let step = device.state.step(version: version, fingerprint: AccountSave.fingerprint(device.library),
                                         generation: 0)
            switch step {
            case .nothing: return step
            case .take: device.library.takeAccountCopy(try AccountSave.decode(XCTUnwrap(copy)))
            case .merge: device.library.mergeAccountCopy(try AccountSave.decode(XCTUnwrap(copy)))
            case .write: break
            }
            if step == .merge || step == .write {
                copy = try AccountSave.exactCopy(device.library, over: copy)
                version = (version ?? 0) + 1
            }
            if step == .take {
                device.state.version = version
                device.state.mine = AccountSave.fingerprint(device.library)
                device.state.generation = 0
            } else {
                device.state.recordWrite(version: try XCTUnwrap(version), fingerprint: AccountSave.fingerprint(device.library),
                                         generation: 0, clearReset: false)
            }
            return step
        }

        XCTAssertEqual(try sync(&a), .write)
        XCTAssertEqual(try sync(&b), .merge)
        XCTAssertEqual(try sync(&a), .take)
        XCTAssertEqual(try sync(&b), .nothing)

        a.library.projects.append(Project(id: "a", title: "A", color: .green, category: "Reading"))
        XCTAssertEqual(try sync(&a), .write)
        let addedVersion = version
        XCTAssertEqual(try sync(&b), .take)
        XCTAssertEqual(version, addedVersion)
        XCTAssertEqual(b.library.projects.map(\.id), ["p1", "a"])

        b.library.projects.removeAll { $0.id == "a" }
        XCTAssertEqual(try sync(&b), .write)
        XCTAssertEqual(try sync(&a), .take)
        XCTAssertEqual(a.library.projects.map(\.id), ["p1"])

        a.library.projects.append(Project(id: "new-a", title: "New A", color: .green, category: "Reading"))
        b.library.projects.append(Project(id: "new-b", title: "New B", color: .green, category: "Reading"))
        XCTAssertEqual(try sync(&a), .write)
        XCTAssertEqual(try sync(&b), .merge)
        XCTAssertEqual(try sync(&a), .take)
        XCTAssertEqual(Set(a.library.projects.map(\.id)), ["p1", "new-a", "new-b"])
        XCTAssertEqual(a.library.projects, b.library.projects)
    }

    func testPendingResetWritesOverANewerCopyAndClearsOnlyAfterSuccess() throws {
        let remote = phoneLibrary()
        let base = try AccountSave.exactCopy(remote, over: nil)
        XCTAssertEqual(ids(base, "cards"), ["c1"])
        var state = AccountSave.DeviceState()
        state.recordWrite(version: 1, fingerprint: AccountSave.fingerprint(remote), generation: 0, clearReset: false)
        state.resetPending = true
        // The same pending intent must survive a relaunch before the account can be reached.
        state = try JSONDecoder().decode(AccountSave.DeviceState.self, from: JSONEncoder().encode(state))
        let cleared = Library()
        let fingerprint = AccountSave.fingerprint(cleared)

        XCTAssertEqual(state.step(version: 2, fingerprint: fingerprint, generation: 1), .write)
        let replacement = try AccountSave.exactCopy(cleared, over: base)
        XCTAssertEqual(try AccountSave.decode(replacement), cleared)
        XCTAssertEqual(state.resetPending, true)
        XCTAssertEqual(state.step(version: 3, fingerprint: fingerprint, generation: 1), .write)
        state.recordWrite(version: 4, fingerprint: fingerprint, generation: 1, clearReset: true)
        XCTAssertNil(state.resetPending)
        XCTAssertEqual(state.version, 4)
        XCTAssertEqual(state.mine, fingerprint)
        XCTAssertEqual(state.step(version: 4, fingerprint: fingerprint, generation: 1), .nothing)
    }

    func testAnOlderCursorAndASignedOutResetDoNotTurnMissingRecordsIntoDeletions() {
        let fingerprint = AccountSave.fingerprint(Library())
        var state = AccountSave.DeviceState(version: 1, mine: fingerprint)
        XCTAssertEqual(state.step(version: 1, fingerprint: fingerprint, generation: 0), .merge)
        state.recordWrite(version: 1, fingerprint: fingerprint, generation: 0, clearReset: false)
        XCTAssertEqual(state.step(version: 1, fingerprint: fingerprint, generation: 0), .nothing)
        XCTAssertEqual(state.step(version: 1, fingerprint: fingerprint, generation: 1), .merge)
        XCTAssertNil(state.resetPending)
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
