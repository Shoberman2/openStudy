import Foundation
import UIKit

/// Client for the web app's optional Claude routes (spec 3.4). Every failure returns nil/false so
/// callers fall back to the offline engine silently.
struct SmartOrganizeClient {
    let base: URL

    init?(base raw: String) {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return nil }
        if !s.lowercased().hasPrefix("http") { s = "https://" + s }
        while s.hasSuffix("/") { s.removeLast() }
        guard let u = URL(string: s) else { return nil }
        base = u
    }

    fileprivate func request(_ path: String, body: Encodable? = nil, timeout: TimeInterval) throws -> URLRequest {
        var r = URLRequest(url: base.appendingPathComponent(path))
        r.timeoutInterval = timeout
        if let body {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONEncoder().encode(AnyEncodable(body))
        }
        return r
    }

    /// This is the server that owns accounts (spec 30): its AI routes need the signed-in account.
    var isAccountServer: Bool { ServerConfig.base.map { AIRules.sameOrigin($0, base) } ?? false }

    /// One AI request (spec 30): with the account's token on the account server, not sent at all when it
    /// needs an account and none is signed in, or while the app waits after the server said no.
    fileprivate func send<T: Decodable>(_ r: URLRequest, as: T.Type) async -> T? {
        let gate = AIGate.shared
        guard !gate.quiet() else { return nil }
        let token = isAccountServer ? gate.usable(await AccountController.shared.accessToken()) : nil
        var r = r
        switch AIRules.send(accountServer: isAccountServer, local: AIRules.isLocal(base), serverNeedsAccount: gate.needsAccount(base), token: token) {
        case .skip: return nil
        case .withToken(let t): r.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization")
        case .withoutToken: break
        }
        // Another request may have hit a limit while this one waited for its token.
        guard !gate.quiet() else { return nil }
        guard let (data, resp) = try? await SameOriginRedirects.session.data(for: r), let http = resp as? HTTPURLResponse else { return nil }
        guard http.statusCode == 200 else {
            if let wait = AIRules.quietSeconds(status: http.statusCode, body: data) { gate.wait(wait) }
            // Turned down (signed out elsewhere): never sent again, and the account is checked again,
            // which signs this iPhone out when the server agrees.
            if http.statusCode == 401, let token {
                gate.reject(token)
                Task { await AccountController.shared.reload() }
            }
            return nil
        }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    enum Status: Equatable { case on, signIn, off }

    /// Whether AI works here now: off when the server has no model (or can't be reached), sign in when it
    /// needs an account and none is signed in. With it, whether the server needs an account (nil when it
    /// did not answer), which the caller records once it knows this is the newest check. A server older
    /// than accounts (no `account` field) needs none.
    func status() async -> (status: Status, needsAccount: Bool?) {
        struct H: Decodable { var ai: Bool; var account: Bool? }
        guard let r = try? request("api/health", timeout: 8),
              let (data, resp) = try? await SameOriginRedirects.session.data(for: r), (resp as? HTTPURLResponse)?.statusCode == 200,
              let h = try? JSONDecoder().decode(H.self, from: data) else { return (.off, nil) }
        let needs = h.account ?? false
        guard h.ai else { return (.off, needs) }
        let token = isAccountServer ? AIGate.shared.usable(await AccountController.shared.accessToken()) : nil
        switch AIRules.send(accountServer: isAccountServer, local: AIRules.isLocal(base), serverNeedsAccount: needs, token: token) {
        case .skip: return (isAccountServer ? .signIn : .off, needs)
        default: return (.on, needs)
        }
    }

    /// Claude vision read of an image (handwriting, diagrams). nil on any failure: callers fall back to Vision.
    func read(_ image: UIImage) async -> (text: String, heading: String?)? {
        struct Body: Encodable { var image: String; var mediaType: String }
        struct Resp: Decodable { var text: String; var heading: String? }
        guard let jpeg = image.scaledDown(maxSide: 1600).jpegData(compressionQuality: 0.8) else { return nil }
        guard let r = try? request("api/read", body: Body(image: jpeg.base64EncodedString(), mediaType: "image/jpeg"), timeout: 90),
              let resp = await send(r, as: Resp.self), TextKit.wordCount(resp.text) > 0 else { return nil }
        return (resp.text, resp.heading)
    }

    struct SortPage: Encodable { var id: String; var header: String?; var text: String }
    struct SortGroup: Decodable { var title: String; var author: String?; var pageIds: [String] }

    func sort(_ pages: [Page]) async -> [SuggestedGroup]? {
        struct Body: Encodable { var pages: [SortPage] }
        struct Resp: Decodable { var groups: [SortGroup] }
        let body = Body(pages: pages.map { SortPage(id: $0.id, header: $0.header ?? $0.suggestedTitle, text: String($0.text.prefix(700))) })
        guard let r = try? request("api/sort", body: body, timeout: 90), let resp = await send(r, as: Resp.self) else { return nil }
        let valid = Set(pages.map(\.id))
        var seen = Set<String>()
        var groups = resp.groups.compactMap { g -> SuggestedGroup? in
            let ids = g.pageIds.filter { valid.contains($0) && seen.insert($0).inserted }
            return ids.isEmpty ? nil : SuggestedGroup(title: g.title, author: g.author, pageIds: ids)
        }
        let missing = pages.map(\.id).filter { !seen.contains($0) }
        if !missing.isEmpty { groups.append(SuggestedGroup(title: Grouper.unsorted, pageIds: missing)) }
        return groups.isEmpty ? nil : groups
    }

    struct BuildCardDTO: Decodable { var pageId: String?; var statement: String; var cloze: String?; var question: String?; var answer: String?; var distractors: [String]?; var falseStatement: String?; var concept: String? }
    struct BuildLessonDTO: Decodable { var title: String; var summary: String?; var cards: [BuildCardDTO] }
    struct BuildQuoteDTO: Decodable { var pageId: String?; var text: String; var attribution: String? }

    /// Chunks large projects (about 60 pages per call) and merges lessons by title.
    func build(title: String, author: String?, type: String? = nil, pages: [Page], profile: Profile, wantQuotes: Bool) async -> BuildResult? {
        struct ProjectDTO: Encodable { var title: String; var author: String?; var type: String? }
        struct PageDTO: Encodable { var id: String; var text: String }
        struct ProfileDTO: Encodable { var goals: [String]; var practice: [String]; var dailyGoalXP: Int }
        struct Body: Encodable { var project: ProjectDTO; var pages: [PageDTO]; var profile: ProfileDTO; var wantQuotes: Bool }
        struct Resp: Decodable { var lessons: [BuildLessonDTO]; var quotes: [BuildQuoteDTO]? }

        var lessons: [BuiltLesson] = []
        var quotes: [BuiltQuote] = []
        let chunks = stride(from: 0, to: pages.count, by: 60).map { Array(pages[$0..<min(pages.count, $0 + 60)]) }
        for chunk in chunks {
            let body = Body(project: ProjectDTO(title: title, author: author, type: type), pages: chunk.map { PageDTO(id: $0.id, text: $0.text) },
                            profile: ProfileDTO(goals: profile.goals, practice: profile.practice, dailyGoalXP: profile.dailyGoalXP), wantQuotes: wantQuotes)
            guard let r = try? request("api/build", body: body, timeout: 180), let resp = await send(r, as: Resp.self) else { return nil }
            for l in resp.lessons {
                let cards = l.cards.compactMap { c -> BuiltCard? in
                    guard let cloze = c.cloze, !cloze.isEmpty else { return nil }
                    return BuiltCard(pageId: c.pageId, statement: c.statement, cloze: cloze,
                                     question: c.question ?? LessonBuilder.replaceFirst(in: c.statement, cloze, with: "____"),
                                     answer: c.answer ?? cloze, distractors: Array((c.distractors ?? []).prefix(3)),
                                     falseStatement: c.falseStatement ?? c.statement,
                                     concept: (c.concept ?? "").trimmingCharacters(in: .whitespaces).isEmpty ? nil : c.concept)
                }
                if let i = lessons.firstIndex(where: { $0.title.lowercased() == l.title.lowercased() }) {
                    lessons[i].cards += cards
                } else {
                    lessons.append(BuiltLesson(title: l.title, summary: l.summary ?? "", cards: cards))
                }
            }
            quotes += (resp.quotes ?? []).map { BuiltQuote(pageId: $0.pageId, text: $0.text, attribution: $0.attribution ?? author) }
        }
        lessons = lessons.filter { !$0.cards.isEmpty }
        return lessons.isEmpty ? nil : BuildResult(lessons: lessons, quotes: Array(quotes.prefix(20)))
    }
}

