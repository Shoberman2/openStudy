import Foundation

/// "Find books in Photos" (spec 48): which photos are pages of a book. Only these are kept; every other
/// photo is looked at on this iPhone and forgotten.
public enum BookFinder {
    /// Words a photo needs in the quick first look before it is read in full (a book page has at least 40).
    public static let quickWords = 35

    /// A book page: a reading app's screenshot (book text, with the app's page number or reading progress at
    /// the bottom of the screen), or a photo of a printed page (full lines of book text, with a page number
    /// set apart above or below them). A screenshot is judged as a reading app's page; a camera photo as a
    /// printed page or, when it is phone-shaped (cropped tall), as either.
    public static func isBookPage(_ lines: [OCRLine], phoneShaped: Bool, screenshot: Bool = false) -> Bool {
        // A page count under 40 anywhere ("Page 3 of 12") is a short document, whatever else the page shows.
        guard !lines.contains(where: { isShortDocument($0.text) }) else { return false }
        if screenshot { return isReadingAppPage(lines) }
        return (phoneShaped && isReadingAppPage(lines)) || isPrintedPage(lines)
    }

    /// Lines at the bottom of a screenshot: where Apple Books, Kindle and other reading apps show the page.
    static let bottom = 0.9
    /// Reading progress: "5 pages left in chapter", "Location 1234", or a line that is only "22%" (never a
    /// percentage inside other words, such as an offer's "Save 20%").
    static let progress = try! NSRegularExpression(
        pattern: "\\bleft in (chapter|book)\\b|\\b(location|loc)\\.?\\s+\\d+|^\\d{1,3}\\s?%$",
        options: [.caseInsensitive])

    /// Apple Books ("Page 12 of 280", "5 pages left in chapter") and Kindle ("Location 1234", "22%",
    /// "4 mins left in chapter"). The status bar's time and battery are at the top and never count. A short
    /// document's page count ("Page 3 of 12") is not a book.
    public static func isReadingAppPage(_ lines: [OCRLine]) -> Bool {
        let page = ScreenshotCleaner.clean(lines)
        guard page.isBookPage, isProse(page.body) else { return false }
        let foot = lines.filter { $0.bottom > bottom }.map { $0.text.trimmingCharacters(in: .whitespaces) }
        guard !foot.contains(where: isShortDocument) else { return false }
        return PageNumbers.fromLines(footer: foot, header: []) != nil || foot.contains { matches(progress, $0) }
    }

    /// Fewer pages than any book has.
    static let minBookPages = 40
    /// A page count ending a short line: "3 of 12", "Page 3 of 12", "Quarterly Report · Page 3 of 12".
    static let ofTotal = try! NSRegularExpression(pattern: "(?:^[(\\[]?|\\bpage\\s+)\\d{1,4}\\s+of\\s+(\\d{1,5})[.)\\]]?$", options: [.caseInsensitive])

    /// "Page 3 of 12": the page count of a document too short to be a book. Words in a sentence ("in 3 of
    /// 12 cases") are not a page count.
    static func isShortDocument(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: .whitespaces)
        guard TextKit.wordCount(t) <= 8, let m = ofTotal.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)),
              let r = Range(m.range(at: 1), in: t), let total = Int(t[r]) else { return false }
        return total < minBookPages
    }

    /// A photo of a printed page: at least 8 lines and 80 words of book text, most lines the full width of
    /// the text (notes and lists are ragged), and a page number set apart from the text.
    public static func isPrintedPage(_ lines: [OCRLine]) -> Bool {
        let all = lines.filter { !$0.text.trimmingCharacters(in: .whitespaces).isEmpty }.sorted { $0.top < $1.top }
        let body = all.filter { TextKit.wordCount($0.text) >= 4 && !isPageMark($0.text) }
        guard body.count >= 8, let first = body.first, let last = body.last else { return false }
        let text = body.map(\.text).joined(separator: " ")
        guard TextKit.wordCount(text) >= 80, isProse(text) else { return false }
        let widths: [Double] = body.map { $0.right - $0.left }.sorted()
        let median = widths[widths.count / 2]
        let full = widths.filter { $0 >= 0.75 * median }.count
        guard median > 0, Double(full) >= 0.7 * Double(body.count) else { return false }
        // Set apart: further from the text than its lines are from each other.
        let heights: [Double] = body.map { $0.bottom - $0.top }.sorted()
        let lineHeight = heights[heights.count / 2]
        var gaps: [Double] = []
        for i in 1..<body.count { gaps.append(body[i].top - body[i - 1].bottom) }
        gaps.sort()
        let apart = max(gaps[gaps.count / 2] * 1.5, lineHeight * 0.5)
        for l in all where isPageMark(l.text) && !isShortDocument(l.text) {
            let above = first.top - l.bottom
            let below = l.top - last.bottom
            if above >= apart || below >= apart { return true }
        }
        return false
    }

    static let pageOnly = try! NSRegularExpression(pattern: "^(page\\s+\\d{1,4}|\\d{1,3})(\\s+of\\s+\\d{1,5})?$", options: [.caseInsensitive])
    static let runningHead = try! NSRegularExpression(pattern: "^\\d{1,3}\\s+\\D.*$|^.*\\D\\s+\\d{1,3}$")

    /// A page number line: "47", "Page 47", "47 of 300", or a running head with its number ("47 Atomic Habits").
    /// Without the word "page" a number has at most 3 digits, so a year ("Annual Report 2026") is never one.
    public static func isPageMark(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: .whitespaces)
        if matches(pageOnly, t) { return true }
        return TextKit.wordCount(t) <= 6 && matches(runningHead, t)
    }

    /// Book text (spec 10: >= 40 words, mostly words), and not a keyboard or a grid of letters.
    static func isProse(_ text: String) -> Bool {
        guard ScreenshotCleaner.isBookText(text) else { return false }
        let ws = TextKit.words(text)
        let single = ws.filter { $0.trimmingCharacters(in: .punctuationCharacters).count == 1 }.count
        return Double(single) < 0.15 * Double(ws.count)
    }

    static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }
}
