import XCTest

/// Spec 54: the iPhone applies the rows of a writer exactly as the web does. shared/fixtures/study-cases.json
/// holds a library, the rows, and the result the web's engine/study.ts pins (study.test.ts writes it).
final class StudyRowsTests: XCTestCase {
    struct Blank: Decodable { let projectId: String; let text: String; let themes: [String] }
    struct Covered: Decodable { let question: String; let points: [String]; let text: String; let covered: [Bool] }
    struct Schedule: Decodable {
        struct After: Decodable, Equatable { let state: String; let interval: Int; let reps: Int; let lapses: Int; let ease: Double }
        let srs: Srs; let grades: [String]; let after: After
    }
    struct Merge: Decodable { let local: Library; let copy: Library; let after: Kept }
    /// What a merge of two devices kept, as both platforms compare it.
    struct Kept: Decodable, Equatable {
        struct P: Decodable, Equatable { let id: String; var written: [String]; let about: String; let focusAsked: Bool }
        struct L: Decodable, Equatable { let id: String; let idea: String; let teach: String; var pages: [String]; let more: [String]; var links: [String] }
        struct C: Decodable, Equatable { let id: String; let state: String; let reps: Int; let lapses: Int; let answered: String; let bad: Bool }
        var projects: [P]; var lessons: [L]; let cards: [C]

        init(_ lib: Library) {
            projects = lib.projects.map { P(id: $0.id, written: $0.written ?? [], about: $0.about?.text ?? "", focusAsked: $0.focusAsked ?? false) }
            lessons = lib.lessons.map { L(id: $0.id, idea: $0.idea ?? "", teach: $0.teach ?? "", pages: $0.pageIds ?? [], more: ($0.more ?? []).map(\.id), links: ($0.links ?? []).map(\.id)) }
            cards = lib.cards.map { C(id: $0.id, state: $0.srs.state, reps: $0.srs.reps, lapses: $0.srs.lapses, answered: $0.answered ?? "", bad: $0.bad ?? false) }
        }
        var inAnyOrder: Kept {
            var k = self
            for i in k.projects.indices { k.projects[i].written.sort() }
            for i in k.lessons.indices { k.lessons[i].pages.sort(); k.lessons[i].links.sort() }
            return k
        }
    }
    struct Fixture: Decodable {
        let now: String; let before: Library; let rows: [StudyRow]; let blank: [Blank]; let covered: [Covered]; let after: Summary
        let schedule: [Schedule]; let merge: Merge
    }
    struct Summary: Codable, Equatable {
        struct P: Codable, Equatable { let id: String; let written: [String]; let about: Bool; let focusAsked: Bool }
        struct L: Codable, Equatable { let id: String; let title: String; let order: Int; let by: String; let pages: [String]; let more: [String]; let links: [String] }
        struct C: Codable, Equatable { let id: String; let lessonId: String; let form: String; let wrong: Int; let points: Int; let linkId: String; let state: String; let reps: Int; let due: String }
        struct D: Codable, Equatable { let id: String; let steps: [String] }
        let projects: [P]; let lessons: [L]; let cards: [C]; let drills: [D]

        init(_ lib: Library, now: Date) {
            projects = lib.projects.map { P(id: $0.id, written: $0.written ?? [], about: $0.about != nil, focusAsked: $0.focusAsked ?? false) }
            lessons = lib.lessons.sorted { ($0.projectId, $0.order) < ($1.projectId, $1.order) }
                .map { L(id: $0.id, title: $0.title, order: $0.order, by: $0.by ?? "", pages: $0.pageIds ?? [], more: ($0.more ?? []).map(\.id), links: ($0.links ?? []).map { "\($0.id)>\($0.lessonId)" }) }
            cards = lib.cards.sorted { $0.id < $1.id }
                .map { C(id: $0.id, lessonId: $0.lessonId, form: $0.form ?? "", wrong: ($0.distractors ?? []).count, points: ($0.points ?? []).count, linkId: $0.linkId ?? "", state: $0.srs.state, reps: $0.srs.reps,
                         // A review is due at midnight where the learner is: only its day is the same everywhere.
                         due: $0.srs.state == "review" ? DayKey.of(ISO.date($0.srs.due)!) : $0.srs.due) }
            drills = lib.lessons.filter { $0.by != nil }.map { l in
                D(id: l.id, steps: StudyEngine.drill(l, cards: lib.cards, now: now).map {
                    switch $0 {
                    case .teach(let id): return "teach:\(id)"
                    case .choice(let id): return "choice:\(id)"
                    case .recall(let id): return "recall:\(id)"
                    }
                })
            }
        }
    }

