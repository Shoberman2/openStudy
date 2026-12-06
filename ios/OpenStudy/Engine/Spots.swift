import Foundation

/// The three spots on Home (spec 50): books, classes and courses, and everything else (contacts, chat
/// history, other notes). A set's spot is its type, which Sort sets and the set's page can change.
/// Mirrors web/src/engine/spots.ts.
public enum Spots {
    public struct Spot: Equatable {
        public let type: String
        public let title: String
        public let empty: String
        /// "3 books", "1 class", "2 sets".
        public func count(_ n: Int) -> String {
            switch type {
            case "book": return n == 1 ? "1 book" : "\(n) books"
            case "class": return n == 1 ? "1 class" : "\(n) classes"
            default: return n == 1 ? "1 set" : "\(n) sets"
            }
        }
    }

    public static let all = [
        Spot(type: "book", title: "Books", empty: "Books you add are kept here."),
        Spot(type: "class", title: "Classes and courses", empty: "Class notes, slides and course material are kept here."),
        Spot(type: "other", title: "Other", empty: "Contacts, chat history and other notes are kept here."),
    ]

    /// Every spot, in order, with its sets in library order. Empty spots are kept: each has its place.
    public static func group(_ projects: [Project]) -> [(spot: Spot, projects: [Project])] {
        all.map { s in (s, projects.filter { spot(of: $0) == s.type }) }
    }

    /// A set without a type is a book; an unknown type counts as other.
    public static func spot(of p: Project) -> String { ["book", "class"].contains(p.kind) ? p.kind : "other" }
}
