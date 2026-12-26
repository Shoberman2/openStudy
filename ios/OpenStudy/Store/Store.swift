import Foundation
import SwiftUI
import UIKit
import UserNotifications

enum Route: Hashable {
    case project(String)
    case sort
    case settings
    case plan
    case profile
}

struct SessionLaunch: Identifiable {
    let id = IDGen.make()
    var lessonId: String?          // nil = Practice (review) or a practice test
    var projectId: String?
    var exercises: [Exercise]
    var title: String
    var isTest = false
    /// Records proof of recall (spec 36): lessons, Practice and connections. A Practice Test and its review
    /// of misses record none.
    var recordsProof = true

    static let missesTitle = "Review your misses"
    /// The end screen's title, as on the web (spec 17.2, 42): "<topic> done" after a lesson, "Misses reviewed"
    /// after the review of a practice test's misses, "Review done" after Practice or "Practice both".
    var doneTitle: String { lessonId != nil ? "\(title) done" : title == Self.missesTitle ? "Misses reviewed" : "Review done" }
}

/// A paywall to show, and what the user was trying to do (spec 11.5 `paywall_view {from}`).
struct PaywallRequest: Identifiable, Equatable {
    let id = IDGen.make()
    var from: String
    /// The action that was stopped, run again once nothing is locked (spec 24: Plus went off sale).
    var then: (() -> Void)? = nil
    static func == (a: PaywallRequest, b: PaywallRequest) -> Bool { a.id == b.id && a.from == b.from }
}

struct SessionSummary: Equatable {
    /// XP from memory earned in this drill (spec 27).
    var xp: Int
    var accuracy: Double
    var seconds: Int
    /// The streak with this drill counted.
    var streak: StreakInfo
    /// The lesson's level after it (lessons only).
    var level: Int?
    /// The one moment this drill reached (spec 28).
    var celebration: Celebration?
    var isPractice: Bool
    var test: TestResult?
    var projectId: String?
    /// Questions asked without choices, and those answered from memory (spec 54); 0 when none was asked.
    var asked = 0
    var fromMemory = 0
    /// The set whose exam date the end screen asks for (spec 17.2, 42): set after the first drill of a class
    /// or "other" set that has no exam date yet.
    var askExamFor: String? = nil
}

@MainActor
final class Store: ObservableObject {
    static let pendingExamKey = "pendingExamDate"
    @Published var library: Library {
        didSet {
            if !applyingAccountSync {
                scheduleSave()
                accountSaver.libraryChanged()
            }
        }
    }
    private var applyingAccountSync = false
    /// Syncs the library with the signed-in account (spec 52).
    let accountSaver = AccountSaver()
    @Published var path: [Route] = []
    /// Back from a lesson, the lessons coming up change: write them ahead (spec 13.6).
    @Published var session: SessionLaunch? { didSet { if session == nil && oldValue != nil { writeAhead(); catchUp() } } }
    @Published var showImport = false
    @Published var toast: String?
    @Published var paywall: PaywallRequest?
    @AppStorage("smartServer") var smartServer: String = ""
    @Published var smartOn = false
    /// The server's AI needs an account and none is signed in (spec 30).
    @Published var smartSignIn = false
    private var smartChecks = 0

    let fileURL: URL
    let imagesURL: URL
    /// The last library this build read whole (spec 50): what an update that cannot read `library.json` starts from.
    var previousURL: URL { fileURL.deletingLastPathComponent().appendingPathComponent("library-previous.json") }
    /// Libraries an update could not read, kept for a build that can (spec 50).
    var unreadableURLs: [URL] {
        let dir = fileURL.deletingLastPathComponent()
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.filter { $0.hasPrefix("library-unreadable-") && $0.hasSuffix(".json") }.sorted().map { dir.appendingPathComponent($0) }
    }
    /// Kept while this iPhone runs on an older copy of its library (spec 50): that copy and when it was read,
    /// until the first save to the account settles which records are newer.
    var fallbackURL: URL { fileURL.deletingLastPathComponent().appendingPathComponent("library-fallback.json") }
    struct Fallback: Codable {
        var base: Library
        var readAt: Date?
    }
    var fallback: Fallback? { (try? Data(contentsOf: fallbackURL)).flatMap { try? JSONDecoder().decode(Fallback.self, from: $0) } }
    private var saveTask: Task<Void, Never>?
    /// This iPhone's proof of recall (spec 36): kept on this iPhone only, never exported or saved to the account.
    @Published private(set) var proofLog = ProofLog()
    let proofsURL: URL
    private var proofSaveTask: Task<Void, Never>?
    private lazy var proofWriter = LibraryWriter(url: proofsURL)
    /// The drill now open: its proof session, the Reset count it began under, its cards and those already
    /// Remembered when it began.
    private var drill: (session: ProofSession, resets: Int, cardIds: Set<String>, rememberedBefore: Set<String>)?
    /// Off for a session that could not open the library file it found (spec 50): nothing is written over it.
    private var persist: Bool
    /// The library is kept on disk (a demo library in a debug build is kept only in memory).
    var persists: Bool { persist }

    lazy var sample: Library = {
        guard let url = Bundle.main.url(forResource: "sample-library", withExtension: "json"),
              let data = try? Data(contentsOf: url), let lib = try? Library.decode(data) else { return Library() }
        return lib
    }()

    /// `directory`: where the library lives (tests use a folder of their own); Application Support by default.
    init(persist: Bool = true, directory: URL? = nil) {
        self.persist = persist
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        let dir = directory ?? base.appendingPathComponent("OpenStudy", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir.appendingPathComponent("images"), withIntermediateDirectories: true)
        fileURL = dir.appendingPathComponent("library.json")
        imagesURL = dir.appendingPathComponent("images", isDirectory: true)
        proofsURL = dir.appendingPathComponent("proofs.json")
        // Nothing is ever written over a library this launch could not read (spec 50).
        let previous = dir.appendingPathComponent("library-previous.json")
        let lastRead = { (try? Data(contentsOf: previous)).flatMap { try? Library.decode($0) } }
        // Started from the last copy: noted with that copy and when it was read, once, for the account (spec 50).
        let fallbackFile = dir.appendingPathComponent("library-fallback.json")
        let noteFallback = { (lib: Library) in
            guard !FileManager.default.fileExists(atPath: fallbackFile.path) else { return }
            let readAt = (try? FileManager.default.attributesOfItem(atPath: previous.path))?[.modificationDate] as? Date
            if let data = try? JSONEncoder().encode(Fallback(base: lib, readAt: readAt)) { try? data.write(to: fallbackFile, options: .atomic) }
        }
        if persist, let data = try? Data(contentsOf: fileURL) {
            if let lib = try? Library.decode(data) {
                library = lib
                try? data.write(to: previous, options: .atomic)
            } else {
                // An update that cannot read the library: the file is kept aside for a build that can, and
                // the last library this iPhone read is used meanwhile. Not kept aside: nothing is written.
                let aside = dir.appendingPathComponent("library-unreadable-\(Int(Date().timeIntervalSince1970 * 1000)).json")
                if (try? FileManager.default.moveItem(at: fileURL, to: aside)) != nil {
                    let last = lastRead()
                    library = last ?? Library()
                    if let last { noteFallback(last) }
                } else {
                    self.persist = false
                    library = Library()
                }
            }
        } else if persist, FileManager.default.fileExists(atPath: fileURL.path) {
            // There, but it cannot be opened now (say, a launch after a restart while the iPhone is still
            // locked): this session writes nothing, so the file is read as usual next time.
            self.persist = false
            library = Library()
        } else if persist, let lib = lastRead() {
            // No library file but a last copy: the app stopped after keeping a file aside and before its
            // first save. It starts from that copy, written back at once.
            library = lib
            noteFallback(lib)
            if (try? lib.encoded().write(to: fileURL, options: .atomic)) == nil { self.persist = false }
        } else {
            library = Library()
        }
        // `self.persist`: off when this launch found a library it could not read or keep aside.
        if self.persist, let data = try? Data(contentsOf: proofsURL), let log = try? JSONDecoder().decode(ProofLog.self, from: data) {
            proofLog = log.checked()
        }
        restoreUnreadable()
    }