    static let fixture: Fixture = {
        let url = Bundle(for: StudyRowsTests.self).url(forResource: "study-cases", withExtension: "json")!
        return try! JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }()
    var fx: Fixture { Self.fixture }
    var now: Date { ISO.date(fx.now)! }
    lazy var after = StudyEngine.apply(fx.rows, to: fx.before, now: now)

    func testRowsGiveTheWebsResult() {
        let mine = Summary(after, now: now)
        XCTAssertEqual(mine.projects, fx.after.projects)
        XCTAssertEqual(mine.lessons, fx.after.lessons)
        XCTAssertEqual(mine.drills, fx.after.drills)
        XCTAssertEqual(mine.cards.map(\.id), fx.after.cards.map(\.id))
        for (a, b) in zip(mine.cards, fx.after.cards) { XCTAssertEqual(a, b) }
    }

    func testRowsApplyOnce() {
        XCTAssertEqual(StudyEngine.apply(fx.rows, to: after, now: now), after)
        let oneByOne = fx.rows.reduce(fx.before) { StudyEngine.apply($1, to: $0, now: now) }
        XCTAssertEqual(Summary(oneByOne, now: now), Summary(after, now: now))
    }

    func testAMergeCannotBringOldLessonsBack() {
        var merged = after
        let old = fx.before.lessons.first { $0.id == "lOld" }!
        merged.lessons.append(old)
        merged.cards += fx.before.cards.filter { $0.lessonId == old.id }
        let settled = StudyEngine.take([], into: merged, cursor: nil, now: now).lib
        XCTAssertEqual(Summary(settled, now: now), Summary(after, now: now))
        var same = after
        XCTAssertFalse(StudyEngine.settleWritten(&same))
        XCTAssertEqual(same, after)
    }

    func testARowWaitsForItsSet() {
        let row = fx.rows[0]
        var without = fx.before
        without.projects.removeAll { $0.id == "liberty" }
        let first = StudyEngine.take([row], into: without, cursor: nil, now: now)
        XCTAssertEqual(first.lib, without)
        XCTAssertEqual(first.cursor, StudyCursor(at: row.createdAt, ids: [row.id], waiting: [.init(id: row.id, since: ISO.string(now))]))
        let again = StudyEngine.take([row], into: fx.before, cursor: first.cursor, now: now)
        XCTAssertTrue(again.lib.lessons.contains { $0.id == "st111111112222-0" })
        XCTAssertEqual(again.cursor, StudyCursor(at: row.createdAt, ids: [row.id], waiting: nil))
        let later = StudyEngine.take([row], into: without, cursor: first.cursor, now: now.addingTimeInterval(15 * 86_400))
        XCTAssertEqual(later.cursor, StudyCursor(at: row.createdAt, ids: [row.id], waiting: nil))
    }

