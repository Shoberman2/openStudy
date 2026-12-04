import XCTest

/// Bringing the account's library into the iPhone (spec 29, spec 31).
final class AccountCopyTests: XCTestCase {
    func library(_ tag: String, xp: Int, day: String) -> Library {
        var lib = Library()
        let p = Project(id: "p-\(tag)", title: "Book \(tag)", color: .blue)
        let page = Page(id: "pg-\(tag)", projectId: p.id, kind: "screenshot", text: "Text \(tag)", image: "img-\(tag).jpg")
        let lesson = Lesson(id: "l-\(tag)", projectId: p.id, title: "Lesson \(tag)", summary: "", kind: "theme", order: 0)
        var card = Card(id: "c-\(tag)", lessonId: lesson.id, projectId: p.id, pageId: page.id, kind: "fact", statement: "Fact \(tag)", cloze: "Fact")
        card.srs = Srs(state: "review", ease: 2.6, interval: 9, due: "2026-12-20T00:00:00.000Z", reps: 4, lapses: 0)
        lib.projects = [p]; lib.pages = [page]; lib.lessons = [lesson]; lib.cards = [card]
        lib.stats.xp = xp
        lib.stats.dayXP = [day: xp]
        lib.log("session_done")
        return lib
    }

    func testAddsOnlyWhatThisIPhoneLacksAndKeepsItsOwn() {
        var mine = library("a", xp: 50, day: "2026-12-01")
        var other = library("b", xp: 80, day: "2026-12-02")
        // The account's copy has its own version of this iPhone's page: this iPhone's stays.
        var changed = mine.pages[0]; changed.text = "Edited on the web"
        other.pages.append(changed)
        let eventsBefore = mine.events.count
        let added = mine.bringIn(other)
        XCTAssertEqual(added, BroughtIn(projects: 1, pages: 1, lessons: 1, cards: 1))
        XCTAssertEqual(mine.pages.first { $0.id == "pg-a" }?.text, "Text a")
        XCTAssertEqual(Set(mine.projects.map(\.id)), ["p-a", "p-b"])
        // A brought-in card keeps its schedule, and a brought-in page has no picture on this iPhone.
        XCTAssertEqual(mine.cards.first { $0.id == "c-b" }?.srs.interval, 9)
        XCTAssertNil(mine.pages.first { $0.id == "pg-b" }?.image)
        // XP and the days studied merge as an import does; the copy's usage history is not brought in.
        XCTAssertEqual(mine.stats.xp, 80)
        XCTAssertEqual(mine.stats.dayXP["2026-12-01"], 50)
        XCTAssertEqual(mine.stats.dayXP["2026-12-02"], 80)
        XCTAssertEqual(mine.events.count, eventsBefore)
    }

    func testPictureCardsStayOnTheWeb() {
        var mine = Library()
        var other = library("b", xp: 0, day: "2026-12-01")
        other.cards.append(Card(id: "pic", lessonId: "l-b", projectId: "p-b", pageId: "pg-b", kind: "picture", statement: "A cell diagram"))
        XCTAssertEqual(mine.bringIn(other).cards, 1)
        XCTAssertNil(mine.cards.first { $0.id == "pic" })
    }

    func testBringingInTwiceAddsNothing() {
        var mine = library("a", xp: 10, day: "2026-12-01")
        let other = library("b", xp: 10, day: "2026-12-01")
        _ = mine.bringIn(other)
        XCTAssertEqual(mine.bringIn(other), BroughtIn())
    }

    func testReadsTheWebsCopy() throws {
        // The web's backup form: fields the iPhone doesn't use are skipped, never a reason to fail.
        let json = #"{"version":1,"profile":{"onboarded":true,"bringing":["books"],"goals":["remember"],"practice":["mixed"],"dailyGoalXP":20,"pendingGoalDate":"2027-01-01"},"stats":{"xp":120,"streak":3,"longestStreak":5,"freezes":1,"dayXP":{"2026-12-03":40},"recentXP":[{"id":"g1","xp":10}]},"projects":[{"id":"w1","title":"Biology","color":"green","createdAt":"2026-12-01T00:00:00.000Z","focus":"ideas","quotesAsked":false,"type":"class"}],"pages":[{"id":"wp1","projectId":"w1","kind":"note","text":"Cells make ATP.","sourceTitle":"Notes"}],"lessons":[{"id":"wl1","projectId":"w1","title":"Cells","summary":"","kind":"theme","order":0,"level":2,"sessions":3}],"cards":[{"id":"wc1","lessonId":"wl1","projectId":"w1","pageId":"wp1","kind":"fact","statement":"Cells make ATP.","cloze":"ATP","srs":{"state":"review","ease":2.5,"interval":3,"due":"2026-12-06T00:00:00.000Z","reps":2,"lapses":0}}],"events":[]}"#
        let copy = try Library.decode(Data(json.utf8))
        var mine = Library()
        XCTAssertEqual(mine.bringIn(copy).line, "Brought in 1 page, 1 project, 1 lesson and 1 card.")
    }

    func testLines() {
        XCTAssertEqual(BroughtIn().line, "Nothing new in your account.")
        XCTAssertEqual(BroughtIn(pages: 12).line, "Brought in 12 pages.")
        XCTAssertEqual(BroughtIn(projects: 1, pages: 12, cards: 30).line, "Brought in 12 pages, 1 project and 30 cards.")
    }
}
