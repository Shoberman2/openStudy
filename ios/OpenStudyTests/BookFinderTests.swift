import XCTest

/// "Find books in Photos" (spec 48): only pages of books are kept.
final class BookFinderTests: XCTestCase {
    static let prose = """
    Small habits do not seem to matter much on any given day, yet the choices we repeat every morning slowly \
    decide who we become over the years. A reader who finishes ten pages before breakfast barely notices the \
    progress in a week, but by the end of the year the shelf holds a dozen finished books and a head full of \
    ideas that connect to one another. The trick is to make the next step so easy that skipping it feels \
    stranger than doing it, and to notice the quiet signals that tell you the system is working long before \
    the results arrive. Patience is not waiting; it is the steady practice of showing up when nothing seems \
    to change, trusting that the work compounds underneath the surface until it finally becomes visible.
    """

    /// The prose as lines of about `perLine` words, stacked from `top` with the given line height and gap.
    func lines(_ text: String = prose, perLine: Int = 8, top: Double, height: Double = 0.022, gap: Double = 0.012,
               left: Double = 0.07, right: Double = 0.93) -> [OCRLine] {
        let words = text.split(separator: " ").map(String.init)
        var out: [OCRLine] = []
        var y = top
        for start in stride(from: 0, to: words.count, by: perLine) {
            let chunk = words[start..<min(start + perLine, words.count)].joined(separator: " ")
            // The last line of a paragraph is short; the others fill the width.
            let r = start + perLine >= words.count ? left + (right - left) * 0.4 : right
            out.append(OCRLine(text: chunk, top: y, bottom: y + height, left: left, right: r))
            y += height + gap
        }
        return out
    }

    let statusBar = [OCRLine(text: "9:41", top: 0.015, bottom: 0.03, left: 0.06, right: 0.15), OCRLine(text: "100%", top: 0.015, bottom: 0.03, left: 0.83, right: 0.93)]

    func testAReadingAppPageIsKeptByItsPageNumberOrProgress() {
        let page = statusBar + [OCRLine(text: "Atomic Habits", top: 0.065, bottom: 0.08, left: 0.4, right: 0.6)] + lines(top: 0.13)
        let foot = { (t: String) in OCRLine(text: t, top: 0.935, bottom: 0.95, left: 0.4, right: 0.6) }
        XCTAssertTrue(BookFinder.isBookPage(page + [foot("Page 12 of 280")], phoneShaped: true, screenshot: true), "Apple Books")
        XCTAssertTrue(BookFinder.isBookPage(page + [foot("5 pages left in chapter")], phoneShaped: true, screenshot: true), "Apple Books, progress")
        XCTAssertTrue(BookFinder.isBookPage(page + [foot("Location 1234 of 5678 · 22%")], phoneShaped: true, screenshot: true), "Kindle")
        XCTAssertTrue(BookFinder.isBookPage(page + [foot("4 mins left in chapter")], phoneShaped: true, screenshot: true), "Kindle, time left")
        XCTAssertTrue(BookFinder.isBookPage(page + [foot("47")], phoneShaped: true, screenshot: true), "a bare page number")
        XCTAssertTrue(BookFinder.isBookPage(page + [foot("22%")], phoneShaped: true, screenshot: true), "Kindle, percentage only")
    }

    func testAScreenshotOfOtherTextIsForgotten() {
        let article = statusBar + [OCRLine(text: "news.example.com", top: 0.065, bottom: 0.08, left: 0.3, right: 0.7)] + lines(top: 0.13)
        XCTAssertFalse(BookFinder.isBookPage(article, phoneShaped: true, screenshot: true), "an article: no page number or reading progress")
        let foot = { (t: String) in OCRLine(text: t, top: 0.935, bottom: 0.95, left: 0.3, right: 0.7) }
        XCTAssertFalse(BookFinder.isBookPage(article + [foot("Subscribe today and save 20%")], phoneShaped: true, screenshot: true), "an offer's percentage")
        XCTAssertFalse(BookFinder.isBookPage(article + [foot("Save 20%")], phoneShaped: true, screenshot: true), "an offer's percentage on its own line")
        XCTAssertFalse(BookFinder.isBookPage(article + [foot("Page 3 of 12")], phoneShaped: true, screenshot: true), "a short PDF's page count")
        XCTAssertFalse(BookFinder.isBookPage(article + [foot("Page 3 of 12.")], phoneShaped: true, screenshot: true), "with a full stop")
        XCTAssertTrue(BookFinder.isBookPage(article + [foot("Page 3 of 212")], phoneShaped: true, screenshot: true), "a long one's is a book's")
        // A chat with the keyboard up: its "123" key sits where a page number would.
        let keyboard = [("q w e r t y u i o p", 0.74), ("a s d f g h j k l", 0.8), ("z x c v b n m", 0.86)].map { OCRLine(text: $0.0, top: $0.1, bottom: $0.1 + 0.03, left: 0.03, right: 0.97) }
        let chat = statusBar + lines(top: 0.12, height: 0.018, gap: 0.008) + keyboard + [OCRLine(text: "123", top: 0.93, bottom: 0.955, left: 0.03, right: 0.12)]
        XCTAssertFalse(BookFinder.isBookPage(chat, phoneShaped: true, screenshot: true), "a chat with the keyboard")
        // Too little text for a page.
        XCTAssertFalse(BookFinder.isBookPage(statusBar + lines("Meet at noon by the library steps and bring the notes.", top: 0.4) + [OCRLine(text: "12", top: 0.935, bottom: 0.95, left: 0.45, right: 0.55)], phoneShaped: true, screenshot: true))
    }