    func testARowWaitsForTheThemeItAddsTo() throws {
        let row = try XCTUnwrap(fx.rows.first { if case .lessons(let b, _) = $0.body { return b.themes.contains { $0.addTo != nil } } else { return false } })
        guard case .lessons(let body, let by) = row.body else { return XCTFail() }
        let target = try XCTUnwrap(body.themes.first { $0.addTo != nil }?.addTo)
        // With a title and a text of its own, and next to a theme of its own, it still waits as a whole.
        var titled = body; titled.themes[0].title = "A title"; titled.themes[0].idea = "An idea."
        var mixed = body
        guard case .lessons(let first, _) = fx.rows[0].body else { return XCTFail() }
        var fresh = first.themes[1]; fresh.title = "A theme of its own"
        mixed.themes.insert(fresh, at: 0)
        for b in [body, titled, mixed] {
            let r = StudyRow(id: row.id, createdAt: row.createdAt, body: .lessons(b, by: by))
            let early = StudyEngine.take([r], into: fx.before, cursor: nil, now: now)
            XCTAssertEqual(early.lib, fx.before)
            XCTAssertEqual(early.cursor?.waiting?.map(\.id), [r.id])
            let later = StudyEngine.take([fx.rows[0], r], into: early.lib, cursor: early.cursor, now: now)
            XCTAssertNil(later.cursor?.waiting)
            let base = StudyEngine.rowBase(r.id) + "-"
            XCTAssertTrue(later.lib.cards.contains { $0.id.hasPrefix(base) && $0.lessonId == target })
            XCTAssertEqual(later.lib.lessons.filter { $0.id.hasPrefix(base) }.map(\.title), b == mixed ? ["A theme of its own"] : [])
        }
    }

    func testLessonsWithoutTheirPagesAreShownAndGetThemLater() throws {
        let row = fx.rows[0]
        var bare = fx.before
        bare.pages.removeAll { $0.id == "lp1" }
        let early = StudyEngine.take([row], into: bare, cursor: nil, now: now), whole = StudyEngine.take([row], into: fx.before, cursor: nil, now: now)
        XCTAssertTrue(early.lib.lessons.contains { $0.id == "st111111112222-0" }, "Never held back for a page that may be deleted")
        XCTAssertEqual(early.cursor?.waiting?.map(\.id), [row.id])
        XCTAssertFalse(early.lib.cards.contains { $0.pageId == "lp1" && $0.by != nil })
        var arrived = early.lib
        arrived.pages = fx.before.pages
        let mended = StudyEngine.take([row], into: arrived, cursor: early.cursor, now: now)
        XCTAssertNil(mended.cursor?.waiting)
        func own(_ l: Library) -> [String] {
            l.lessons.filter(\.isWritten).map { "\($0.id) \(($0.pageIds ?? []).sorted()) \($0.quote?.pageId ?? "-")" } + l.cards.filter { $0.by != nil }.map { "\($0.id) \($0.pageId ?? "-")" }
        }
        XCTAssertEqual(own(mended.lib), own(whole.lib))
        XCTAssertEqual(StudyEngine.take([row], into: mended.lib, cursor: nil, now: now).lib, mended.lib)
    }

    func testWhatGivesWayLeavesWhatTheLearnerLookedUp() throws {
        func about(_ by: String) -> StudyRow? { fx.rows.first { if case .lessons(let b, let w) = $0.body { return w == by && b.setId == "econ" } else { return false } } }
        var phone = StudyEngine.apply(try XCTUnwrap(about(Writer.device)), to: fx.before, now: now)
        let i = try XCTUnwrap(phone.lessons.firstIndex { $0.by == Writer.device }), old = phone.lessons[i]
        phone.lessons[i].more = [MoreItem(id: "lk-own", title: "Elasticity", text: "How strongly buyers react.", url: "https://en.wikipedia.org/wiki/Elasticity", source: "Wikipedia", at: "2026-12-21T12:00:00.000Z")]
        let next = StudyEngine.apply(try XCTUnwrap(about(Writer.assistant)), to: phone, now: now)
        XCTAssertFalse(next.lessons.contains { $0.by == Writer.device })
        let home = try XCTUnwrap(next.lessons.first { $0.by == Writer.assistant && ($0.pageIds ?? []).contains(old.pageIds![0]) })
        XCTAssertEqual(home.more?.map(\.id), ["lk-own"])
    }

    /// The first row of lessons `by` wrote for a set.
    private func lessons(_ by: String, _ setId: String) throws -> Int {
        try XCTUnwrap(fx.rows.firstIndex { if case .lessons(let b, let w) = $0.body { return w == by && b.setId == setId } else { return false } })
    }

