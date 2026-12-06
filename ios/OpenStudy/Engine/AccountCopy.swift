import Foundation

/// What bringing in the account's library added (spec 29, spec 31 on the iPhone).
public struct BroughtIn: Equatable {
    public var projects = 0
    public var pages = 0
    public var lessons = 0
    public var cards = 0

    func eventProperties(kind: String) -> [String: JSONValue] {
        ["kind": .string(kind), "pages": .number(Double(pages)), "projects": .number(Double(projects)),
         "lessons": .number(Double(lessons)), "count": .number(Double(cards))]
    }

    /// What the iPhone says afterwards: "Brought in 12 pages, 1 project and 30 cards."
    public var line: String {
        func part(_ n: Int, _ one: String, _ many: String) -> String? { n > 0 ? "\(n) \(n == 1 ? one : many)" : nil }
        let parts = [part(pages, "page", "pages"), part(projects, "project", "projects"), part(lessons, "lesson", "lessons"), part(cards, "card", "cards")].compactMap { $0 }
        guard let last = parts.last else { return "Nothing new in your account." }
        return parts.count == 1 ? "Brought in \(last)." : "Brought in \(parts.dropLast().joined(separator: ", ")) and \(last)."
    }
}

extension Library {
    /// Adds what the account's copy has that this library doesn't (spec 29): projects, pages, lessons and
    /// cards with new ids. This library's own records are never replaced. XP and the days studied merge
    /// as an import does, and a brought-in card keeps its review schedule. The copy's usage history is
    /// never brought in, nor are picture cards: the copy has no pictures, so they could not be shown.
    public mutating func bringIn(_ other: Library) -> BroughtIn {
        let projectIds = Set(projects.map(\.id)), pageIds = Set(pages.map(\.id))
        let lessonIds = Set(lessons.map(\.id)), cardIds = Set(cards.map(\.id))
        var only = other
        only.projects = other.projects.filter { !projectIds.contains($0.id) }
        only.pages = other.pages.filter { !pageIds.contains($0.id) }.map { var p = $0; p.image = nil; return p }
        only.lessons = other.lessons.filter { !lessonIds.contains($0.id) }
        only.cards = other.cards.filter { !cardIds.contains($0.id) && !$0.isPicture }
        only.events = []
        merge(only)
        return BroughtIn(projects: only.projects.count, pages: only.pages.count, lessons: only.lessons.count, cards: only.cards.count)
    }

    /// Replaces the synced records and progress. Usage history and the pictures of surviving pages
    /// belong to this iPhone. Proof of recall and other device state live outside the library.
    mutating func takeAccountCopy(_ other: Library) {
        let images = Dictionary(pages.compactMap { page in page.image.map { (page.id, $0) } },
                                uniquingKeysWith: { first, _ in first })
        projects = other.projects
        pages = other.pages.map { page in
            var page = page
            page.image = images[page.id]
            return page
        }
        lessons = other.lessons
        // Picture cards only where this iPhone has the picture: its own, with progress made elsewhere.
        let pictured = Set(pages.filter { $0.image != nil }.map(\.id))
        cards = other.cards.filter { !$0.isPicture || ($0.pageId.map(pictured.contains) ?? false) }
        profile = other.profile
        stats = other.stats
    }

    /// When both devices edited the library, keep both sets of new records and the greater progress.
    @discardableResult
    mutating func mergeAccountCopy(_ other: Library) -> BroughtIn {
        let localProfile = profile
        let added = bringIn(other)
        profile = localProfile.onboarded ? localProfile : other.profile

        func reviews(_ card: Card) -> UInt {
            UInt(clamping: card.srs.reps) + UInt(clamping: card.srs.lapses)
        }
        // Every card this iPhone has, picture cards too, keeps the schedule with more reviews.
        let schedules = Dictionary(other.cards.map { ($0.id, $0) },
                                   uniquingKeysWith: { a, b in reviews(b) > reviews(a) ? b : a })
        for i in cards.indices {
            if let other = schedules[cards[i].id], reviews(other) > reviews(cards[i]) {
                cards[i].srs = other.srs
            }
        }

        let progress = Dictionary(other.lessons.map { ($0.id, (level: $0.level, sessions: $0.sessions)) },
                                  uniquingKeysWith: { (max($0.level, $1.level), max($0.sessions, $1.sessions)) })
        for i in lessons.indices {
            if let other = progress[lessons[i].id] {
                lessons[i].level = max(lessons[i].level, other.level)
                lessons[i].sessions = max(lessons[i].sessions, other.sessions)
            }
        }
        return added
    }
}