    func testAPhotoOfAPrintedPageNeedsItsPageNumberSetApart() {
        let text = lines(top: 0.12, height: 0.03, gap: 0.015, left: 0.12, right: 0.88)
        let last = text.last!.bottom
        XCTAssertTrue(BookFinder.isBookPage(text + [OCRLine(text: "47", top: last + 0.05, bottom: last + 0.075, left: 0.47, right: 0.53)], phoneShaped: false), "number below")
        XCTAssertTrue(BookFinder.isBookPage([OCRLine(text: "48 ATOMIC HABITS", top: 0.06, bottom: 0.08, left: 0.12, right: 0.5)] + text, phoneShaped: false), "running head above")
        XCTAssertFalse(BookFinder.isBookPage(text, phoneShaped: false), "no page number: a letter or a handout")
        XCTAssertFalse(BookFinder.isBookPage(text + [OCRLine(text: "Page 3 of 12", top: last + 0.05, bottom: last + 0.075, left: 0.4, right: 0.6)], phoneShaped: false), "a short report's page")
        // A camera photo cropped tall is still judged as a printed page; a screenshot never is.
        let head = OCRLine(text: "48 ATOMIC HABITS", top: 0.06, bottom: 0.08, left: 0.12, right: 0.5)
        XCTAssertTrue(BookFinder.isBookPage([head] + text, phoneShaped: true), "a tall photo of a printed page")
        XCTAssertFalse(BookFinder.isBookPage([head] + text, phoneShaped: true, screenshot: true), "a screenshot needs the reading app's footer")
        // A short report: its year is not a page number, and its page count says it is no book.
        let report = OCRLine(text: "Quarterly Report 2026", top: 0.04, bottom: 0.07, left: 0.12, right: 0.6)
        let count = OCRLine(text: "Page 3 of 12", top: last + 0.05, bottom: last + 0.075, left: 0.4, right: 0.6)
        XCTAssertFalse(BookFinder.isBookPage([report] + text + [count], phoneShaped: true), "a tall photo of a short report")
        XCTAssertFalse(BookFinder.isBookPage([report] + text, phoneShaped: false), "a year in a heading")
        // A sentence with "3 of 12" in it is still book text.
        let sentence = OCRLine(text: "In 3 of 12", top: 0.5, bottom: 0.52, left: 0.12, right: 0.3)
        XCTAssertTrue(BookFinder.isBookPage([head] + text + [sentence], phoneShaped: false), "a sentence, not a page count")
        // A line ending in a number right after the text is not a page number.
        XCTAssertFalse(BookFinder.isBookPage(text + [OCRLine(text: "the war ended in 1945", top: last + 0.015, bottom: last + 0.045, left: 0.12, right: 0.45)], phoneShaped: false))
    }

    func testNotesAndListsAreNotBookPages() {
        let notes = ["Photosynthesis", "- light reactions happen in the thylakoid membranes", "- the Calvin cycle fixes carbon dioxide into sugar",
                     "- chlorophyll absorbs red and blue light", "- oxygen is released as a by-product of splitting water"]
            .enumerated().map { OCRLine(text: $0.element, top: 0.1 + Double($0.offset) * 0.14, bottom: 0.14 + Double($0.offset) * 0.14, left: 0.06, right: 0.3 + Double($0.element.count) * 0.01) }
        XCTAssertFalse(BookFinder.isBookPage(notes + [OCRLine(text: "3", top: 0.92, bottom: 0.95, left: 0.48, right: 0.52)], phoneShaped: false))
        XCTAssertFalse(BookFinder.isBookPage(notes, phoneShaped: true))
    }

    func testPageMarks() {
        for t in ["47", "Page 47", "47 of 300", "48 ATOMIC HABITS", "The Power of Habit 211"] { XCTAssertTrue(BookFinder.isPageMark(t), t) }
        for t in ["Habits are the compound interest of self-improvement and they matter 12", "Chapter", "1,240", "Annual Report 2026", "2026"] { XCTAssertFalse(BookFinder.isPageMark(t), t) }
        for t in ["Page 3 of 12", "3 of 12", "Quarterly Report · Page 3 of 12", "Page 3 of 12.", "(3 of 12)"] { XCTAssertTrue(BookFinder.isShortDocument(t), t) }
        for t in ["Page 12 of 280", "Location 1234 of 5678", "we saw it in 3 of 12 of the cases we studied"] { XCTAssertFalse(BookFinder.isShortDocument(t), t) }
    }
}