    func testAQuestionAnAssistantAddedStaysWhenItsTopicGivesWay() throws {
        func ask(_ question: String, _ page: String? = nil) -> QuestionDraft { QuestionDraft(form: "recall", question: question, answer: "Nobody can judge a reason they never heard.", pageId: page) }
        // As add_more sends them, without a page, and with one.
        var lib = StudyEngine.apply(StudyRow(id: "adadadad0001", createdAt: "2026-12-25T10:00:00.000Z", body: .more(lessonId: "lOld", items: [], questions: [ask("Why does Mill want to hear the other side?"), ask("What does a judge need?", "lp1")])), to: fx.before, now: now)
        let ids = lib.cards.filter { $0.by == Writer.assistant }.map(\.id)
        lib = StudyEngine.apply(StudyRow(id: "anananan0001", createdAt: "2026-12-25T11:00:00.000Z", body: .answer(cardId: ids[0], grade: .good)), to: lib, now: now)
        let row = fx.rows[try lessons(Writer.assistant, "liberty")]
        var next = StudyEngine.apply(row, to: lib, now: now)
        let cards = try ids.map { id in try XCTUnwrap(next.cards.first { $0.id == id }) }
        XCTAssertEqual(cards.map(\.srs.reps), [1, 0])
        XCTAssertTrue(cards.allSatisfy { c in next.lessons.first { $0.id == c.lessonId }?.by == Writer.assistant })
        XCTAssertFalse(next.lessons.contains { $0.id == "lOld" })
        XCTAssertFalse(StudyEngine.settleWritten(&next))
        // While its topic keeps something from a page nobody has read, the question stays on it.
        var page = try XCTUnwrap(lib.pages.first { $0.projectId == "liberty" }), other = try XCTUnwrap(lib.cards.first { $0.lessonId == "lOld" })
        page.id = "lp-new"; other.id = "c-new"; other.pageId = page.id
        lib.pages.append(page); lib.cards.append(other)
        let partly = StudyEngine.apply(row, to: lib, now: now)
        XCTAssertEqual(Set(partly.cards.filter { $0.lessonId == "lOld" }.map(\.id)), [ids[0], "c-new"])
    }

    func testAThemeAMergeBringsBackWithoutItsQuestionsGoesAgain() throws {
        let last = try lessons(Writer.assistant, "econ")
        var there = StudyEngine.apply(Array(fx.rows[..<last]), to: fx.before, now: now)
        var here = StudyEngine.apply(Array(fx.rows[...last]), to: fx.before, now: now)
        let i = try XCTUnwrap(there.lessons.firstIndex { $0.by == Writer.device }), id = there.lessons[i].id
        there.lessons[i].more = [MoreItem(id: "lk-own", title: "Elasticity", text: "How strongly buyers react.", url: "https://en.wikipedia.org/wiki/Elasticity", source: "Wikipedia", at: "2026-12-26T12:00:00.000Z")]
        // The other device also has a question an assistant added to it that has not come here yet.
        let draft = QuestionDraft(form: "recall", question: "Who feels a tax on what they must buy?", answer: "The buyers, since they cannot do without it.")
        there = StudyEngine.apply(StudyRow(id: "adadadad0002", createdAt: "2026-12-25T10:00:00.000Z", body: .more(lessonId: id, items: [], questions: [draft])), to: there, now: now)
        here.mergeAccountCopy(there)
        let added = try XCTUnwrap(here.cards.first { $0.lessonId == id })
        XCTAssertEqual(here.cards.filter { $0.lessonId == id }.map(\.question), [draft.question])
        XCTAssertTrue(StudyEngine.settleWritten(&here))
        XCTAssertFalse(here.lessons.contains { $0.id == id })
        XCTAssertEqual(here.lessons.filter { ($0.more ?? []).contains { $0.id == "lk-own" } }.map(\.by), [Writer.assistant])
        let home = try XCTUnwrap(here.cards.first { $0.id == added.id }).lessonId
        XCTAssertEqual(here.lessons.first { $0.id == home }?.by, Writer.assistant)
        XCTAssertFalse(StudyEngine.settleWritten(&here))
    }

