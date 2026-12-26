import Foundation

// MARK: - Look It Up (spec 54.7)

// What Wikipedia, Open Library and Crossref answer for a few words, as items a theme can keep under More to
// Know. No key, no account and no page text: only the words looked up are sent. The same three sources and
// the same reading of their answers as the web's engine/look-up.

public enum LookUp {
    public enum Group: String, CaseIterable {
        case explained, books, research
        public var title: String { self == .explained ? "Explained" : self == .books ? "Books" : "Research" }
        public var source: String { self == .explained ? "Wikipedia" : self == .books ? "Open Library" : "Crossref" }
    }

    public struct Found: Identifiable, Equatable {
        public var group: Group
        public var title: String
        public var text: String
        public var url: String
        public var id: String { url }
        /// The item More to Know keeps: one address is one item, whoever added it.
        public var item: MoreItem { MoreItem(id: "lk-" + hash(url), title: title, text: text, url: url, source: group.source, at: ISO.now()) }
    }

    public static let perGroup = 4
    static let textMax = 420

    /// FNV-1a over the address's UTF-8, in base 36.
    static func hash(_ s: String) -> String {
        var h: UInt64 = 0xcbf2_9ce4_8422_2325
        for b in s.utf8 { h = (h ^ UInt64(b)) &* 0x100_0000_01b3 }
        return String(h, radix: 36)
    }

    static func url(_ base: String, _ query: [(String, String)]) -> URL {
        var c = URLComponents(string: base)!
        c.queryItems = query.map { URLQueryItem(name: $0.0, value: $0.1) }
        // A plus sign in the words looked up is a plus sign, not a space.
        let encoded = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        c.percentEncodedQuery = encoded
        return c.url!
    }

    /// The words to send: trimmed, single spaces, at most 120 characters.
    public static func clean(_ query: String) -> String { String(TextKit.collapseWhitespace(query).prefix(120)) }

    // MARK: What to look for

    /// The words the field starts with: what the theme's open question is about, with a book's author or a
    /// course's subject. Without them "Silencing" finds genes, and "Elasticity" finds springs.
    public static func words(for lesson: Lesson, in lib: Library) -> String {
        let set = lib.project(lesson.projectId)
        let open = lib.cards.filter { $0.lessonId == lesson.id && $0.isWritten && $0.form != "connect" && !$0.hasChoices }
        // A question without a concept of its own keeps its whole wording there, which is no search.
        let concept = open.first { !($0.concept ?? "").isEmpty && $0.concept != $0.question }?.concept ?? lesson.title
        // A set's category can also be the name of a folder of the learner's own: only a known subject goes in.
        let subject = Categories.names.first { $0 == set?.category }?.components(separatedBy: " & ").first
        let about = set?.kind == "book" ? set?.author?.trimmingCharacters(in: .whitespaces) : subject
        guard let about, !about.isEmpty, !concept.lowercased().contains(about.lowercased()) else { return concept }
        return "\(concept) \(about)"
    }

    /// The same words without the author they started with, or nil when the author is not in them. A well-known
    /// name finds more ("On Liberty" for Mill); a name the sources do not know finds pages about something else.
    public static func withoutAuthor(_ words: String, _ author: String?) -> String? {
        guard let author = author?.trimmingCharacters(in: .whitespaces), !author.isEmpty, let r = words.range(of: author, options: .caseInsensitive) else { return nil }
        let rest = TextKit.collapseWhitespace(words.replacingCharacters(in: r, with: " "))
        return rest.isEmpty ? nil : rest
    }

    // MARK: Wikipedia

    static let extracts: [(String, String)] = [("action", "query"), ("format", "json"), ("prop", "extracts|info"), ("exintro", "1"), ("explaintext", "1"),
                                               ("exsentences", "3"), ("exlimit", "max"), ("inprop", "url"), ("redirects", "1"), ("origin", "*")]
    /// Articles about the words, found by the full text search.
    public static func wikipediaSearch(_ q: String) -> URL {
        url("https://en.wikipedia.org/w/api.php", extracts + [("generator", "search"), ("gsrsearch", q), ("gsrlimit", "\(perGroup)"), ("gsrnamespace", "0")])
    }
    /// The title search: what answers while the full text search is too busy.
    public static func wikipediaTitles(_ q: String) -> URL {
        url("https://en.wikipedia.org/w/api.php", [("action", "opensearch"), ("format", "json"), ("limit", "\(perGroup)"), ("namespace", "0"), ("search", q), ("origin", "*")])
    }
    public static func wikipediaPages(_ titles: [String]) -> URL {
        url("https://en.wikipedia.org/w/api.php", extracts + [("titles", titles.joined(separator: "|"))])
    }

