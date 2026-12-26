import Foundation

/// Asks the three sources of Look It Up (spec 54.7) at once. Only the words in the field are sent, with no
/// account, no key and no page text, and each source answers or fails on its own.
enum LookUpService {
    enum Answer: Equatable { case found([LookUp.Found]), unavailable }

    /// `author` and `title`: the set the words are looked up for.
    static func search(_ group: LookUp.Group, _ words: String, author: String? = nil, title: String = "") async -> Answer {
        let q = LookUp.clean(words)
        guard !q.isEmpty else { return .found([]) }
        switch group {
        case .explained: return await best(q, author, about: { $0 }, ask: wikipedia)
        case .books: return await books(q, author: author, own: title)
        // A paper has to be about the idea: the author's name alone finds the parts of the book itself.
        case .research: return await best(q, author, about: { LookUp.withoutAuthor($0, author) ?? $0 }) { await get(LookUp.crossref($0)).flatMap(LookUp.research) }
        }
    }

    /// Asks with the words as they stand, author included, then without the author when none of it fits. Only
    /// what shares a word with the search is shown, unless nothing does (a misspelled name).
    static func best(_ q: String, _ author: String?, about: (String) -> String, ask: (String) async -> [LookUp.Found]?) async -> Answer {
        let all = await ask(q)
        let fits = LookUp.relevant(all ?? [], to: about(q))
        if !fits.isEmpty { return .found(fits) }
        guard let alone = LookUp.withoutAuthor(q, author) else { return all.map(Answer.found) ?? .unavailable }
        guard let again = await ask(alone) else { return all == nil ? .unavailable : .found([]) }
        let found = LookUp.relevant(again, to: alone)
        return .found(found.isEmpty ? again : found)
    }

    private static func wikipedia(_ q: String) async -> [LookUp.Found]? {
        if let data = await get(LookUp.wikipediaSearch(q)), let found = LookUp.wikipedia(data) { return found }
        // The full search can be too busy: the title search still answers.
        guard let titles = await get(LookUp.wikipediaTitles(q)).map(LookUp.wikipediaTitleList) else { return nil }
        guard !titles.isEmpty else { return [] }
        return await get(LookUp.wikipediaPages(titles)).flatMap(LookUp.wikipedia)
    }

    /// When the words together name no book, the author's others stand in, asked for by the name in the field.
    private static func books(_ q: String, author: String?, own: String) async -> Answer {
        guard let found = await get(LookUp.openLibrary(q)).flatMap({ LookUp.books($0, asked: q, own: own) }) else { return .unavailable }
        guard found.isEmpty, let author, LookUp.withoutAuthor(q, author) != nil else { return .found(found) }
        return .found(await get(LookUp.openLibrary(author, limit: 6)).flatMap { LookUp.books($0, asked: author, own: own) } ?? [])
    }

    private static let session: URLSession = {
        // Nothing is kept about what was looked up: no cookies, no cache on disk.
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 12
        c.httpAdditionalHeaders = ["User-Agent": "OpenStudy iPhone app"]
        return URLSession(configuration: c)
    }()

    private static func get(_ url: URL) async -> Data? {
        guard let (data, resp) = try? await session.data(from: url), (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return data
    }
}