    /// Libraries an earlier build could not read come back once this build can read them all: merged by id
    /// into one library, oldest first (their records and profile win, being newer than the copy used
    /// meanwhile), written through the one writer, and only then published and their files removed. While
    /// one that a later build might read (valid JSON) is still unreadable, none comes back, so an older
    /// kept file never lands over a newer one. A file that is not JSON at all cannot come back and waits for nothing.
    private func restoreUnreadable() {
        guard persist else { return }
        var lib = library
        var merged: [URL] = []
        for url in unreadableURLs {
            // A kept file that cannot be opened now may be the newest: nothing comes back until it can.
            guard let data = try? Data(contentsOf: url) else { return }
            guard let kept = try? Library.decode(data) else {
                if (try? JSONSerialization.jsonObject(with: data)) != nil { return }
                continue
            }
            let onboarded = lib.profile.onboarded || kept.profile.onboarded
            lib.merge(kept)
            lib.profile = kept.profile
            lib.profile.onboarded = onboarded
            merged.append(url)
        }
        guard !merged.isEmpty, let out = try? lib.encoded(), writer.write(out, gen: writer.next()) else { return }
        try? out.write(to: previousURL, options: .atomic)
        library = lib
        for url in merged { try? FileManager.default.removeItem(at: url) }
    }

    /// A library kept aside that a later build may still read (a JSON file this build does not understand):
    /// while there is one, this iPhone's library may be older than the account's copy, so nothing is saved
    /// to the account (spec 50). A file that is not JSON at all cannot come back and does not hold saving.
    var holdsUnreadLibrary: Bool {
        unreadableURLs.contains { url in
            // One that cannot be opened now holds too: it may be the newest.
            guard let data = try? Data(contentsOf: url) else { return true }
            return (try? JSONSerialization.jsonObject(with: data)) != nil
        }
    }