    func testNewPagesNeverGoIntoAWrittenTheme() throws {
        var lib = after
        let written = try XCTUnwrap(lib.lessons.first { $0.isWritten }), project = try XCTUnwrap(lib.project(written.projectId))
        let own = lib.cards(of: written.id)
        for n in 1...2 {
            let card = BuiltCard(statement: "Statement \(n) is new here.", cloze: "", question: "", answer: "new", distractors: [], falseStatement: "")
            lib.addLessons(to: project, build: BuildResult(lessons: [BuiltLesson(title: written.title.uppercased(), summary: "", cards: [card])], quotes: []), quotes: nil, now: now)
        }
        XCTAssertEqual(lib.cards(of: written.id), own)
        let made = lib.lessons.filter { l in !after.lessons.contains { $0.id == l.id } }
        XCTAssertEqual(made.map(\.title), ["\(written.title.uppercased()) 2"], "The second page joins the first one's topic")
        XCTAssertEqual(lib.cards(of: made[0].id).count, 2)
    }

    func testAMergeCannotBringBackWhatThisPhonesModelReplaced() {
        let theme = ThemeDraft(title: "Silenced Opinions", idea: "Silencing an opinion robs everyone.", teach: "", pageIds: ["lp1"],
                               questions: [QuestionDraft(form: "recall", question: "What does silencing an opinion do?", answer: "It robs everyone, also those who disagree.", pageId: "lp1")])
        let phone = StudyEngine.apply(DeviceLessons.row(setId: "liberty", theme: theme, now: now), to: fx.before, now: now)
        let gone = Set(fx.before.cards.map(\.id)).subtracting(phone.cards.map(\.id))
        XCTAssertTrue(gone.contains("c1"))
        var merged = phone
        merged.mergeAccountCopy(fx.before)
        XCTAssertTrue(StudyEngine.settleWritten(&merged))
        XCTAssertTrue(gone.isDisjoint(with: merged.cards.map(\.id)))
        XCTAssertEqual(Set(merged.cards.map(\.id)), Set(phone.cards.map(\.id)), "What was built from the other pages stays")
        XCTAssertFalse(StudyEngine.settleWritten(&merged))
    }

    func testAnAnswerGoesByWhenItWasGivenHoweverItIsWritten() throws {
        XCTAssertEqual(["2026-12-26T09:00:00.123Z", "2026-12-26T09:00:00.1234+00:00", "2026-12-26T09:00:00+00:00", "", "soon"].map(ISO.stamp),
                       ["2026-12-26T09:00:00.123000", "2026-12-26T09:00:00.123400", "2026-12-26T09:00:00.000000", "", "soon"])
        var said = after
        let i = try XCTUnwrap(said.cards.firstIndex { $0.id == "st111111112222-0-0" })
        said.cards[i].answered = "2026-12-26T09:00:00.123Z"
        func answer(_ at: String) -> Library { StudyEngine.apply(StudyRow(id: "same-ms", createdAt: at, body: .answer(cardId: "st111111112222-0-0", grade: .again)), to: said, now: now) }
        XCTAssertEqual(answer("2026-12-26T09:00:00.1234+00:00").cards[i].srs.state, "learning")
        XCTAssertEqual(answer("2026-12-26T09:00:00.123+00:00"), said, "The very same moment")
        XCTAssertEqual(answer("2026-12-26T09:00:00.1229+00:00"), said, "Before it")
    }

    func testANewThemeKeepsOneItemForEachAddressEightAtMost() {
        guard case .lessons(var body, let by) = fx.rows[0].body else { return XCTFail() }
        func kept(_ ns: [Int]) -> [String] {
            body.themes[0].more = ns.map { MoreDraft(title: "Item \($0)", text: "Looked up.", url: "https://example.org/\($0)", source: "Wikipedia") }
            return StudyEngine.apply(StudyRow(id: fx.rows[0].id, createdAt: fx.rows[0].createdAt, body: .lessons(body, by: by)), to: fx.before, now: now).lessons.first { $0.id == "st111111112222-0" }?.more?.map(\.url) ?? []
        }
        XCTAssertEqual(kept([1, 2, 1]), ["https://example.org/2", "https://example.org/1"])
        XCTAssertEqual(kept(Array(0..<12)).count, 8)
    }