    static func object(_ data: Data) -> [String: Any]? { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] }

    /// Nil when Wikipedia answered with an error (it can say "too busy" with an ordinary 200).
    public static func wikipedia(_ data: Data) -> [Found]? {
        guard let o = object(data), o["error"] == nil else { return nil }
        guard let pages = (o["query"] as? [String: Any])?["pages"] as? [String: Any] else { return [] }
        let rows = pages.values.compactMap { $0 as? [String: Any] }.sorted { ($0["index"] as? Int ?? 0) < ($1["index"] as? Int ?? 0) }
        return rows.compactMap { p -> Found? in
            guard let title = p["title"] as? String, let link = (p["canonicalurl"] ?? p["fullurl"]) as? String, link.hasPrefix("https://") else { return nil }
            let text = tidy(p["extract"] as? String ?? "")
            // A page that only lists other pages explains nothing.
            guard text.count >= 40, text.range(of: #"\b(?:may|can) (?:also )?refer to\b"#, options: .regularExpression) == nil else { return nil }
            return Found(group: .explained, title: title, text: cut(text), url: link)
        }
    }

    public static func wikipediaTitleList(_ data: Data) -> [String] {
        guard let a = (try? JSONSerialization.jsonObject(with: data)) as? [Any], a.count > 1 else { return [] }
        return (a[1] as? [String] ?? []).prefix(perGroup).map { $0 }
    }

    // MARK: Open Library

    public static func openLibrary(_ q: String, limit: Int = perGroup) -> URL {
        url("https://openlibrary.org/search.json", [("q", q), ("limit", "\(limit)"), ("fields", "key,title,author_name,first_publish_year,subject")])
    }

    /// `asked`: Open Library also matches words deep inside a book, so a book counts only when its title and
    /// author hold a third of the search's own words. `own`: the set's title, since its book is already here.
    public static func books(_ data: Data, asked: String = "", own: String = "") -> [Found]? {
        guard let docs = object(data)?["docs"] as? [[String: Any]] else { return nil }
        let want = DeviceLessons.stems(asked)
        var seen = Set<String>()
        let found = docs.compactMap { d -> Found? in
            guard let key = d["key"] as? String, key.hasPrefix("/works/"), let title = d["title"] as? String, !title.isEmpty else { return nil }
            let has = DeviceLessons.stems(([title] + (d["author_name"] as? [String] ?? [])).joined(separator: " "))
            guard want.intersection(has).count * 3 >= want.count, own.isEmpty || Shown.normalizeAnswer(title) != Shown.normalizeAnswer(own) else { return nil }
            let authors = (d["author_name"] as? [String] ?? []).prefix(2).joined(separator: " and ")
            let year = (d["first_publish_year"] as? Int).map(String.init)
            var line = authors.isEmpty ? "A book" : "By \(authors)"
            if let year { line += ", \(year)" }
            line += "."
            // The subjects a library filed it under say what it is about; codes and lists of names do not.
            let about = (d["subject"] as? [String] ?? []).filter { $0.count <= 40 && !$0.contains(":") && !$0.contains("=") && !$0.contains("(") }.prefix(3)
            if !about.isEmpty { line += " About " + about.map { $0.prefix(1).lowercased() + $0.dropFirst() }.joined(separator: ", ") + "." }
            // The same book comes back as several records.
            guard seen.insert(Shown.normalizeAnswer(title + " " + authors)).inserted else { return nil }
            return Found(group: .books, title: tidy(title), text: line, url: "https://openlibrary.org" + key)
        }
        return Array(found.prefix(perGroup))
    }

    // MARK: Crossref

    public static func crossref(_ q: String) -> URL {
        url("https://api.crossref.org/works", [("query.bibliographic", q), ("rows", "8"), ("filter", "type:journal-article"), ("select", "DOI,title,author,issued,container-title,abstract")])
    }

    public static func research(_ data: Data) -> [Found]? {
        guard let items = (object(data)?["message"] as? [String: Any])?["items"] as? [[String: Any]] else { return nil }
        let found = items.compactMap { i -> Found? in
            guard let doi = i["DOI"] as? String, let raw = (i["title"] as? [String])?.first else { return nil }
            let title = tidy(TextKit.stripHTML(raw))
            guard !title.isEmpty else { return nil }
            let authors = (i["author"] as? [[String: Any]] ?? []).compactMap { $0["family"] as? String }
            let who = authors.isEmpty ? nil : authors.count > 2 ? "\(authors[0]) and others" : authors.joined(separator: " and ")
            let year = ((i["issued"] as? [String: Any])?["date-parts"] as? [[Any]])?.first?.first as? Int
            let journal = (i["container-title"] as? [String])?.first.map { tidy(TextKit.stripHTML($0)) }
            var line = [who, journal, year.map(String.init)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
            if !line.isEmpty { line += "." }
            if let a = i["abstract"] as? String {
                let text = tidy(TextKit.stripHTML(a)).replacingOccurrences(of: #"^(?:abstract|summary)[:.]?\s*"#, with: "", options: [.regularExpression, .caseInsensitive])
                if text.count >= 40 { line = cut(text) + (line.isEmpty ? "" : " " + line) }
            }
            guard !line.isEmpty, let path = doi.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return nil }
            return Found(group: .research, title: title, text: line, url: "https://doi.org/" + path)
        }
        return Array(found.prefix(perGroup))
    }

    /// What came back with a word of the search in it. A search fills its list with the next best thing, which is
    /// often about something else.
    public static func relevant(_ found: [Found], to words: String) -> [Found] {
        let asked = DeviceLessons.stems(words)
        return found.filter { f in
            let has = DeviceLessons.stems(f.title + " " + f.text)
            return asked.contains { a in has.contains(a) || (a.count >= 5 && has.contains { $0.hasPrefix(a) }) }
        }
    }

    // MARK: Text

    static func tidy(_ s: String) -> String { TextKit.collapseWhitespace(s) }

    /// Whole sentences up to the limit, or a cut at a word.
    static func cut(_ s: String) -> String {
        guard s.count > textMax else { return s }
        var out = ""
        for x in WebText.splitSentences(s) { if out.count + x.count + 1 > textMax { break }; out += (out.isEmpty ? "" : " ") + x }
        return out.count >= 80 ? out : TextKit.truncate(s, textMax)
    }
}