    /// The first save to the account after this iPhone started from an older copy (spec 50). When the
    /// account holds this iPhone's own save made after that copy was read (`newer`), it has the edits the
    /// unreadable file held: each record not changed here since takes the account's version back (a page
    /// keeps its picture, which stays on this iPhone). Then the note goes and saving goes on as usual.
    /// False when the library could not be written, so nothing is sent.
    func settleFallback(with account: Library?, newer: Bool) -> Bool {
        guard persist, let fallback else { return true }
        if newer, let account {
            func takeBack<T: Identifiable & Equatable>(_ mine: [T], _ base: [T], _ theirs: [T], keep: (T, T) -> T = { $1 }) -> [T] where T.ID == String {
                let before = Dictionary(base.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                let now = Dictionary(theirs.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                return mine.map { r in
                    guard let b = before[r.id], b == r, let t = now[r.id] else { return r }
                    return keep(r, t)
                }
            }
            var lib = library
            lib.projects = takeBack(lib.projects, fallback.base.projects, account.projects)
            lib.pages = takeBack(lib.pages, fallback.base.pages, account.pages) { mine, theirs in
                var p = theirs
                p.image = mine.image
                return p
            }
            lib.lessons = takeBack(lib.lessons, fallback.base.lessons, account.lessons)
            lib.cards = takeBack(lib.cards, fallback.base.cards, account.cards)
            // The profile too, when it was not changed here since.
            if lib.profile == fallback.base.profile {
                let onboarded = lib.profile.onboarded || account.profile.onboarded
                lib.profile = account.profile
                lib.profile.onboarded = onboarded
            }
            // Records made after that copy was read come back as a bring-in does (no picture files); one in
            // the copy and gone here was deleted here, and stays deleted.
            var made = account
            made.projects = account.projects.filter { p in !fallback.base.projects.contains { $0.id == p.id } }
            made.pages = account.pages.filter { p in !fallback.base.pages.contains { $0.id == p.id } }
            made.lessons = account.lessons.filter { l in !fallback.base.lessons.contains { $0.id == l.id } }
            made.cards = account.cards.filter { c in !fallback.base.cards.contains { $0.id == c.id } }
            // Only for sets still here: nothing comes back into a set deleted on the iPhone since.
            let sets = Set(lib.projects.map(\.id) + made.projects.map(\.id))
            made.pages = made.pages.filter { $0.projectId.map(sets.contains) ?? true }
            made.lessons = made.lessons.filter { sets.contains($0.projectId) }
            made.cards = made.cards.filter { sets.contains($0.projectId) }
            made.events = []
            _ = lib.bringIn(made)
            // Written before it is shown and before the note goes: a write the disk refuses changes nothing.
            if lib != library {
                guard let data = try? lib.encoded(), writer.write(data, gen: writer.next()) else { return false }
                library = lib
            }
        }
        try? FileManager.default.removeItem(at: fallbackURL)
        return true
    }

    // MARK: Persistence (debounced atomic writes)

    private func scheduleSave() {
        guard persist else { return }
        saveTask?.cancel()
        let lib = library
        let writer = self.writer
        let gen = writer.next()
        saveTask = Task.detached(priority: .utility) {
            try? await Task.sleep(nanoseconds: 600_000_000)
            guard !Task.isCancelled, let data = try? lib.encoded() else { return }
            writer.write(data, gen: gen)
        }
    }

    /// Writes the library now. False when it was not written: a demo library kept in memory, or the disk
    /// refused it.
    @discardableResult
    func saveNow() -> Bool {
        saveProofsNow()
        guard persist, let data = try? library.encoded() else { return false }
        return writer.write(data, gen: writer.next())
    }

    // MARK: Proof of recall (spec 36)

    private func updateProofs(_ change: (inout ProofLog) -> Void) {
        var log = proofLog
        change(&log)
        guard log != proofLog else { return }
        proofLog = log
        guard persist else { return }
        proofSaveTask?.cancel()
        let writer = proofWriter, gen = writer.next()
        proofSaveTask = Task.detached(priority: .utility) {
            try? await Task.sleep(nanoseconds: 600_000_000)
            guard !Task.isCancelled, let data = try? JSONEncoder().encode(log) else { return }
            writer.write(data, gen: gen)
        }
    }

    #if DEBUG
    /// Screenshots of proof of recall (spec 36): a seeded log.
    func debugSetProofs(_ log: ProofLog) { updateProofs { $0 = log } }
    #endif

    private func saveProofsNow() {
        guard persist, let data = try? JSONEncoder().encode(proofLog) else { return }
        proofWriter.write(data, gen: proofWriter.next())
    }

    /// A drill opened: its proof session is read now, before any answer moves a card's schedule, and every
    /// card of your own material that can earn proof gets its first exposure, even if the drill is left.
    func beginDrill(_ launch: SessionLaunch, now: Date = Date()) {
        guard !launch.isTest, launch.recordsProof else { drill = nil; return }
        let samples = Set(library.projects.filter { $0.sample == true }.map(\.id))
        let session = ProofSession(exercises: launch.exercises, cards: library.cards, sampleProjects: samples, now: now)
        let ids = Set(launch.exercises.flatMap(\.cardIds))
        drill = (session, resets, ids, Mastery.rememberedCards(library.cards, log: proofLog, ids: ids, now: now))
        updateProofs { Mastery.markExposed(Array(session.proofCards), in: &$0, now: now) }
    }

    /// A first answer, recorded before its grade moves the card's schedule. `seenBefore`: the drill's cards
    /// answered, or whose source page was opened, before this one.
    func recordAnswer(_ ex: Exercise, result: CheckResult, seenBefore: Set<String>, now: Date = Date()) {
        guard let d = drill, d.resets == resets else { return }
        let assisted = ex.cardIds.contains(where: seenBefore.contains) || Shown.answerShown(ex)
        let attempts = d.session.attempts(for: ex, result: result, assisted: assisted, cards: library.cards, now: now)
        guard !attempts.isEmpty else { return }
        let fresh = attempts.filter { proofLog.proofs[Mastery.key($0)] == nil }
        updateProofs { log in for a in fresh { Mastery.record(a, in: &log, now: now) } }
        for a in fresh where a.chosen != true {
            var props: [String: JSONValue] = ["mode": .string(ex.kind.rawValue), "due": .string(d.session.eligible[a.card] ?? "early"),
                                              "assisted": .bool(a.assisted), "verdict": .string(a.verdict)]
            if let e = proofLog.exposures[a.card] { props["exposed_days"] = .number(Double(Mastery.daysBetween(e.day, a.day))) }
            library.log("proof_attempted", props, now: now)
        }
    }

    /// The drill's cards its own answers made Remembered, not already Remembered when it began. Ends the drill.
    private func endDrill(now: Date) -> Int {
        defer { drill = nil }
        guard let d = drill, d.resets == resets else { return 0 }
        return Mastery.earnedBy(session: d.session.id, cards: library.cards, log: proofLog, ids: d.cardIds, now: now).subtracting(d.rememberedBefore).count
    }

    private lazy var writer = LibraryWriter(url: fileURL)

    // MARK: Images

    func saveImage(_ image: UIImage, id: String) -> String? {
        let scaled = image.scaledDown(maxSide: 900)
        guard let data = scaled.jpegData(compressionQuality: 0.72) else { return nil }
        let name = id + ".jpg"
        do { try data.write(to: imagesURL.appendingPathComponent(name), options: .atomic); return name } catch { return nil }
    }

    func image(for page: Page) -> UIImage? {
        guard let name = page.image else { return nil }
        return UIImage(contentsOfFile: imagesURL.appendingPathComponent(name).path)
    }

    // MARK: Photos sweep memory (device only, never exported; spec 9.1)

    var scannedURL: URL { fileURL.deletingLastPathComponent().appendingPathComponent("scanned-assets.json") }

    func loadScannedAssetIds() -> Set<String> {
        guard persist, let data = try? Data(contentsOf: scannedURL), let ids = try? JSONDecoder().decode([String].self, from: data) else { return [] }
        return Set(ids)
    }

    func saveScannedAssetIds(_ ids: Set<String>) {
        guard persist, let data = try? JSONEncoder().encode(ids.sorted()) else { return }
        try? data.write(to: scannedURL, options: .atomic)
    }

    /// Photos "Find books in Photos" has looked at (spec 48): their ids only, on this iPhone, never exported,
    /// in a folder kept out of the iPhone's backups.
    var deviceOnlyURL: URL { fileURL.deletingLastPathComponent().appendingPathComponent("device-only", isDirectory: true) }
    var checkedBooksURL: URL { deviceOnlyURL.appendingPathComponent("checked-books.json") }

    func loadCheckedBookIds() -> Set<String> {
        guard persist, let data = try? Data(contentsOf: checkedBooksURL), let ids = try? JSONDecoder().decode([String].self, from: data) else { return [] }
        return Set(ids)
    }

    /// False when not written: in memory only, or the folder could not be kept out of backups first.
    @discardableResult
    func saveCheckedBookIds(_ ids: Set<String>) -> Bool {
        guard persist, let data = try? JSONEncoder().encode(ids.sorted()) else { return false }
        var dir = deviceOnlyURL
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        guard (try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)) != nil,
              (try? dir.setResourceValues(values)) != nil else { return false }
        return (try? data.write(to: checkedBooksURL, options: .atomic)) != nil
    }

    // MARK: Derived

    var now: Date { Date() }
    /// The kind streak as of now (spec 27).
    func streak(now: Date = Date()) -> StreakInfo { StreakEngine.of(library, now: now) }
    var dueCount: Int { library.dueCount() }
    var inboxCount: Int { library.inbox.count }
    var knownAssetIds: Set<String> { Set(library.pages.compactMap(\.assetId)) }

    func project(_ id: String?) -> Project? { id.flatMap { library.project($0) } }

    // MARK: Onboarding

    func finishOnboarding(_ profile: Profile) {
        var p = profile
        p.onboarded = true
        library.profile = p
        library.log("onboarding_done", ["goal": .number(Double(p.dailyGoalXP)), "practice": .string(p.practice.joined(separator: ","))])
    }

    func addSample() {
        library.addSample(sample)
    }

    // MARK: Import

    /// Adds imported pages, dropping duplicates of library pages or of each other (spec 10.3). Returns how many were added.
    @discardableResult
    func addPages(_ pages: [Page], kind: String, skipped: Int) -> Int {
        guard !pages.isEmpty || skipped > 0 else { return 0 }
        var index = DuplicateIndex(library.pages)
        let r = index.filter(pages)
        library.pages.append(contentsOf: r.kept)
        library.log("import", ["kind": .string(kind), "count": .number(Double(r.kept.count)), "skipped": .number(Double(skipped)), "duplicates": .number(Double(r.duplicates))])
        return r.kept.count
    }

    func discardPages(_ ids: [String]) {
        for p in library.pages where ids.contains(p.id) {
            if let img = p.image { try? FileManager.default.removeItem(at: imagesURL.appendingPathComponent(img)) }
        }
        library.deletePages(ids)
    }

    @discardableResult
    func createProject(title: String, author: String?, pageIds: [String], build: BuildResult, focus: String, quotes: [BuiltQuote]?, asked: Bool, type: String = "book", category: String? = nil) -> Project {
        var goal: String?
        if type == "class", !library.projects.contains(where: { $0.isClass && $0.sample != true }),
           let pending = UserDefaults.standard.string(forKey: Self.pendingExamKey) {
            goal = pending
            UserDefaults.standard.removeObject(forKey: Self.pendingExamKey)
        }
        let p = library.createProject(title: title, author: author, pageIds: pageIds, build: build, focus: focus, quotes: quotes, type: type, goalDate: goal, category: category)
        library.log("project_created", ["type": .string(type), "category": .string(p.category ?? category ?? "General"),
                                        "pages": .number(Double(pageIds.count)), "lessons": .number(Double(library.lessons(of: p.id).count))])
        if asked { library.log("quotes_answer", ["yes": .bool(!(quotes ?? []).isEmpty)]) }
        return p
    }

    /// Adds pages to an existing project and builds lessons for the new material.
    func addPages(_ pageIds: [String], toProject projectId: String) {
        guard let project = library.project(projectId) else { return }
        let ids = Set(pageIds)
        library.cards.removeAll { c in c.pageId.map(ids.contains) ?? false }
        library.movePages(pageIds, to: projectId)
        let pages = library.pages.filter { pageIds.contains($0.id) }
        let built = LessonFactory.build(pages: pages, title: project.title, author: project.author, type: project.kind)
        let hasQuotes = library.lessons(of: projectId).contains { $0.isQuotes }
        library.addLessons(to: project, build: built, quotes: hasQuotes ? built.quotes : nil)
        if hasQuotes { for q in built.quotes { library.addQuote(q, to: project) } }
    }

    /// Lessons for a group: smart build when available, else offline.
    func buildLessons(title: String, author: String?, type: String, pageIds: [String]) async -> BuildResult {
        let ids = Set(pageIds)
        await defineWordsSmart(pageIds: ids)
        let pages = library.pages.filter { ids.contains($0.id) }
        // Word lists always build offline (definition cards); smart build is for the rest (spec 10.2).
        let wordPages = pages.filter { !($0.words ?? []).isEmpty }
        let other = pages.filter { ($0.words ?? []).isEmpty }
        if !other.isEmpty, let client = smartClient, smartOn,
           let r = await client.build(title: title, author: author, type: type, pages: other, profile: library.profile, wantQuotes: true) {
            let smart = PictureCards.attach(r, pages: PageNumbers.ordered(other))
            return BuildResult(lessons: WordList.lessons(PageNumbers.ordered(wordPages)) + smart.lessons, quotes: smart.quotes)
        }
        return await Task.detached { LessonFactory.build(pages: pages, title: title, author: author, type: type) }.value
    }

    /// Smart organize fills in word-list definitions before a build (spec 10.2). Offline: nothing happens.
    func defineWordsSmart(pageIds: Set<String>) async {
        guard smartOn, let client = smartClient else { return }
        var seen = Set<String>()
        let missing = library.pages.filter { pageIds.contains($0.id) }.flatMap { $0.words ?? [] }
            .filter { ($0.definition ?? "").isEmpty && seen.insert($0.term.lowercased()).inserted }.map(\.term)
        guard !missing.isEmpty, let defs = await client.define(missing) else { return }
        let n = library.applyDefinitions(defs, pageIds: pageIds)
        if n > 0 { library.log("word_defined", ["source": "smart", "count": .number(Double(n))]) }
    }

    /// "Words to define" on the project screen.
    func defineWord(pageId: String, term: String, definition: String) {
        guard !definition.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        library.defineWord(pageId: pageId, term: term, definition: definition)
        library.log("word_defined", ["source": "user"])
    }

    /// The project a Sort group should extend: same book by 10.4 (title match, authors that agree). `named`: a
    /// folder or album named the group (spec 47), so only a project of exactly that name takes it.
    func matchingProject(title: String, author: String?, named: Bool = false) -> Project? {
        let t = title.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, t != Grouper.unsorted else { return nil }
        let sets = library.pageSets
        if named { return sets.first { Folders.nameKey($0.title) == Folders.nameKey(t) } }
        return sets.first { $0.title.lowercased() == t.lowercased() }
            ?? sets.first { Identity.sameWork(title: $0.title, author: $0.author, title: t, author: author) }
    }

    /// A Sort group named by a folder or album (spec 47).
    func isNamedGroup(_ pageIds: [String]) -> Bool {
        let ids = Set(pageIds)
        return library.pages.contains { ids.contains($0.id) && $0.setFrom != nil }
    }

    static let looseNotes = "Loose notes"

    /// Groups "Create all" builds: not Unsorted, not Loose notes (those stay on Sort for you to decide).
    static func bulkGroups(_ groups: [SuggestedGroup]) -> [SuggestedGroup] {
        groups.filter { $0.title != Grouper.unsorted && $0.title != looseNotes && !$0.title.trimmingCharacters(in: .whitespaces).isEmpty }
    }

    /// A set from a suggested group, with nothing asked first (spec 54.6): its lessons, and a Quotes lesson when a
    /// book has three or more lines that read like quotes. This iPhone's model then writes from the pages.
    @discardableResult
    func createSet(from g: SuggestedGroup, pageIds: [String]? = nil) async -> Project {
        let title = g.title.trimmingCharacters(in: .whitespaces), ids = pageIds ?? g.pageIds
        let built = await buildLessons(title: title, author: g.author, type: g.type, pageIds: ids)
        let quotes = g.type == "book" && built.quotes.count >= 3 ? built.quotes : nil
        let p = createProject(title: title, author: g.author, pageIds: ids, build: built, focus: quotes == nil ? "ideas" : "ideas+quotes",
                              quotes: quotes, asked: false, type: g.type, category: g.category)
        PageWriter.shared.write(p.id)
        return p
    }

    /// Pages just imported whose set is certain go straight into it (spec 54.8): a folder, an album or an excerpt
    /// names it, a set of that name is here already, or it is a book whose reading app wrote its name on two pages
    /// or more. The rest wait on Sort. The sets that got pages, most pages first.
    func fileBooks(_ added: [String]) async -> [(id: String, pages: Int)] {
        // Without Plus, Sort explains what it takes, as before.
        guard !plusNeeded() else { return [] }
        let new = Set(added)
        var filed: [String: Int] = [:]
        // A page whose header or title is the name of a set here.
        var into: [String: [String]] = [:]
        for p in library.inbox where new.contains(p.id) && (p.words ?? []).isEmpty {
            guard let name = p.suggestedTitle ?? p.header, let set = matchingProject(title: name, author: p.suggestedAuthor, named: p.setFrom != nil), set.sample != true else { continue }
            into[set.id, default: []].append(p.id)
        }
        for (id, pages) in into {
            addPages(pages, toProject: id)
            PageWriter.shared.write(id)
            filed[id, default: 0] += pages.count
        }
        let rest = library.inbox.filter { new.contains($0.id) && ($0.words ?? []).isEmpty }
        for g in Self.bulkGroups(Grouper.group(rest)) {
            let pages = rest.filter { g.pageIds.contains($0.id) }
            let named = pages.contains { $0.suggestedTitle != nil }
            let key = Grouper.titleKey(g.title)
            let headed = g.type == "book" && pages.filter { Grouper.titleKey($0.header ?? "") == key }.count >= 2
            guard named || headed else { continue }
            let set: String
            if let match = matchingProject(title: g.title, author: g.author, named: isNamedGroup(g.pageIds)), match.sample != true {
                addPages(g.pageIds, toProject: match.id)
                PageWriter.shared.write(match.id)
                set = match.id
            } else { set = await createSet(from: g).id }
            filed[set, default: 0] += pages.count
        }
        return filed.sorted { ($0.value, $1.key) > ($1.value, $0.key) }.map { (id: $0.key, pages: $0.value) }
    }

    /// "Create all" on Sort (spec 9.6): every group but Unsorted and Loose notes, one at a time, no per-project questions.
    /// Books with >= 3 quote candidates get a Quotes lesson. A title that matches a project extends it.
    func organizeAll(_ groups: [SuggestedGroup], progress: (Int, String) -> Void) async {
        let todo = Self.bulkGroups(groups)
        var created = 0
        var pages = 0
        var categories = Set<String>()
        for (i, g) in todo.enumerated() {
            let title = g.title.trimmingCharacters(in: .whitespaces)
            progress(i + 1, title)
            let ids = g.pageIds.filter { id in library.pages.contains { $0.id == id && $0.projectId == nil } }
            guard !ids.isEmpty else { continue }
            pages += ids.count
            if let match = matchingProject(title: title, author: g.author, named: isNamedGroup(g.pageIds)) {
                addPages(ids, toProject: match.id)
                if let c = match.category { categories.insert(c) }
                continue
            }
            let p = await createSet(from: g, pageIds: ids)
            if let c = p.category { categories.insert(c) }
            created += 1
        }
        library.log("organize_all", ["projects": .number(Double(created)), "pages": .number(Double(pages)),
                                     "categories": .number(Double(categories.count)), "smart": .bool(smartOn)])
    }

    /// Edits after creation are logged: they tell us whether automatic organizing was right (spec 9.6).
    func renameProject(_ id: String, to title: String) {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, let i = library.projects.firstIndex(where: { $0.id == id }), library.projects[i].title != t else { return }
        library.projects[i].title = t
        library.log("project_renamed", ["projectId": .string(id)])
    }

    /// Choose a focus (spec 13.5). An empty list means everything.
    func setFocus(_ projectId: String, lessonIds: [String]) {
        library.setFocus(projectId: projectId, lessonIds: lessonIds)
    }

    func setCategory(_ id: String, to category: String) {
        let c = category.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !c.isEmpty, let i = library.projects.firstIndex(where: { $0.id == id }), library.projects[i].category != c else { return }
        library.projects[i].category = c
        library.log("category_changed", ["category": .string(c)])
    }

    /// Category names on the shelf, then the built-in ones, for suggestions.
    var categorySuggestions: [String] {
        var seen = Set<String>()
        return (library.projects.compactMap(\.category).sorted() + Categories.names).filter { seen.insert($0.lowercased()).inserted }
    }

    func markQuote(_ text: String, page: Page) {
        guard let pid = page.projectId, let project = library.project(pid) else { return }
        library.addQuote(BuiltQuote(pageId: page.id, text: text, attribution: project.author), to: project)
        toast = "Added to Quotes"
    }

    func movePage(_ id: String, to projectId: String?) { library.movePages([id], to: projectId) }

    // MARK: OpenStudy Plus (spec 11.5)

    /// True when the action may go ahead. Otherwise shows the paywall and returns false. Sample
    /// projects, Looked Up, importing and sorting stay free.
    func plusAllowed(sample: Bool = false, from: String, then: (() -> Void)? = nil) -> Bool {
        if sample || !plusNeeded() { return true }
        paywall = PaywallRequest(from: from, then: then)
        return false
    }

    /// Whether studying your own sets needs Plus now (the account's answer; replaced in tests).
    var plusNeeded: () -> Bool = { AccountController.shared.state.needsPlus }
    private func isFree(_ projectId: String?) -> Bool { projectId.flatMap { library.project($0) }.map(Billing.freeToStudy) ?? false }
    private var hasOwnProjects: Bool { library.projects.contains { !Billing.freeToStudy($0) } }

    // MARK: Sessions

    func start(lesson: Lesson) {
        guard plusAllowed(sample: isFree(lesson.projectId), from: "lesson", then: { [weak self] in self?.start(lesson: lesson) }) else { return }
        begin(lesson)
        // The lesson never waits for a writer: one writes its questions in the background, for next time (spec 13.6).
        if WrittenConcepts.needsWrittenConcepts(library, lessonId: lesson.id) { queueWrites([lesson.id], opened: true) }
    }

    // MARK: Written questions, in the background (spec 13.6)

    /// Lessons waiting for a writer, and the one it is writing now. One lesson is written at a time. `opened`: the
    /// lesson was opened, so it is marked whatever happens; written ahead, it is marked only when a writer answers.
    private var writeQueue: [(id: String, opened: Bool)] = []
    private var writingNow: String?
    private var writingOpened = false
    private var writingResets = 0
    /// Lessons tried ahead without an answer since the app started: not tried ahead again until it starts again.
    private var triedAhead: Set<String> = []

    /// Right after a drill: what came for the account while it was on, which waited for it to be over (spec 54.4).
    private func catchUp() {
        Task {
            await accountSaver.requestSync(poll: true).value
            InboxReader.shared.check()
        }
    }

    /// Writes ahead the lessons coming up (Continue, then the plan), when a writer is on.
    func writeAhead(now: Date = Date()) {
        guard QuestionWriter.available(server: smartOn ? smartClient : nil) else { return }
        queueWrites(WrittenConcepts.aheadLessons(library, now: now, skip: triedAhead))
    }

    private func queueWrites(_ ids: [String], opened: Bool = false) {
        for id in ids {
            // The job being written belongs to this library only if no Reset came since it began.
            if id == writingNow && writingResets == resets { writingOpened = writingOpened || opened }
            else if let i = writeQueue.firstIndex(where: { $0.id == id }) { writeQueue[i].opened = writeQueue[i].opened || opened }
            else if opened || !triedAhead.contains(id) { writeQueue.append((id: id, opened: opened)) }
        }
        guard writingNow == nil, !writeQueue.isEmpty else { return }
        Task { await drainWrites() }
    }

    private func drainWrites() async {
        guard writingNow == nil else { return }
        while !writeQueue.isEmpty {
            let job = writeQueue.removeFirst()
            let id = job.id
            let server = smartOn ? smartClient : nil
            // Ahead of time, only when a writer can run now (signed out meanwhile, nothing is tried).
            guard job.opened || QuestionWriter.available(server: server) else { continue }
            guard WrittenConcepts.needsWrittenConcepts(library, lessonId: id), let lesson = library.lessons.first(where: { $0.id == id }) else { continue }
            writingNow = id
            writingOpened = job.opened
            let before = resets
            writingResets = before
            let project = library.project(lesson.projectId)
            let input = QuestionWriter.Input(lessonTitle: lesson.title, projectTitle: project?.title ?? "", projectType: project?.kind ?? "book",
                                             cards: WrittenConcepts.writerInput(library, lessonId: id),
                                             pages: WrittenConcepts.writerPages(library, lessonId: id))
            let result = await QuestionWriter.write(input, server: server)
            // Read after the wait: the lesson may have been opened meanwhile.
            let opened = writingOpened
            writingNow = nil
            writingOpened = false
            // Nothing after a Reset: the library it was written for is gone.
            guard resets == before else { continue }
            // Written ahead, no answer leaves the lesson as it was; it is marked when it is opened.
            if !opened && result.source == "none" { triedAhead.insert(id); continue }
            // The library can change while the writer works: only if the lesson still needs it, and only to cards that
            // still say what was sent.
            guard WrittenConcepts.needsWrittenConcepts(library, lessonId: id) else { continue }
            let kept = WrittenConcepts.stillCurrent(library, lessonId: id, sent: input.cards, written: result.cards)
            library = WrittenConcepts.applyWrittenConcepts(library, lessonId: id, written: kept, source: result.source)
        }
    }

    private func begin(_ lesson: Lesson) {
        var rng = SystemRandomNumberGenerator()
        // Class and "other" sets follow the drill rules (spec 38); a mostly-definition lesson plays like a class.
        let drill = SessionBuilder.usesDrillRules(library.project(lesson.projectId))
        let ex = SessionBuilder.build(lesson: lesson, cards: library.cards(of: lesson.id), projectCards: library.cards(ofProject: lesson.projectId), profile: library.profile, drill: drill, rng: &rng)
        guard !ex.isEmpty else { toast = "This lesson has no cards yet"; return }
        library.log("session_start", ["lessonKind": .string(lesson.kind), "level": .number(Double(lesson.level)), "projectId": .string(lesson.projectId),
                                      "concepts": .number(Double(SessionBuilder.conceptCount(ex, cards: library.cards(of: lesson.id))))])
        session = SessionLaunch(lessonId: lesson.id, projectId: lesson.projectId, exercises: ex, title: lesson.title)
    }

    func startPractice() -> Bool {
        // Without Plus, the cards due in the free sets are reviewed; with none due, the paywall (spec 49).
        let freeOnly = hasOwnProjects && plusNeeded()
        let pool = freeOnly ? library.cards.filter { isFree($0.projectId) } : library.cards
        var rng = SystemRandomNumberGenerator()
        // Cards studied since proof of recall began are asked from memory (spec 36).
        let ex = SessionBuilder.practice(cards: pool, profile: library.profile, recall: Set(proofLog.exposures.keys),
                                         drillProjects: SessionBuilder.drillProjects(library.projects), rng: &rng)
        if ex.isEmpty, freeOnly {
            _ = plusAllowed(from: "practice", then: { [weak self] in _ = self?.startPractice() })
            return true
        }
        guard !ex.isEmpty else { return false }
        library.log("session_start", ["lessonKind": .string("review"), "level": .number(0), "concepts": .number(Double(SessionBuilder.conceptCount(ex, cards: library.cards)))])
        session = SessionLaunch(lessonId: nil, projectId: nil, exercises: ex, title: "Practice")
        return true
    }

    /// "Practice both" on a connection (spec 10.8).
    func startConnection(_ c: Connection) {
        guard c.lessons.count == 2 else { return }
        guard plusAllowed(sample: c.projects.allSatisfy { isFree($0) }, from: "connection", then: { [weak self] in self?.startConnection(c) }) else { return }
        var rng = SystemRandomNumberGenerator()
        // Without Plus, the other questions' options come from the free sets too (spec 49).
        let pool = hasOwnProjects && plusNeeded() ? library.cards.filter { isFree($0.projectId) } : library.cards
        let ex = SessionBuilder.connection(library.cards(of: c.lessons[0]), library.cards(of: c.lessons[1]), pool: pool, profile: library.profile,
                                           drillProjects: SessionBuilder.drillProjects(library.projects), rng: &rng)
        guard !ex.isEmpty else { return }
        library.log("connection_practice", [:])
        let names = c.projects.compactMap { library.project($0)?.title }
        session = SessionLaunch(lessonId: nil, projectId: nil, exercises: ex, title: names.joined(separator: " + "))
    }

    /// One written question on its own: a connection's (spec 54.6).
    func startQuestion(_ card: Card, title: String) {
        guard plusAllowed(sample: isFree(card.projectId), from: "connection", then: { [weak self] in self?.startQuestion(card, title: title) }) else { return }
        var rng = SystemRandomNumberGenerator()
        guard let ex = SessionBuilder.written(card, step: .recall(cardId: card.id), rng: &rng) else { return }
        open([ex], kind: "connection", title: title)
    }

    /// "Bring back the rest" after a blank page: the open question of each theme that did not come back.
    func startOpenQuestions(_ lessonIds: [String], projectId: String) {
        guard plusAllowed(sample: isFree(projectId), from: "lesson", then: { [weak self] in self?.startOpenQuestions(lessonIds, projectId: projectId) }) else { return }
        var rng = SystemRandomNumberGenerator()
        open(SessionBuilder.openQuestions(lessonIds, cards: library.cards, rng: &rng), kind: "blank", title: library.project(projectId)?.title ?? "Practice")
    }

    /// Looked Up's own quiz: what is due first (spec 54.8). Free, as saving to it is.
    func startFacts() { open(SessionBuilder.facts(library.cards), kind: "review", title: "Looked Up") }

    private func open(_ ex: [Exercise], kind: String, title: String) {
        guard !ex.isEmpty else { return }
        library.log("session_start", ["lessonKind": .string(kind), "level": .number(0), "concepts": .number(Double(ex.count))])
        session = SessionLaunch(lessonId: nil, projectId: nil, exercises: ex, title: title)
    }

    // MARK: Looked up (specs 19, 54.7, 54.8)

    /// Keeps something looked up in a theme's More to Know.
    func addLookedUp(_ item: MoreItem, to lessonId: String) {
        guard let i = library.lessons.firstIndex(where: { $0.id == lessonId }) else { return }
        var lib = library
        lib.lessons[i].more = StudyEngine.addMore(lib.lessons[i].more, [item])
        lib.log("more_added", ["source": "user", "count": .number(1)])
        library = lib
    }

    /// Saves one fact by hand: quizzed from tomorrow.
    func remember(question: String, answer: String) {
        var lib = library
        RememberInbox.remember(&lib, question: question, answer: answer, source: nil, id: IDGen.make(), now: Date())
        guard lib != library else { return }
        lib.log("fact_remembered", ["source": .bool(false), "quantity": .bool(false)])
        library = lib
    }

    /// Deletes one fact. One an assistant saved leaves the account first: deleted only here, the next read of
    /// the account would bring it back.
    func forget(factId: String) async {
        if let row = RememberInbox.rowId(ofCard: factId), await !AccountController.shared.forgetFact(rowId: row) {
            toast = "Could not delete it. Check your connection."
            return
        }
        guard let card = library.cards.first(where: { $0.id == factId && RememberInbox.isFact($0) }) else { return }
        var lib = library
        lib.cards.removeAll { $0.id == factId }
        var props: [String: JSONValue] = ["reps": .number(Double(card.srs.reps))]
        if RememberInbox.rowId(ofCard: factId) != nil { props["from"] = "assistant" }
        lib.log("fact_deleted", props)
        library = lib
    }

    // MARK: Ask your notes (spec 10.7)

    struct AskOutcome: Equatable {
        enum Kind: Equatable { case answer, local, fallback, nothing }
        var kind: Kind
        var answer: String = ""
        var quotes: [AskQuote] = []
    }

    /// Pages a question searches: one project, or every project (sample projects only when they are all there is).
    func askPages(projectId: String?) -> [Page] {
        if let projectId { return library.pages(of: projectId) }
        let ids = Library.scopeProjects(library.projects)
        return library.pages.filter { $0.projectId.map(ids.contains) ?? false }
    }

    /// "Atomic Habits, p. 12" or "Atomic Habits, Week 3 notes".
    func sourceLabel(_ pageId: String) -> String {
        guard let p = library.pages.first(where: { $0.id == pageId }) else { return "" }
        let project = p.projectId.flatMap { library.project($0)?.title } ?? "Your notes"
        if let n = p.pageNumber { return "\(project), p. \(n)" }
        if let s = p.sourceName ?? p.heading, !s.isEmpty, s.lowercased() != project.lowercased() { return "\(project), \(s)" }
        return project
    }

    func ask(_ question: String, projectId: String?) async -> AskOutcome {
        let q = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return AskOutcome(kind: .nothing) }
        let pages = askPages(projectId: projectId)
        let local = AskEngine.localAnswer(q, pages: pages)
        var outcome = AskOutcome(kind: local.isEmpty ? .nothing : .local, quotes: local)
        var grounded = false
        if smartOn, let client = smartClient {
            let top = AskEngine.retrieve(q, pages: pages).map { (page: $0.page, title: sourceLabel($0.page.id)) }
            if !top.isEmpty {
                if let r = await client.ask(q, pages: top), r.grounded {
                    outcome = AskOutcome(kind: .answer, answer: r.answer, quotes: r.citations)
                    grounded = true
                } else if !local.isEmpty { outcome.kind = .fallback }
            }
        }
        library.log("ask", ["scope": .string(projectId == nil ? "all" : "project"), "smart": .bool(smartOn), "grounded": .bool(grounded)])
        return outcome
    }

