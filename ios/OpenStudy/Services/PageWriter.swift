import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Finds the ideas on a set's pages with this iPhone's own model (spec 54.1), so a new set opens with a lesson
/// within seconds. What an assistant
/// writes later from the same pages takes their place, with the schedule of what was answered.
@MainActor
final class PageWriter: ObservableObject {
    static let shared = PageWriter()
    weak var store: Store?

    struct Progress: Equatable {
        var setId: String
        /// Pages read so far, of all it will read now.
        var done: Int
        var total: Int
    }
    /// The set being written now.
    @Published private(set) var progress: Progress?
    private var queue: [String] = []
    private var stopped = false

    /// This iPhone has a model that can write.
    static var available: Bool {
        #if DEBUG
        if PageModel.fake != nil { return true }
        #endif
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) { return SystemLanguageModel.default.availability == .available }
        #endif
        return false
    }

    /// Pages this iPhone's model has read, used or not: never read twice.
    private static let readKey = "pageWriter.read"
    private var read: Set<String> {
        get { Set(UserDefaults.standard.stringArray(forKey: Self.readKey) ?? []) }
        set { UserDefaults.standard.set(newValue.sorted().suffix(4000).map { $0 }, forKey: Self.readKey) }
    }

    func writes(_ setId: String) -> Bool { progress?.setId == setId || queue.contains(setId) }

    /// Writes from the set's pages that nothing written covers yet. `first`: ahead of any other set waiting.
    func write(_ setId: String, first: Bool = true) {
        guard Self.available, let store, progress?.setId != setId, !DeviceLessons.pages(store.library, setId: setId, read: read).isEmpty else { return }
        queue.removeAll { $0 == setId }
        queue.insert(setId, at: first ? 0 : queue.count)
        guard progress == nil else { return }
        run()
    }

    /// Ahead of time: the newest sets with pages and nothing written, so they open ready.
    func writeAhead() {
        guard Self.available, let store, progress == nil else { return }
        let known = read
        for p in store.library.pageSets.sorted(by: { $0.createdAt > $1.createdAt }).prefix(3) where !store.library.lessons.contains(where: { $0.projectId == p.id && $0.isWritten }) && !DeviceLessons.pages(store.library, setId: p.id, read: known).isEmpty {
            write(p.id, first: false)
        }
    }

    /// Reset: nothing written for the library that is gone.
    func forget() { queue = []; stopped = true; read = [] }

    private func run() {
        guard let store, let setId = queue.first else { return }
        queue.removeFirst()
        stopped = false
        let resets = store.resets
        let pages = DeviceLessons.pages(store.library, setId: setId, read: read)
        guard !pages.isEmpty else { return next() }
        progress = Progress(setId: setId, done: 0, total: pages.count)
        Task {
            var failures = 0
            for start in stride(from: 0, to: pages.count, by: DeviceLessons.batch) {
                let part = Array(pages[start..<min(start + DeviceLessons.batch, pages.count)])
                guard !stopped, store.resets == resets, let set = store.library.project(setId) else { break }
                // An assistant may have written from these pages meanwhile.
                let still = Set(DeviceLessons.pages(store.library, setId: setId, read: []).map(\.id))
                let left = part.filter { still.contains($0.id) }
                if !left.isEmpty {
                    let covered = store.library.lessons.filter { $0.projectId == setId && $0.isWritten }.map(\.title)
                    // An answer that names nothing is no answer: those pages are tried another time.
                    if let out = await PageModel.answer(DeviceLessons.rules, DeviceLessons.prompt(title: set.title, pages: left, covered: covered)), out.contains("|") {
                        failures = 0
                        let themes = DeviceLessons.ideas(out, pages: left, covered: covered).compactMap { DeviceLessons.theme($0, pages: left, set: set) }
                        // A drill keeps the questions it began with: what the model found comes in when it is over.
                        while !stopped, store.session != nil { try? await Task.sleep(for: .milliseconds(500)) }
                        guard !stopped, store.resets == resets, let now = store.library.project(setId) else { break }
                        // Never over what an assistant wrote from the same page in the meantime, nor for a page that left.
                        let written = Set(now.written ?? []), here = Set(store.library.pages(of: setId).map(\.id))
                        _ = store.change { lib in
                            for theme in themes where written.isDisjoint(with: theme.pageIds ?? []) && here.isSuperset(of: theme.pageIds ?? []) {
                                lib = StudyEngine.apply(DeviceLessons.row(setId: setId, theme: theme), to: lib)
                            }
                        }
                        read.formUnion(left.map(\.id).filter(here.contains))
                    } else {
                        // The model did not answer (busy, or the app went to the background): try the next pages, and
                        // these again another time.
                        failures += 1
                        if failures >= 2 { break }
                    }
                }
                if store.resets == resets { progress = Progress(setId: setId, done: min(start + DeviceLessons.batch, pages.count), total: pages.count) }
            }
            next()
        }
    }

    private func next() {
        progress = nil
        if !queue.isEmpty { run() }
    }
}

/// The model itself: plain text in, plain lines out, each request on its own.
enum PageModel {
    static let timeLimit: TimeInterval = 40
    #if DEBUG
    /// Tests answer for the model.
    nonisolated(unsafe) static var fake: ((_ rules: String, _ prompt: String) async -> String?)?
    #endif

    static func answer(_ rules: String, _ prompt: String) async -> String? {
        #if DEBUG
        if let fake { return await fake(rules, prompt) }
        #endif
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            return await QuestionWriter.race(until: Date().addingTimeInterval(timeLimit)) {
                // The learner's own pages, changed into study material for them: the guardrails made for that. The
                // stricter ones refuse history and politics.
                let model = SystemLanguageModel(guardrails: .permissiveContentTransformations)
                // The model can be busy, or still loading right after the app opens: asked again after a moment.
                for wait in [2.0, 5.0, nil] as [Double?] {
                    let session = LanguageModelSession(model: model, instructions: rules)
                    do { return try await session.respond(to: prompt, options: GenerationOptions(temperature: 0.3)).content } catch {
                        #if DEBUG
                        print("PAGE_WRITER failed: \(error)")
                        #endif
                        guard let wait, !Task.isCancelled else { return nil }
                        try? await Task.sleep(for: .seconds(wait))
                    }
                }
                return nil
            }
        }
        #endif
        return nil
    }
}