    func testNoWaitingRowIsPushedOutByOthers() {
        let rows = (0..<120).map { StudyRow(id: "wait-\($0)", createdAt: String(format: "2026-12-21T10:00:00.%06d+00:00", $0), body: .answer(cardId: "not-here-\($0)", grade: .good)) }
        let cursor = StudyEngine.take(rows, into: fx.before, cursor: nil, now: now).cursor
        XCTAssertEqual(cursor?.waiting?.map(\.id), rows.map(\.id))
        XCTAssertEqual(cursor?.batches.map(\.count), [50, 50, 20])
        XCTAssertEqual(StudyCursor(at: "", ids: [], waiting: nil).batches, [])
    }

    func testAScheduleGoesTheWayTheWebsDoes() {
        for c in fx.schedule {
            let s = c.grades.compactMap(Grade.init(rawValue:)).reduce(c.srs) { SRSEngine.review($0, grade: $1, now: now) }
            XCTAssertEqual(Schedule.After(state: s.state, interval: s.interval, reps: s.reps, lapses: s.lapses, ease: s.ease), c.after)
            XCTAssertNotNil(ISO.date(s.due))
        }
        XCTAssertEqual(SRSEngine.review(Srs(state: "review", ease: 3, interval: .max, due: fx.now, reps: 90, lapses: 0), grade: .easy, now: now).interval, SRSEngine.intervalMax)
    }

    func testAMergeOfTwoDevicesKeepsWhatTheWebsDoes() {
        var mine = fx.merge.local
        mine.mergeAccountCopy(fx.merge.copy)
        XCTAssertEqual(Kept(mine), fx.merge.after)
        // It comes to the same whichever device merges, and a second time changes nothing.
        var theirs = fx.merge.copy
        theirs.mergeAccountCopy(fx.merge.local)
        XCTAssertEqual(Kept(theirs).inAnyOrder, Kept(mine).inAnyOrder)
        let once = Kept(mine)
        mine.mergeAccountCopy(fx.merge.copy)
        XCTAssertEqual(Kept(mine), once)
    }

    func testARowGivesBackWhatAMergeLeftOut() throws {
        // The other device's lessons are here, but not which pages were read or what the set is about.
        var bare = after
        for i in bare.projects.indices { bare.projects[i].written = nil; bare.projects[i].about = nil }
        let again = StudyEngine.apply(fx.rows, to: bare, now: now)
        XCTAssertEqual(Summary(again, now: now), Summary(after, now: now))
        XCTAssertEqual(StudyEngine.waitingPages(again, projectId: "liberty"), [])
        XCTAssertEqual(again.events, bare.events)
        XCTAssertEqual(StudyEngine.apply(fx.rows, to: again, now: now), again)

        // The same for a theme a row added to: its new text and page come back, and an older row never replaces them.
        let adds = try XCTUnwrap(fx.rows.first { if case .lessons(let b, _) = $0.body { return b.themes.contains { $0.addTo != nil } } else { return false } })
        guard case .lessons(var body, let by) = adds.body, let target = body.themes[0].addTo else { return XCTFail() }
        body.themes[0].idea = "A better claim about it."; body.themes[0].teach = "A better text about it."; body.themes[0].pageIds = ["lp3"]
        let row = StudyRow(id: adds.id, createdAt: adds.createdAt, body: .lessons(body, by: by))
        let start = StudyEngine.apply([fx.rows[0]], to: fx.before, now: now)
        let whole = StudyEngine.apply(row, to: start, now: now)
        func theme(_ lib: Library) -> Lesson? { lib.lessons.first { $0.id == target } }
        XCTAssertEqual([theme(whole)?.idea, theme(whole)?.summary, theme(whole)?.teach], ["A better claim about it.", "A better claim about it.", "A better text about it."])
        var half = whole
        half.lessons[try XCTUnwrap(half.lessons.firstIndex { $0.id == target })] = try XCTUnwrap(theme(start))
        let mended = StudyEngine.apply(row, to: half, now: now)
        XCTAssertEqual(theme(mended), theme(whole))
        XCTAssertEqual(mended.cards.count, whole.cards.count)
        body.themes[0].idea = "An older claim about it."
        body.themes[0].questions = [QuestionDraft(form: "recall", question: "What did the older row ask about this?", answer: "Something else, long before the newer one.")]
        XCTAssertEqual(theme(StudyEngine.apply(StudyRow(id: "99999999-1111-4111-8111-111111111111", createdAt: "2026-12-20T09:00:00.000000+00:00", body: .lessons(body, by: by)), to: whole, now: now))?.idea, "A better claim about it.")
    }