    // MARK: Practice tests and plans

    func readyLessons(_ projectId: String) -> Int { library.lessons(of: projectId).filter { $0.level >= PlanEngine.readyLevel }.count }

    func startTest(projectId: String) {
        guard let p = library.project(projectId) else { return }
        guard plusAllowed(sample: Billing.freeToStudy(p), from: "test", then: { [weak self] in self?.startTest(projectId: projectId) }) else { return }
        var rng = SystemRandomNumberGenerator()
        let ex = PracticeTest.build(project: p, lib: library, rng: &rng)
        guard !ex.isEmpty else { toast = "Add lessons before taking a test"; return }
        library.log("session_start", ["lessonKind": "test", "level": 0, "projectId": .string(projectId),
                                      "concepts": .number(Double(SessionBuilder.conceptCount(ex, cards: library.cards(ofProject: projectId))))])
        session = SessionLaunch(lessonId: nil, projectId: projectId, exercises: ex, title: "Practice test", isTest: true)
    }

    /// "Review your misses": a normal session from the cards missed in a test.
    func startMisses(_ cardIds: [String], projectId: String?) {
        start(misses: missesExercises(cardIds), projectId: projectId)
    }

    /// Starts a review of misses built by `missesExercises`, unless it has nothing to ask.
    func start(misses ex: [Exercise], projectId: String?) {
        guard !ex.isEmpty else { return }
        session = SessionLaunch(lessonId: nil, projectId: projectId, exercises: ex, title: SessionLaunch.missesTitle, recordsProof: false)
    }