extension SmartOrganizeClient {
    /// Learner-friendly definitions for word-list terms (spec 10.2), 80 per call. Keys are lowercased terms.
    func define(_ words: [String]) async -> [String: String]? {
        struct Body: Encodable { var words: [String] }
        struct Def: Decodable { var term: String; var definition: String }
        struct Resp: Decodable { var definitions: [Def] }
        var out: [String: String] = [:]
        for start in stride(from: 0, to: words.count, by: 80) {
            let chunk = Array(words[start..<min(words.count, start + 80)])
            guard let r = try? request("api/define", body: Body(words: chunk), timeout: 90), let resp = await send(r, as: Resp.self) else {
                return out.isEmpty ? nil : out
            }
            for d in resp.definitions where !d.definition.trimmingCharacters(in: .whitespaces).isEmpty { out[d.term.lowercased()] = d.definition }
        }
        return out
    }

    struct AskResult { var answer: String; var grounded: Bool; var citations: [AskQuote] }

    /// Answer from the retrieved pages with verbatim citations (spec 10.7). nil on any failure.
    func ask(_ question: String, pages: [(page: Page, title: String)]) async -> AskResult? {
        struct PageDTO: Encodable { var id: String; var title: String; var text: String }
        struct Body: Encodable { var question: String; var pages: [PageDTO] }
        struct Cite: Decodable { var pageId: String; var quote: String }
        struct Resp: Decodable { var answer: String; var grounded: Bool; var citations: [Cite]? }
        let body = Body(question: question, pages: pages.map { PageDTO(id: $0.page.id, title: $0.title, text: String($0.page.text.prefix(3000))) })
        guard let r = try? request("api/ask", body: body, timeout: 90), let resp = await send(r, as: Resp.self) else { return nil }
        let texts = Dictionary(pages.map { ($0.page.id, $0.page.text) }, uniquingKeysWith: { a, _ in a })
        // The server checks citations; check again so nothing unquoted is shown as a quote.
        let cites = (resp.citations ?? []).compactMap { c -> AskQuote? in
            guard let t = texts[c.pageId], AskEngine.isVerbatim(c.quote, in: t) else { return nil }
            return AskQuote(text: c.quote, pageId: c.pageId)
        }
        return AskResult(answer: resp.answer, grounded: resp.grounded && !cites.isEmpty, citations: cites)
    }
}

