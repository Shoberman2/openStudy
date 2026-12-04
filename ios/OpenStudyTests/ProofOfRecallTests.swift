import XCTest

/// Proof of recall on the iPhone (spec 36), ported from the web's engine/mastery.test.ts and
/// engine/proof-lane.test.ts, with the web's own verdicts for "the answer is on screen" as a parity table.
final class ProofOfRecallTests: XCTestCase {
    // Fixed clocks in a zone with daylight saving time (spring forward on 2026-03-08).
    let ny: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "America/New_York")!; return c }()
    func local(_ s: String) -> Date {
        let f = DateFormatter()
        f.calendar = ny; f.timeZone = ny.timeZone; f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        return f.date(from: s)!
    }
    func at(_ s: String) -> String { ISO.string(local(s)) }
    var n = 0
    /// A correct, unaided recall from memory, answered at `when` (local time), due at its local midnight.
    func recall(_ when: String, card: String = "c1", mode: String = "recall", variant: String? = nil, session: String? = nil,
                dueAt: String?? = .none, assisted: Bool = false, verdict: String = "correct", began: String? = nil, chosen: Bool? = nil, day: String? = nil) -> ProofAttempt {
        n += 1
        let due: String? = dueAt ?? at(String(when.prefix(10)) + "T00:00:00")
        return ProofAttempt(card: card, mode: mode, variant: variant, session: session ?? "s\(n)", at: at(when), day: day ?? DayKey.of(local(when), calendar: ny),
                            dueAt: due, assisted: assisted, verdict: verdict, began: began, chosen: chosen)
    }
    func ex(_ s: String) -> Exposure { Exposure(at: at(s), day: DayKey.of(local(s), calendar: ny)) }
    var exposed: Exposure { ex("2026-03-01T09:00:00") }
    func status(_ a: [ProofAttempt], _ e: Exposure?, due: Bool = false) -> Mastery.ConceptStatus { Mastery.conceptStatus(a, exposure: e, due: due) }

    // MARK: Remembered

    func testRememberedNeedsTwoUnaidedRecallsOnDifferentDatesOneAWeekAfterFirstExposure() {
        XCTAssertNil(status([recall("2026-03-02T09:00:00")], exposed).stage)
        let twoEarly = [recall("2026-03-02T09:00:00"), recall("2026-03-05T09:00:00")]
        XCTAssertNil(status(twoEarly, exposed).stage)
        let s = status(twoEarly + [recall("2026-03-08T08:00:00")], exposed)
        XCTAssertEqual(s.stage, .remembered)
        XCTAssertEqual(s.rememberedOn, "2026-03-08")
        XCTAssertEqual(s.recallDays, ["2026-03-02", "2026-03-05", "2026-03-08"])
    }

    func testCalendarDatesSoDaylightSavingNeverMovesTheLine() {
        XCTAssertEqual(Mastery.daysBetween("2026-03-01", "2026-03-08"), 7)
        XCTAssertEqual(status([recall("2026-03-03T09:00:00"), recall("2026-03-08T08:30:00")], exposed).rememberedOn, "2026-03-08")
        XCTAssertNil(status([recall("2026-03-03T09:00:00"), recall("2026-03-07T23:59:00")], exposed).stage)
        XCTAssertEqual(status([recall("2026-11-02T09:00:00"), recall("2026-11-08T00:01:00")], ex("2026-11-01T08:00:00")).rememberedOn, "2026-11-08")
    }

    func testTwoRecallsOnOneDateCountOnce() {
        XCTAssertNil(status([recall("2026-03-09T09:00:00"), recall("2026-03-09T18:00:00")], exposed).stage)
    }

    func testNoCreditForHelpCloseWrongEarlyNewOrBeforeExposure() {
        let late = recall("2026-03-10T09:00:00"), one = recall("2026-03-03T09:00:00")
        XCTAssertEqual(status([one, late], exposed).stage, .remembered)
        var helped = late; helped.assisted = true
        XCTAssertNil(status([one, helped], exposed).stage)
        var close = late; close.verdict = "close"
        XCTAssertNil(status([one, close], exposed).stage)
        var wrong = late; wrong.verdict = "wrong"
        XCTAssertNil(status([one, wrong], exposed).stage)
        var early = late; early.dueAt = at("2026-03-12T00:00:00")
        XCTAssertNil(status([one, early], exposed).stage)
        var new = one; new.dueAt = nil
        XCTAssertNil(status([new, late], exposed).stage)
        XCTAssertNil(status([recall("2026-02-27T09:00:00"), late], exposed).stage)
        XCTAssertNil(status([one, late], nil).stage)
    }

    func testOnlyTheFirstAnswerAfterACardFallsDueCounts() {
        let first = recall("2026-03-03T09:00:00")
        let tabA = recall("2026-03-08T09:00:00", dueAt: at("2026-03-08T00:00:00"))
        let tabB = recall("2026-03-09T09:00:00", dueAt: at("2026-03-08T00:00:00"))
        XCTAssertEqual(status([first, tabA, tabB], exposed).recallDays, ["2026-03-03", "2026-03-08"])
        XCTAssertEqual(status([first, tabB], exposed).recallDays, ["2026-03-03", "2026-03-09"])
        var helped = tabA; helped.assisted = true
        XCTAssertEqual(status([first, helped, tabB], exposed).recallDays, ["2026-03-03"])
        var wrong = tabA; wrong.verdict = "wrong"
        XCTAssertEqual(status([first, wrong, tabB], exposed).recallDays, ["2026-03-03"])
    }

    func testAnAnswerElsewhereAfterThisDrillBeganTakesTheCreditAway() {
        let first = recall("2026-03-03T09:00:00")
        let began = at("2026-03-09T20:00:00")
        let early = recall("2026-03-09T21:00:00", dueAt: at("2026-03-10T00:00:00"), began: at("2026-03-09T20:30:00"))
        let tabA = recall("2026-03-10T01:00:00", dueAt: at("2026-03-10T00:00:00"), began: began)
        XCTAssertEqual(status([first, tabA], exposed).recallDays, ["2026-03-03", "2026-03-10"])
        XCTAssertEqual(status([first, early, tabA], exposed).recallDays, ["2026-03-03"])
        var before = early; before.at = at("2026-03-09T19:00:00")
        XCTAssertEqual(status([first, before, tabA], exposed).recallDays, ["2026-03-03", "2026-03-10"])
    }

    func testAChosenAnswerReviewedTheCardButIsNeverProof() {
        let first = recall("2026-03-03T09:00:00")
        let chosen = recall("2026-03-08T09:00:00", dueAt: .some(nil), assisted: true, chosen: true)
        let tabB = recall("2026-03-09T09:00:00", dueAt: at("2026-03-08T00:00:00"))
        XCTAssertEqual(status([first, chosen, tabB], exposed).recallDays, ["2026-03-03"])
        var dueChosen = chosen; dueChosen.dueAt = at("2026-03-08T00:00:00")
        XCTAssertEqual(status([first, dueChosen], exposed).recallDays, ["2026-03-03"])
    }

    func testNothingIsBackfilledAndAReviewOwedIsShown() {
        XCTAssertEqual(status([], exposed).stage, nil)
        XCTAssertEqual(status([], exposed).recallDays, [])
        let s = status([recall("2026-03-03T09:00:00"), recall("2026-03-10T09:00:00")], exposed, due: true)
        XCTAssertEqual(s.stage, .remembered); XCTAssertTrue(s.reviewDue)
        let t = status([recall("2026-03-03T09:00:00")], exposed, due: true)
        XCTAssertNil(t.stage); XCTAssertTrue(t.reviewDue)
    }

    func testAnAnswerOnTheDateOfFirstExposureIsFirstSight() {
        let firstDrill = recall("2026-03-01T10:00:00")
        XCTAssertNil(status([firstDrill, recall("2026-03-08T09:00:00")], exposed).stage)
        XCTAssertEqual(status([firstDrill, recall("2026-03-02T09:00:00"), recall("2026-03-08T09:00:00")], exposed).rememberedOn, "2026-03-08")
    }

    func testStoredLocalDatesDecideSoMovingTimeZonesChangesNothing() {
        let utc = Exposure(at: "2026-03-01T01:00:00.000Z", day: "2026-03-01")
        let answers = [recall("2026-03-02T09:00:00", day: "2026-03-02"), recall("2026-03-07T09:00:00", day: "2026-03-07")]
        XCTAssertNil(status(answers, utc).stage)
    }

    // MARK: Applied and Connected

    var remembered: [ProofAttempt] { [recall("2026-03-03T09:00:00"), recall("2026-03-10T09:00:00")] }
    func task(_ mode: String, _ when: String, _ variant: String, assisted: Bool = false, verdict: String = "correct") -> ProofAttempt {
        recall(when, mode: mode, variant: variant, dueAt: .some(nil), assisted: assisted, verdict: verdict)
    }

    func testAppliedAndConnectedNeedFirstTriesOnLaterDates() {
        XCTAssertEqual(status(remembered + [task("apply", "2026-03-10T10:00:00", "v1")], exposed).stage, .remembered)
        let applied = status(remembered + [task("apply", "2026-03-11T10:00:00", "v1")], exposed)
        XCTAssertEqual(applied.stage, .applied); XCTAssertEqual(applied.appliedOn, "2026-03-11")
        XCTAssertEqual(status(remembered + [task("apply", "2026-03-11T10:00:00", "v1", assisted: true)], exposed).stage, .remembered)
        let missed = task("apply", "2026-03-11T10:00:00", "v1", verdict: "wrong")
        XCTAssertEqual(status(remembered + [missed, task("apply", "2026-03-12T10:00:00", "v1")], exposed).stage, .remembered)
        XCTAssertEqual(status(remembered + [missed, task("apply", "2026-03-12T10:00:00", "v2")], exposed).appliedOn, "2026-03-12")
        let base = remembered + [task("apply", "2026-03-11T10:00:00", "v1")]
        XCTAssertEqual(status(base + [task("connect", "2026-03-11T11:00:00", "k1")], exposed).stage, .applied)
        XCTAssertEqual(status(base + [task("connect", "2026-03-12T11:00:00", "k1")], exposed).connectedOn, "2026-03-12")
        XCTAssertEqual(status(remembered + [task("connect", "2026-03-12T11:00:00", "k1")], exposed).stage, .remembered)
    }

    // MARK: Recording

    func testTheFirstAnswerPerSessionCardModeAndVariantIsKept() {
        var log = ProofLog()
        let a = recall("2026-03-10T09:00:00", session: "S")
        Mastery.record(a, in: &log, now: local("2026-03-10T10:00:00"))
        var again = a; again.verdict = "wrong"; again.at = at("2026-03-10T09:00:05")
        Mastery.record(again, in: &log, now: local("2026-03-10T10:00:00"))
        XCTAssertEqual(Array(log.proofs.keys), ["S|c1|recall|"])
        XCTAssertEqual(log.proofs["S|c1|recall|"]?.verdict, "correct")
    }

    func testAttemptsOlderThan400DaysDecideNothingAndAreDropped() {
        let card = Card(id: "c1", lessonId: "L", projectId: "P", kind: "fact", statement: "Fact",
                        srs: Srs(state: "review", ease: 2.5, interval: 3, due: at("2026-03-20T00:00:00"), reps: 2, lapses: 0))
        var log = ProofLog()
        Mastery.markExposed(["c1"], in: &log, now: local("2026-03-01T09:00:00"), calendar: ny)
        for a in remembered { Mastery.record(a, in: &log, now: local("2026-03-10T10:00:00")) }
        XCTAssertEqual(Mastery.topicEvidence(lessonId: "L", cards: [card], log: log, now: local("2026-04-01T09:00:00")).stage, .remembered)
        XCTAssertNil(Mastery.topicEvidence(lessonId: "L", cards: [card], log: log, now: local("2027-05-01T09:00:00")).stage)
        var pruned = ProofLog()
        Mastery.record(recall("2025-01-01T09:00:00", session: "old"), in: &pruned, now: local("2025-01-01T10:00:00"))
        Mastery.record(recall("2026-03-10T09:00:00", session: "new"), in: &pruned, now: local("2026-03-10T10:00:00"))
        XCTAssertEqual(pruned.proofs.values.map(\.session), ["new"])
    }

    func testStoredProofsReadBackAndMalformedOnesAreDropped() throws {
        var log = ProofLog()
        let a = recall("2026-03-10T09:00:00", session: "S", dueAt: at("2026-03-09T09:00:00"))
        Mastery.record(a, in: &log, now: local("2026-03-10T10:00:00"))
        Mastery.markExposed(["a"], in: &log, now: local("2026-03-01T09:00:00"), calendar: ny)
        var impossible = a; impossible.session = "T"; impossible.day = "2026-04-31"
        log.proofs["impossible"] = impossible
        var month = a; month.session = "U"; month.day = "2026-13-01"
        log.proofs["month"] = month
        log.exposures["worse"] = Exposure(at: exposed.at, day: "2026-02-30")
        log.exposures["badTime"] = Exposure(at: "yesterday", day: "2026-03-01")
        let back = try JSONDecoder().decode(ProofLog.self, from: JSONEncoder().encode(log)).checked()
        XCTAssertEqual(back.proofs, ["S|c1|recall|": a])
        XCTAssertEqual(back.exposures, ["a": exposed])
    }

    func testFirstExposureIsTheFirstTimeACardWasStudied() {
        var log = ProofLog()
        Mastery.markExposed(["a", "b"], in: &log, now: local("2026-03-01T09:00:00"), calendar: ny)
        Mastery.markExposed(["b", "c"], in: &log, now: local("2026-03-05T09:00:00"), calendar: ny)
        XCTAssertEqual(log.exposures, ["a": exposed, "b": exposed, "c": ex("2026-03-05T09:00:00")])
    }

    // MARK: A topic's evidence

    func testATopicIsTheLowestStageAmongItsStudiedCards() {
        func card(_ id: String, _ lesson: String = "L") -> Card {
            Card(id: id, lessonId: lesson, projectId: "P", kind: "fact", statement: "Fact \(id)",
                 srs: Srs(state: "review", ease: 2.5, interval: 3, due: at("2026-03-20T00:00:00"), reps: 2, lapses: 0))
        }
        let cards = [card("a"), card("b"), card("c"), card("x", "other")]
        var log = ProofLog()
        Mastery.markExposed(["a", "b", "x"], in: &log, now: local("2026-03-01T09:00:00"), calendar: ny)
        let now = local("2026-03-10T12:00:00")
        var ev = Mastery.topicEvidence(lessonId: "L", cards: cards, log: log, now: now)
        XCTAssertNil(ev.stage); XCTAssertEqual(ev.studied, 2)
        func prove(_ id: String) {
            for a in [recall("2026-03-03T09:00:00", card: id), recall("2026-03-10T09:00:00", card: id)] { Mastery.record(a, in: &log, now: now) }
        }
        prove("a")
        ev = Mastery.topicEvidence(lessonId: "L", cards: cards, log: log, now: now)
        XCTAssertNil(ev.stage); XCTAssertEqual(ev.counts[.remembered], 1)
        prove("b")
        ev = Mastery.topicEvidence(lessonId: "L", cards: cards, log: log, now: now)
        XCTAssertEqual(ev.stage, .remembered); XCTAssertEqual(ev.counts[.remembered], 2); XCTAssertEqual(ev.reviewDue, 0)
        XCTAssertEqual(Mastery.topicEvidence(lessonId: "L", cards: cards, log: log, now: local("2026-03-21T09:00:00")).reviewDue, 2)
    }

    // MARK: A drill's proof session

    func fact(_ id: String, project: String = "P", kind: String = "fact", state: String = "review", due: String) -> Card {
        Card(id: id, lessonId: "L", projectId: project, kind: kind, statement: "Fact \(id) has a key word", cloze: "key",
             srs: Srs(state: state, ease: 2.5, interval: 3, due: due, reps: 2, lapses: 0))
    }
    func exercise(_ kind: ExerciseKind, _ ids: [String], retry: Bool = false) -> Exercise {
        var e = Exercise(kind: kind, cardIds: ids)
        e.isRetry = retry
        e.body = "Fact ____ has a key word"; e.answer = "key"
        return e
    }

    func testADrillSnapshotsEachCardAsItBeganAndKeepsOnlyYourOwnFacts() {
        let now = local("2026-03-10T09:00:00")
        let cards = [fact("due", due: at("2026-03-09T00:00:00")), fact("early", due: at("2026-03-12T00:00:00")),
                     fact("new", state: "new", due: at("2026-03-10T09:00:00")), fact("sample", project: "S", due: at("2026-03-09T00:00:00")),
                     fact("quote", kind: "quote", due: at("2026-03-09T00:00:00"))]
        let s = ProofSession(exercises: cards.map { exercise(.type, [$0.id]) }, cards: cards, sampleProjects: ["S"], now: now)
        XCTAssertEqual(s.eligible, ["due": "due", "early": "early", "new": "new", "sample": "due", "quote": "due"])
        XCTAssertEqual(s.dueAt["due"], at("2026-03-09T00:00:00"))
        XCTAssertNil(s.dueAt["new"])
        XCTAssertEqual(s.proofCards, ["due", "early", "new"])
    }

    func testTypedAnswersRecordRecallChosenOnesReviewAndRetriesOrApplyRecordNothing() {
        let now = local("2026-03-10T09:00:00")
        var cards = [fact("a", due: at("2026-03-09T00:00:00"))]
        let s = ProofSession(exercises: [exercise(.type, ["a"])], cards: cards, sampleProjects: [], now: now)
        let typed = s.attempts(for: exercise(.type, ["a"]), result: .correct, assisted: false, cards: cards, now: now, calendar: ny)
        XCTAssertEqual(typed.count, 1)
        XCTAssertEqual(typed[0].dueAt, at("2026-03-09T00:00:00"))
        XCTAssertEqual(typed[0].day, "2026-03-10")
        XCTAssertFalse(typed[0].assisted); XCTAssertNil(typed[0].chosen)
        let chosen = s.attempts(for: exercise(.mc, ["a"]), result: .correct, assisted: false, cards: cards, now: now, calendar: ny)
        XCTAssertEqual(chosen.first?.chosen, true); XCTAssertEqual(chosen.first?.assisted, true); XCTAssertNil(chosen.first?.dueAt)
        XCTAssertTrue(s.attempts(for: exercise(.type, ["a"], retry: true), result: .correct, assisted: false, cards: cards, now: now).isEmpty)
        XCTAssertTrue(s.attempts(for: exercise(.apply, ["a"]), result: .correct, assisted: false, cards: cards, now: now).isEmpty)
        // Another drill or a Practice Test reviewed the card since: the old due date earns nothing.
        cards[0].srs.due = at("2026-03-20T00:00:00")
        XCTAssertNil(s.attempts(for: exercise(.type, ["a"]), result: .correct, assisted: false, cards: cards, now: now).first?.dueAt)
    }

    func testOnlyTheDrillsOwnAnswersEarnTheMoment() {
        let card = fact("a", due: at("2026-03-10T00:00:00"))
        var log = ProofLog()
        // Every write uses the fixture's own clock, so the 400-day pruning never ages this test out.
        let now = local("2026-03-10T12:00:00")
        Mastery.markExposed(["a"], in: &log, now: local("2026-03-01T09:00:00"), calendar: ny)
        Mastery.record(recall("2026-03-03T09:00:00", card: "a", session: "one"), in: &log, now: now)
        XCTAssertEqual(Mastery.earnedBy(session: "two", cards: [card], log: log, ids: ["a"], now: now), [])
        Mastery.record(recall("2026-03-10T09:00:00", card: "a", session: "two"), in: &log, now: now)
        XCTAssertEqual(Mastery.earnedBy(session: "two", cards: [card], log: log, ids: ["a"], now: now), ["a"])
        // Remembered already before this drill's answer: nothing new to celebrate.
        var earlier = log
        Mastery.record(recall("2026-03-09T09:00:00", card: "a", session: "three"), in: &earlier, now: now)
        XCTAssertEqual(Mastery.earnedBy(session: "two", cards: [card], log: earlier, ids: ["a"], now: now), [])
    }

    // MARK: The answer on screen (the web's rule, verdict for verdict)

    struct ShownCase: Decodable { let kind: String; let text: String; let answer: String; let shown: Bool }

    func testTheAnswerOnScreenMatchesTheWebCaseForCase() throws {
        let url = try XCTUnwrap(Bundle(for: ProofOfRecallTests.self).url(forResource: "shown-parity", withExtension: "json"))
        let cases = try JSONDecoder().decode([ShownCase].self, from: Data(contentsOf: url))
        XCTAssertGreaterThan(cases.count, 80)
        for c in cases {
            var e = Exercise(kind: c.kind == "term-type" ? .termType : .type, cardIds: ["c"])
            e.body = c.text; e.answer = c.answer
            XCTAssertEqual(Shown.answerShown(e), c.shown, "\(c.kind): \(c.text) / \(c.answer)")
        }
        var quote = Exercise(kind: .qRecall, cardIds: ["c"])
        quote.body = "The proof takes"; quote.answer = "The proof takes practice."
        XCTAssertTrue(Shown.answerShown(quote))
        var mc = Exercise(kind: .mc, cardIds: ["c"])
        mc.body = "Which is a queue?"; mc.answer = "queue"
        XCTAssertFalse(Shown.answerShown(mc))
    }

    func testMemoryXPUsesTheSameRule() {
        var e = Exercise(kind: .type, cardIds: ["c"])
        e.body = "The ____ (a QUEUE!) serves first in, first out."; e.answer = "Queue"
        XCTAssertEqual(MemoryXP.point(e, result: .correct, seen: []), 0)
        e.body = "A ____ serves items first in, first out."
        XCTAssertEqual(MemoryXP.point(e, result: .correct, seen: []), 1)
    }

    // MARK: Practice asks studied ideas from memory

    func testPracticeAsksStudiedIdeasFromMemory() throws {
        let url = try XCTUnwrap(Bundle(for: ProofOfRecallTests.self).url(forResource: "sample-library", withExtension: "json"))
        var lib = try Library.decode(Data(contentsOf: url))
        let past = ISO.string(Date().addingTimeInterval(-3600))
        for i in lib.cards.indices { lib.cards[i].srs = Srs(state: "review", ease: 2.5, interval: 1, due: past, reps: 1, lapses: 0) }
        let blanks = SessionBuilder.KeyBlanks(pool: lib.cards.filter { !$0.isPicture })
        let facts = lib.cards.filter { !$0.isQuote && !$0.isPicture }
        let recall = Set(facts.map(\.id))
        for seed in 1...6 {
            var rng = SeededRNG(seed: UInt64(seed))
            let out = SessionBuilder.practice(cards: lib.cards, profile: lib.profile, recall: recall, rng: &rng)
            XCTAssertFalse(out.isEmpty)
            for e in out {
                guard let c = facts.first(where: { $0.id == e.cardIds.first }) else { continue }
                if c.isDefinition {
                    XCTAssertEqual(e.kind, .termType, c.statement)
                } else if blanks.word(c) != nil {
                    XCTAssertEqual(e.kind, .type, c.statement)
                    XCTAssertTrue(e.body.contains("____"), e.body)
                    XCTAssertEqual(e.answer.lowercased(), blanks.word(c)?.lowercased())
                } else {
                    XCTAssertEqual(e.kind, .mc, c.statement)
                }
            }
        }
    }

    // MARK: The moment

    func testIdeasRememberedComeFirstWithTheWebsWords() {
        // A drill that reaches a 7-day streak and moves its topic up a level, and makes two ideas Remembered.
        let utc: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
        func day(_ d: Int) -> Date { utc.date(from: DateComponents(year: 2026, month: 10, day: d, hour: 12))! }
        var before = Library()
        for d in 1...6 { StreakEngine.recordDay(&before, now: day(d), calendar: utc) }
        var lesson = Lesson(projectId: "P", title: "Cells", summary: "", order: 0, level: 1)
        before.lessons = [lesson]
        var after = before
        StreakEngine.recordDay(&after, now: day(7), calendar: utc)
        lesson.level = 2
        after.lessons = [lesson]
        func moment(_ remembered: Int, lesson id: String? = nil) -> Celebration? {
            CelebrationEngine.forDrill(before: before, after: after, lessonId: id, remembered: remembered, now: day(7), calendar: utc)
        }
        XCTAssertEqual(moment(2, lesson: lesson.id), .remembered(count: 2))
        XCTAssertEqual(moment(0, lesson: lesson.id), .streak(days: 7))
        XCTAssertEqual(CelebrationEngine.forDrill(before: after, after: after, lessonId: nil, remembered: 1, now: day(7), calendar: utc), .remembered(count: 1))
        XCTAssertNil(CelebrationEngine.forDrill(before: after, after: after, lessonId: nil, remembered: 0, now: day(7), calendar: utc))
        let one = CelebrationEngine.words(.remembered(count: 1))
        XCTAssertEqual(one.title, "1 Idea Remembered")
        XCTAssertEqual(one.line, "Typed from memory on two days, a week or more after you first saw it.")
        XCTAssertEqual(CelebrationEngine.words(.remembered(count: 2)).title, "2 Ideas Remembered")
        XCTAssertEqual(CelebrationEngine.words(.remembered(count: 2)).line, "Typed from memory on two days, a week or more after you first saw them.")
        XCTAssertEqual(CelebrationEngine.kind(.remembered(count: 2)), "remembered")
    }
}