    /// The review of misses' questions; empty when no missed card has anything to ask, and then the test
    /// results offer no review, as on the web (spec 38).
    func missesExercises(_ cardIds: [String]) -> [Exercise] {
        let cards = library.cards.filter { cardIds.contains($0.id) }
        guard !cards.isEmpty else { return [] }
        var rng = SystemRandomNumberGenerator()
        let pool = library.cards.filter { $0.projectId == cards[0].projectId && !$0.isPicture }
        // Mostly multiple choice, a fill-in on a key word, a true or false on a concept card (spec 13.8), by the set's rules (spec 38).
        // Wrong answers come from the test's own set, as on the web.
        return SessionBuilder.fromCards(cards, pool: pool, defs: pool.filter(\.isDefinition),
                                        drillProjects: SessionBuilder.drillProjects(library.projects), rng: &rng)
    }

    var plan: StudyPlan { PlanEngine.build(library) }

    func startPlanItem(_ item: PlanItem) {
        switch item.kind {
        case .review: if !startPractice() { toast = nextReviewText }
        case .test: if let p = item.projectId { startTest(projectId: p) }
        case .lesson: if let l = library.lessons.first(where: { $0.id == item.lessonId }) { start(lesson: l) }
        }
    }

    var nextReviewText: String {
        guard let d = SessionBuilder.nextReview(library.cards) else { return "Nothing due. Finish a lesson and reviews will show up here." }
        let f = RelativeDateTimeFormatter(); f.unitsStyle = .full
        return "Nothing due. Your next review is \(f.localizedString(for: d, relativeTo: Date()))."
    }

