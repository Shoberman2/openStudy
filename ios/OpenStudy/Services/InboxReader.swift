import Foundation

/// Brings what the account's assistants saved to this iPhone: facts for Looked Up (specs 43, 51) and the
/// lessons, connections, looked-up items and answers of spec 54. Read right after signing in, when the app
/// opens or comes back, and every minute while it is open. Rows are applied and on disk before the cursor
/// moves, so nothing is skipped when the app stops in between, and applying one again changes nothing. A drill
/// keeps the questions it began with, so nothing comes in until it is over.
@MainActor
final class InboxReader {
    static let shared = InboxReader()
    weak var store: Store?
    private var running = false
    /// Asked for while a read was running: read once more after it.
    private var again = false

    static func factsKey(_ userId: String) -> String { "rememberInbox.\(userId)" }
    static func rowsKey(_ userId: String) -> String { "studyInbox.\(userId)" }

    func check() {
        guard !running else { again = true; return }
        running = true
        Task {
            await read()
            running = false
            if again { again = false; check() }
        }
    }

    private func read() async {
        guard let store, let userId = AccountController.shared.state.userId, AccountController.shared.state.signedIn, !AccountController.shared.offerPassword else { return }
        #if DEBUG
        guard store.persists || ProcessInfo.processInfo.environment["DEBUG_SIGN_IN_EMAIL"] != nil else { return }
        #endif
        let resets = store.resets
        func current() -> Bool { store.resets == resets && store.session == nil && AccountController.shared.isSignedIn(as: userId) && !store.holdsUnreadLibrary }
        guard current() else { return }
        await readFacts(store, userId, current)
        guard current() else { return }
        await readRows(store, userId, current)
    }

    private func readFacts(_ store: Store, _ userId: String, _ current: () -> Bool) async {
        let account = AccountController.shared, key = Self.factsKey(userId)
        let cursor = RememberInbox.parseCursor(UserDefaults.standard.data(forKey: key))
        var query = [URLQueryItem(name: "select", value: "id,question,answer,source,created_at"), URLQueryItem(name: "order", value: "created_at.asc"),
                     URLQueryItem(name: "limit", value: "\(RememberInbox.rowsRead)")]
        if let cursor { query.append(URLQueryItem(name: "created_at", value: "gte.\(cursor.at)")) }
        guard let facts = await account.ownRows([RememberInbox.Row].self, table: "remember_inbox", query: query, userId: userId) else { return }
        // The notes after the facts: a fact removed before the facts were read has its note by now. Without
        // them nothing is taken (one of the facts may be removed already).
        struct Gone: Decodable { var row_id: String }
        guard let gone = await account.ownRows([Gone].self, table: "remember_forgotten",
                                               query: [URLQueryItem(name: "select", value: "row_id"), URLQueryItem(name: "order", value: "forgotten_at.desc"),
                                                       URLQueryItem(name: "limit", value: "\(RememberInbox.forgottenRead)")], userId: userId), current() else { return }
        let fresh = RememberInbox.unread(facts, cursor: cursor)
        guard store.change({ RememberInbox.take(&$0, rows: fresh, forgotten: gone.map(\.row_id)) }) else { return }
        if !fresh.isEmpty, let next = RememberInbox.advance(fresh, cursor: cursor) { UserDefaults.standard.set(try? JSONEncoder().encode(next), forKey: key) }
        // A full page of rows: there may be more.
        if facts.count >= RememberInbox.rowsRead { again = true }
    }

    static let rowsRead = 100
    /// What the waiting rows were last looked for in: they are asked for again once that has changed.
    private var tried: Int?
    private static func holdings(_ lib: Library, _ userId: String) -> Int {
        var h = Hasher()
        h.combine(userId)
        for p in lib.projects { h.combine(p.id) }
        for l in lib.lessons { h.combine(l.id) }
        h.combine(lib.pages.count)
        h.combine(lib.cards.count)
        return h.finalize()
    }

    private func readRows(_ store: Store, _ userId: String, _ current: () -> Bool) async {
        let account = AccountController.shared, key = Self.rowsKey(userId)
        let cursor = UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(StudyCursor.self, from: $0) }
        let select = URLQueryItem(name: "select", value: "id,kind,body,created_at")
        var query = [select, URLQueryItem(name: "order", value: "created_at.asc"), URLQueryItem(name: "limit", value: "\(Self.rowsRead)")]
        if let cursor { query.append(URLQueryItem(name: "created_at", value: "gte.\(cursor.at)")) }
        guard var rows = await account.ownRows([StudyRow].self, table: "study_inbox", query: query, userId: userId) else { return }
        let more = rows.count >= Self.rowsRead
        // Rows whose set or theme was not on this iPhone yet are asked for again by id, once something came in here.
        let seen = Self.holdings(store.library, userId)
        if let cursor, tried != seen {
            for ids in cursor.batches {
                guard let late = await account.ownRows([StudyRow].self, table: "study_inbox", query: [select, URLQueryItem(name: "id", value: "in.(\(ids.joined(separator: ",")))")], userId: userId) else { return }
                rows += late.filter { r in !rows.contains { $0.id == r.id } }
            }
        }
        guard current() else { return }
        var next: StudyCursor?
        guard store.change({ lib in
            let taken = StudyEngine.take(rows, into: lib, cursor: cursor)
            lib = taken.lib
            next = taken.cursor
        }) else { return }
        if let next, next != cursor { UserDefaults.standard.set(try? JSONEncoder().encode(next), forKey: key) }
        tried = seen
        // More rows after a full page, unless this read only saw the ones it had.
        if more, next?.at != cursor?.at { again = true }
    }
}