extension SmartOrganizeClient {
    /// Concept questions for one lesson (spec 13.6). nil on any failure, including 503 when the server has no model.
    func questions(lessonTitle: String, projectTitle: String, projectType: String, cards: [WriterCard], pages: [WriterPage] = [], timeout: TimeInterval) async -> [WrittenConcept]? {
        struct LessonDTO: Encodable { var title: String }
        struct ProjectDTO: Encodable { var title: String; var type: String }
        struct Body: Encodable { var lesson: LessonDTO; var project: ProjectDTO; var cards: [WriterCard]; var pages: [WriterPage] }
        struct Resp: Decodable { var cards: [WrittenConcept] }
        let body = Body(lesson: LessonDTO(title: lessonTitle), project: ProjectDTO(title: projectTitle, type: projectType), cards: cards, pages: pages)
        guard let r = try? request("api/questions", body: body, timeout: timeout), let resp = await send(r, as: Resp.self) else { return nil }
        return resp.cards
    }
}

/// AI requests never follow a redirect to another address (spec 31): the notes, and the account's token,
/// go only to the server the settings name. A refused redirect comes back as its own answer, a failure.
final class SameOriginRedirects: NSObject, URLSessionTaskDelegate {
    static let session = URLSession(configuration: .default, delegate: SameOriginRedirects(), delegateQueue: nil)

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let from = task.originalRequest?.url, let to = request.url, AIRules.sameOrigin(from, to) else { return completionHandler(nil) }
        completionHandler(request)
    }
}

private struct AnyEncodable: Encodable {
    let value: Encodable
    init(_ v: Encodable) { value = v }
    func encode(to encoder: Encoder) throws { try value.encode(to: encoder) }
}