    func grade(_ grades: [String: Grade]) { library.applyGrades(grades) }

    /// "Not a good question" (spec 54): never asked again, and counted by who wrote it.
    func turnDown(cardId: String) {
        guard let i = library.cards.firstIndex(where: { $0.id == cardId }), library.cards[i].bad != true else { return }
        var lib = library
        lib.cards[i].bad = true
        lib.log("question_flagged", ["by": .string(lib.cards[i].by ?? ""), "form": .string(lib.cards[i].form ?? "")])
        library = lib
    }

    /// A finished drill (a lesson, a review, a Practice Test or its review of misses): its XP from memory is
    /// added and today is a streak day, whatever XP it earned (spec 27). One moment is read for all of it,
    /// so a drill finished at midnight makes one streak day.
    func finish(_ launch: SessionLaunch, state: SessionState, seconds: Int) -> SessionSummary {
        let now = Date()
        var lib = library
        let xp = state.xp
        // "Got an exam for <set>?" (spec 17.2, 42): after the first drill of a class or "other" set with no
        // exam date (a blank one, as an imported library may have, counts as none, as on the web), judged
        // before this drill counts. Book sets and the sample never ask.
        let examSet = launch.lessonId == nil ? nil : launch.projectId.flatMap { library.project($0) }
        let askExam = examSet.map { p in p.sample != true && p.kind != "book" && (p.goalDate ?? "").isEmpty
            && !library.lessons.contains { $0.projectId == p.id && $0.sessions > 0 } } ?? false
        // Keep the longest before XP adds today's day, which can move a free repair (spec 27).
        StreakEngine.keepLongest(&lib, now: now)
        ProgressEngine.award(xp, to: &lib.stats, now: now)
        if let lid = launch.lessonId { lib.finishLesson(lid) }
        StreakEngine.recordDay(&lib, now: now)
        let streak = StreakEngine.of(lib, now: now)
        var props: [String: JSONValue] = ["accuracy": .number((state.accuracy * 100).rounded() / 100), "seconds": .number(Double(seconds)), "xp": .number(Double(xp)),
                                          "streak": .number(Double(streak.current))]
        if let lid = launch.lessonId { props["lessonId"] = .string(lid) }
        if let pid = launch.projectId { props["projectId"] = .string(pid) }
        if state.asked > 0 { props["asked"] = .number(Double(state.asked)); props["fromMemory"] = .number(Double(state.fromMemory)) }
        lib.log("session_done", props, now: now)
        var test: TestResult?
        if launch.isTest, let pid = launch.projectId {
            let r = PracticeTest.score(log: state.log, lib: lib, projectId: pid)
            test = r
            lib.log("test_done", ["projectId": .string(pid), "accuracy": .number((r.accuracy * 100).rounded() / 100), "weakLessons": .string(r.weakLessons.joined(separator: ","))], now: now)
        } else if launch.lessonId == nil && launch.title == "Practice" {
            lib.log("review_done", ["count": .number(Double(state.total))], now: now)
        }
        let remembered = endDrill(now: now)
        let celebration = launch.isTest ? nil : CelebrationEngine.forDrill(before: library, after: lib, lessonId: launch.lessonId, remembered: remembered, now: now)
        if let c = celebration {
            var props: [String: JSONValue] = ["celebration": .string(CelebrationEngine.kind(c))]
            if case .streak(let days) = c { props["streak"] = .number(Double(days)) }
            if case .remembered(let count) = c { props["count"] = .number(Double(count)) }
            lib.log("celebration_shown", props, now: now)
        }
        library = lib
        let level = launch.lessonId.flatMap { lid in lib.lessons.first { $0.id == lid }?.level }
        return SessionSummary(xp: xp, accuracy: test?.accuracy ?? state.accuracy, seconds: seconds, streak: streak, level: level,
                              celebration: celebration, isPractice: launch.lessonId == nil, test: test, projectId: launch.projectId,
                              asked: state.asked, fromMemory: state.fromMemory,
                              askExamFor: askExam ? examSet?.id : nil)
    }

