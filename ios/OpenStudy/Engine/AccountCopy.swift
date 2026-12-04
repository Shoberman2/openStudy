import Foundation

/// What bringing in the account's library added (spec 29, spec 31 on the iPhone).
public struct BroughtIn: Equatable {
    public var projects = 0
    public var pages = 0
    public var lessons = 0
    public var cards = 0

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
}