    func testAnUnreadableRowNeverStopsTheOthers() throws {
        let json = #"[{"id":"a","created_at":"2026-12-26T09:00:00+00:00","kind":"lessons","body":{"setId":5}},{"id":"b","created_at":"2026-12-26T09:00:01+00:00","kind":"later","body":{}},{"id":"c","created_at":"2026-12-26T09:00:02.123456+00:00","kind":"answer","body":{"cardId":"c3","grade":"hard"}}]"#
        let rows = try JSONDecoder().decode([StudyRow].self, from: Data(json.utf8))
        XCTAssertEqual(rows.map(\.body), [.unknown, .unknown, .answer(cardId: "c3", grade: .hard)])
        let lib = StudyEngine.apply(rows, to: fx.before, now: now)
        XCTAssertEqual(lib.cards.first { $0.id == "c3" }?.srs.reps, 3)
    }

    func testWhatAFreeAnswerBringsBack() {
        for b in fx.blank { XCTAssertEqual(StudyEngine.recalledThemes(after, projectId: b.projectId, text: b.text), b.themes, b.text) }
        for c in fx.covered { XCTAssertEqual(StudyEngine.coveredPoints(c.text, points: c.points, question: c.question), c.covered, c.text) }
    }

    func testConnectionsShowFromBothSides() {
        XCTAssertEqual(StudyEngine.links(after).count, 1)
        XCTAssertEqual(StudyEngine.links(after, lessonId: "st222222222222-0").first?.to.id, "st111111112222-0")
        XCTAssertEqual(StudyEngine.waitingPages(fx.before, projectId: "liberty"), ["lp1", "lp2", "lp3"])
        XCTAssertEqual(StudyEngine.waitingPages(after, projectId: "liberty"), [])
    }

    func testGradesOfAnOpenAnswer() {
        XCTAssertEqual([(3, 3, false), (3, 3, true), (2, 3, false), (1, 3, false), (0, 3, false)].map { StudyEngine.grade(got: $0.0, of: $0.1, helped: $0.2) }, [.good, .hard, .hard, .again, .again])
    }

    /// An older build of the app drops what it cannot read; the account's copy keeps it (spec 35).
    func testTheAccountCopyKeepsWhatAnOlderBuildDropped() throws {
        let copy = try XCTUnwrap(JSONSerialization.jsonObject(with: AccountSave.backupForm(after).encoded()) as? [String: Any])
        var dropped = after
        for i in dropped.lessons.indices { dropped.lessons[i].by = nil; dropped.lessons[i].teach = nil; dropped.lessons[i].links = nil }
        for i in dropped.cards.indices { dropped.cards[i].why = nil; dropped.cards[i].by = nil }
        for i in dropped.projects.indices { dropped.projects[i].written = nil; dropped.projects[i].about = nil }
        let out = try AccountSave.decode(AccountSave.exactCopy(dropped, over: copy))
        XCTAssertEqual(out.lessons, after.lessons)
        XCTAssertEqual(out.cards, after.cards)
        XCTAssertEqual(out.projects, after.projects)
        // And this iPhone gets it back with the next merge.
        dropped.mergeAccountCopy(after)
        XCTAssertEqual(dropped.lessons, after.lessons)
        XCTAssertEqual(dropped.cards, after.cards)
    }
}