    // MARK: Library file

    func exportFile() -> URL? {
        guard let data = try? library.exportData() else { return nil }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("openstudy-library-\(DayKey.of(Date())).json")
        do { try data.write(to: url, options: .atomic); return url } catch { return nil }
    }

    func importLibrary(from url: URL) -> Bool {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url), let other = try? Library.decode(data) else { return false }
        var lib = library
        lib.merge(other)
        if other.profile.onboarded { lib.profile.onboarded = true }
        library = lib
        return true
    }

    func reset() {
        // The empty library is written before anything changes (spec 50): when the disk refuses it, nothing
        // is reset and the app says so. A session that could not open its library resets only what it shows.
        if persist {
            let resetAccount = accountSaver.markResetEverywhere()
            guard let empty = try? Library().encoded(), writer.write(empty, gen: writer.next()) else {
                accountSaver.undoResetMark(resetAccount)
                toast = "Could not delete your books. Try again."
                return
            }
            accountSaver.libraryDidReset()
        }
        resets += 1
        PageWriter.shared.forget()
        writeQueue = []
        triedAhead = []
        UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
        path = []
        drill = nil
        proofLog = ProofLog()
        library = Library()
        guard persist else { return }
        saveProofsNow()
        // The copies kept for an update (spec 50) go first, so none can come back over the empty library;
        // Reset forgets everything.
        for url in unreadableURLs { try? FileManager.default.removeItem(at: url) }
        try? FileManager.default.removeItem(at: fallbackURL)
        try? FileManager.default.removeItem(at: previousURL)
        // Find books looks at every photo again for the empty library (spec 48).
        try? FileManager.default.removeItem(at: checkedBooksURL)
        try? FileManager.default.removeItem(at: imagesURL)
        try? FileManager.default.createDirectory(at: imagesURL, withIntermediateDirectories: true)
    }

    // MARK: Account library

    /// Bumped by Reset so any sync that was still reading cannot change the library.
    private(set) var resets = 0
    static func broughtInKey(_ userId: String) -> String { "accountBroughtIn.\(userId)" }

    /// Publish an account change only after the library writer has committed it.
    func commitSyncedLibrary(_ lib: Library) -> Bool {
        if persist {
            guard let data = try? lib.encoded(), writer.write(data, gen: writer.next()) else { return false }
        }
        saveTask?.cancel()
        applyingAccountSync = true
        library = lib
        applyingAccountSync = false
        return true
    }

    /// Changes the library and writes it at once. False when the disk refused it: then nothing here says the
    /// change was made, so it is made again later. A change that changes nothing writes nothing.
    func change(_ edit: (inout Library) -> Void) -> Bool {
        var lib = library
        edit(&lib)
        guard lib != library else { return true }
        if persist { guard let data = try? lib.encoded(), writer.write(data, gen: writer.next()) else { return false } }
        library = lib
        return true
    }

    /// Profile's explicit bring-in adds what is missing, as it did before live sync.
    func bringInFromAccount(userId: String) async -> String? {
        let before = resets
        let read = await AccountController.shared.readAccountCopy()
        guard before == resets, AccountController.shared.isSignedIn(as: userId) else { return nil }
        switch read {
        case .copy(let id, let copy) where id == userId:
            var lib = library
            let added = lib.bringIn(copy)
            lib.log("library_brought_in", added.eventProperties(kind: "again"))
            library = lib
            if (!copy.projects.isEmpty || !copy.pages.isEmpty), saveNow() {
                UserDefaults.standard.set(true, forKey: Self.broughtInKey(userId))
            }
            accountSaver.requestSync()
            return added.line
        case .none(let id) where id == userId:
            accountSaver.requestSync()
            return BroughtIn().line
        case .failed:
            return "Could not reach OpenStudy. Check your connection."
        default:
            return nil
        }
    }

    // MARK: Smart organize

    var smartClient: SmartOrganizeClient? { SmartOrganizeClient(base: smartServer) }

    /// Asked at launch, when the server address is saved, when the account signs in or out and when the
    /// app comes back (spec 30). Only the newest check's answer is used.
    func refreshSmartStatus() async {
        smartChecks += 1
        let mine = smartChecks
        let client = smartClient
        let check = await client?.status()
        // Only the newest check counts, for what the server needs as for what Settings says.
        guard mine == smartChecks else { return }
        // A check that failed forgets the last answer, so nothing goes to the server until it answers again.
        if let client { AIGate.shared.setNeedsAccount(client.base, check?.needsAccount) }
        let status = check?.status ?? .off
        smartOn = status == .on
        smartSignIn = status == .signIn
        if smartOn { writeAhead() }
    }
}

extension UIImage {
    func scaledDown(maxSide: CGFloat) -> UIImage {
        let longest = max(size.width, size.height)
        guard longest > maxSide else { return self }
        let scale = maxSide / longest
        let target = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in draw(in: CGRect(origin: .zero, size: target)) }
    }
}

/// Writes the library file one write at a time, and never an older snapshot over a newer one: a delayed
/// autosave that finishes after `saveNow` cannot bring back what was there before.
final class LibraryWriter: @unchecked Sendable {
    private let url: URL
    private let lock = NSLock()
    private var issued = 0
    private var written = 0

    init(url: URL) { self.url = url }

    /// The number of a snapshot taken now.
    func next() -> Int { lock.withLock { issued += 1; return issued } }

    /// Writes snapshot `gen` unless a newer one is already on disk. True when the file holds it or newer.
    @discardableResult
    func write(_ data: Data, gen: Int) -> Bool {
        lock.withLock {
            guard gen > written else { return true }
            do { try data.write(to: url, options: .atomic); written = gen; return true } catch { return false }
        }
    }
}
