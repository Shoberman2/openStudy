import SwiftUI

enum Answer: Equatable {
    case choice(String)
    case words([String?])
    case text(String)
    case order([String])
    case match(mistakes: Int)
    case flash(Grade)
}

struct Feedback: Equatable {
    var result: CheckResult
    var exercise: Exercise
    var given: Answer
}

struct SessionView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    let launch: SessionLaunch

    @State private var state: SessionState
    @State private var answer: Answer?
    @State private var feedback: Feedback?
    @State private var summary: SessionSummary?
    /// A test's review of misses, built when the results show so the button appears only when it has questions.
    @State private var misses: [Exercise] = []
    @State private var started = Date()
    @State private var exerciseStarted = Date()
    @State private var confirmQuit = false
    @State private var shake: CGFloat = 0
    @State private var pop = false
    @State private var sourcePage: Page?
    @State private var drillBegun = false
    // A covered idea or an open question (spec 54): what was written, how far help went, and what is ticked.
    @State private var revealed = false
    @State private var help: StudyHelp = .none
    @State private var typed = ""
    @State private var marks: [Bool] = []
    @FocusState private var typing: Bool

    init(launch: SessionLaunch) {
        self.launch = launch
        _state = State(initialValue: SessionState(exercises: launch.exercises, requeue: !launch.isTest))
    }

    var project: Project? { store.project(launch.projectId) }

    var body: some View {
        Group {
            if let summary, let test = summary.test {
                TestResultView(summary: summary, result: test, canReview: !misses.isEmpty, onMisses: {
                    let ex = misses
                    dismiss()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { store.start(misses: ex, projectId: summary.projectId) }
                }, onDone: { dismiss() })
                .transition(.opacity)
            } else if let summary {
                CompletionView(summary: summary, title: launch.doneTitle) { dismiss() }
                    .transition(.opacity)
            } else if let ex = state.current {
                VStack(spacing: 0) {
                    topBar
                    ScrollView {
                        VStack(alignment: .leading, spacing: 18) {
                            if let line = ex.shownInstruction {
                                Text(line)
                                    .font(Typo.title)
                                    .foregroundStyle(Palette.ink)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if launch.isTest {
                                Text("Question \(state.index + 1) of \(state.total). Results at the end.")
                                    .font(Typo.small).foregroundStyle(Palette.muted)
                            }
                            if ex.isRetry {
                                Label("Try this one again", systemImage: "arrow.uturn.backward")
                                    .font(Typo.small).foregroundStyle(Palette.redText)
                            }
                            exercise(ex).id(ex.id)
                        }
                        .padding(.horizontal, 20)
                        .padding(.top, 14)
                        .padding(.bottom, 24)
                        .scaleEffect(pop ? 1.04 : 1)
                        .modifier(Shake(animatableData: shake))
                    }
                    .scrollDismissesKeyboard(.interactively)
                    bottomBar(ex)
                }
                .transition(.opacity)
            }
        }
        .background(Palette.paper.ignoresSafeArea())
        .confirmationDialog("Quit this lesson?", isPresented: $confirmQuit, titleVisibility: .visible) {
            Button("Quit", role: .destructive) { dismiss() }
            Button("Keep going", role: .cancel) {}
        } message: { Text("You will lose the XP from this session.") }
        .sheet(item: $sourcePage) { PageDetail(page: $0) }
        .environment(\.sourceOpened) { sourceOpened(cardId: $0) }
        .environment(\.questionDropped) { state.drop(cardId: $0) }
        .onAppear {
            started = Date(); exerciseStarted = Date()
            // Proof of recall (spec 36): first exposures now, each first answer as it is checked.
            if !drillBegun { drillBegun = true; store.beginDrill(launch) }
            #if DEBUG
            if let mode = DebugLaunch.autoAnswer { DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { debugAnswer(mode) } }
            if DebugLaunch.screen == "complete" || DebugLaunch.screen == "testresult" { DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { debugComplete() } }
            #endif
        }
    }

    @ViewBuilder
    func exercise(_ ex: Exercise) -> some View {
        switch ex.kind {
        case .teach:
            if let lesson = store.library.lessons.first(where: { $0.id == ex.lessonId }) {
                TeachView(lesson: lesson, revealed: revealed, typed: $typed, typing: $typing)
            }
        case .ask:
            AskQuestionView(ex: ex, revealed: revealed, help: help, locked: feedback != nil, typed: $typed, marks: $marks, answer: $answer, typing: $typing)
        default:
            ExerciseView(exercise: ex, locked: feedback != nil, feedback: feedback, answer: $answer, typing: $typing,
                         onAutoSubmit: { a in answer = a; check() })
        }
    }

    // MARK: Top bar

    var topBar: some View {
        HStack(spacing: 12) {
            IconButton(systemName: "xmark", label: "Close lesson") { confirmQuit = true }
            // No combo flame (spec 17.2, 42): the progress bar alone.
            ProgressBar(value: state.progress, color: Palette.green)
        }
        .padding(.leading, 8)
        .padding(.trailing, 20)
        .frame(height: 56)
    }

    // MARK: Bottom: Check button or feedback panel

    @ViewBuilder
    func bottomBar(_ ex: Exercise) -> some View {
        if let fb = feedback {
            FeedbackPanel(feedback: fb, bookTitle: project?.title ?? store.project(store.library.cards.first { $0.id == fb.exercise.cardId }?.projectId)?.title,
                          onSource: { openSource(fb.exercise) }, onContinue: { next() })
                .transition(reduceMotion ? .opacity : .move(edge: .bottom))
        } else if ex.kind == .teach || ex.kind == .ask {
            studyBar(ex).padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 8)
        } else if ex.kind == .flash || ex.kind == .match || ex.kind == .explain || ex.kind == .picture {
            Color.clear.frame(height: 20)
        } else {
            Button(launch.isTest ? "Next" : "Check") { check() }
                .buttonStyle(.chunky(.green))
                .disabled(!isReady(ex))
                .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 8)
        }
    }

    /// The one next step of a covered idea or an open question, with the help above it (spec 54).
    @ViewBuilder
    func studyBar(_ ex: Exercise) -> some View {
        if ex.kind == .teach {
            Button(revealed ? "Start the questions" : "Show me") { if revealed { pass() } else { reveal(ex) } }
                .buttonStyle(.chunky)
        } else if revealed {
            if store.library.cards.first(where: { $0.id == ex.cardId })?.bad == true {
                Button("Continue") { state.skip(); next(moved: true) }.buttonStyle(.chunky)
            } else if ex.points.isEmpty {
                SelfGrade { mark(ex, StudyEngine.openGrade(ticked: [], mark: $0, helped: help != .none)) }
            } else {
                Button("Continue") { mark(ex, StudyEngine.openGrade(ticked: marks, mark: nil, helped: help != .none)) }
                    .buttonStyle(.chunky)
            }
        } else if help == .choices {
            Button("Check") { check() }.buttonStyle(.chunky(.green)).disabled(!isReady(ex))
        } else {
            VStack(spacing: 4) {
                if let more = nextHelp(ex) {
                    Button(more == .hint ? "I need a hint" : "Show me the choices") {
                        Haptics.tap()
                        typing = typing && more == .hint
                        withAnimation(Motion.slide) { help = more }
                    }
                    .buttonStyle(QuietButton())
                }
                Button("Show the answer") { reveal(ex) }.buttonStyle(.chunky)
            }
        }
    }

    func nextHelp(_ ex: Exercise) -> StudyHelp? {
        if help < .hint, !(ex.hint ?? "").isEmpty { return .hint }
        return help < .choices && ex.options.count >= 4 ? .choices : nil
    }

    /// Uncovers the idea, or the answer to compare with. What the learner wrote already covers is ticked at once,
    /// so Continue counts it however soon it is pressed; they correct the ticks.
    func reveal(_ ex: Exercise) {
        typing = false
        Haptics.tap()
        let said = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if ex.kind == .teach { store.library.log("teach_shown", ["tried": .bool(!said.isEmpty)]) }
        marks = StudyEngine.coveredPoints(said, points: ex.points, question: ex.body)
        withAnimation(Motion.slide) { revealed = true }
    }

    /// Past a step that teaches: nothing is graded.
    func pass() { Haptics.tap(); next() }

    /// An open question marked by the learner.
    func mark(_ ex: Exercise, _ grade: Grade) {
        let result: CheckResult = grade == .again ? .wrong : grade == .hard ? .close : .correct
        store.recordAnswer(ex, result: result, seenBefore: state.seen)
        let grades = state.submit(result, seconds: Date().timeIntervalSince(exerciseStarted), flashGrade: grade, help: help)
        store.grade(grades)
        logHelp()
        if state.index + 1 < state.queue.count { if result.passes { Haptics.success() } else { Haptics.tap() } }
        next()
    }

    func logHelp() { if help != .none { store.library.log("help_used", ["step": .string(help.name)]) } }

    func isReady(_ ex: Exercise) -> Bool {
        switch answer {
        case .none: return false
        case .choice: return true
        case .words(let w): return w.allSatisfy { $0 != nil }
        case .text(let t): return !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .order(let o): return o.count == ex.chunks.count
        case .match, .flash: return true
        }
    }

    // MARK: Checking

    static func evaluate(_ ex: Exercise, _ a: Answer) -> CheckResult {
        switch (ex.kind, a) {
        case (.mc, .choice(let c)), (.tf, .choice(let c)), (.ask, .choice(let c)):
            return c == ex.answer ? .correct : .wrong
        case (_, .words(let ws)):
            let ok = zip(ws, ex.blanks).allSatisfy { given, blank in ex.blankMatches(given ?? "", blank) }
            return ok ? .correct : .wrong
        case (.apply, .text(let t)):
            return TextKit.wordCount(t) >= 4 ? .correct : .wrong
        case (.qLetters, .text(let t)), (.qRecall, .text(let t)):
            return AnswerChecker.checkQuote(t, against: ex.answer)
        case (_, .text(let t)):
            return AnswerChecker.check(t, against: ex.answer)
        case (.qOrder, .order(let o)):
            return o == ex.chunks ? .correct : .wrong
        case (_, .match(let m)):
            return m == 0 ? .correct : m == 1 ? .close : .wrong
        case (.termType, .text(let t)):
            return AnswerChecker.check(t, against: ex.answer)
        case (.defMc, .choice(let c)):
            return c == ex.answer ? .correct : .wrong
        case (_, .flash(let g)):
            return g == .again ? .wrong : g == .hard ? .close : .correct
        default:
            return .wrong
        }
    }

    func check() {
        guard feedback == nil, let ex = state.current, let a = answer else { return }
        typing = false
        let result = Self.evaluate(ex, a)
        let seconds = Date().timeIntervalSince(exerciseStarted)
        var flashGrade: Grade?
        if case .flash(let g) = a { flashGrade = g }
        // Found among the choices, an open question was not known from memory (spec 54).
        if ex.kind == .ask { flashGrade = result.passes ? .hard : .again; logHelp() }
        // Recorded before the grade moves the card's schedule, so "still due" reads the schedule it was asked on.
        store.recordAnswer(ex, result: result, seenBefore: state.seen)
        let grades = state.submit(result, seconds: seconds, flashGrade: flashGrade, help: help)
        store.grade(grades)
        let autoAdvance = ex.kind == .flash || ex.kind == .explain || ex.kind == .picture || launch.isTest
        if autoAdvance && !launch.isTest && state.index + 1 >= state.queue.count {
            // This tap ends the drill: the end screen gives the one haptic (its success, or a moment's tap).
        } else if launch.isTest {
            Haptics.tap()
        } else if result.passes {
            Haptics.success()
            if !reduceMotion {
                withAnimation(.easeOut(duration: 0.12)) { pop = true }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) { withAnimation(.easeOut(duration: 0.16)) { pop = false } }
            }
        } else {
            Haptics.error()
            if !reduceMotion { withAnimation(.linear(duration: 0.4)) { shake += 1 } }
        }
        if autoAdvance {
            // Self graded, or a practice test (no feedback until the end).
            next()
            return
        }
        withAnimation(Motion.slide) { feedback = Feedback(result: result, exercise: ex, given: a) }
    }

    /// `moved`: the session already stands on the next question.
    func next(moved: Bool = false) {
        if !moved { state.advance() }
        revealed = false; help = .none; typed = ""; marks = []
        answer = nil
        exerciseStarted = Date()
        withAnimation(Motion.slide) { feedback = nil }
        if state.isFinished {
            // Every question was turned down and none answered: there is no result to show.
            if state.log.isEmpty { dismiss(); return }
            let s = store.finish(launch, state: state, seconds: Int(Date().timeIntervalSince(started)))
            if let test = s.test { misses = store.missesExercises(test.missedCards) }
            withAnimation(Motion.slide) { summary = s }
        }
    }

    func openSource(_ ex: Exercise) {
        guard let card = store.library.cards.first(where: { $0.id == ex.cardId }), let pid = card.pageId,
              let page = store.library.pages.first(where: { $0.id == pid }) else { return }
        sourceOpened(cardId: ex.cardId)
        sourcePage = page
    }

    /// A source page shows the answers of every card of this session from that page, so a later typed
    /// answer for one of them earns no XP (spec 27).
    func sourceOpened(cardId: String) {
        let cards = store.library.cards
        guard let page = cards.first(where: { $0.id == cardId })?.pageId else { state.markSeen([cardId]); return }
        let inSession = Set(state.queue.flatMap(\.cardIds))
        state.markSeen([cardId] + cards.filter { inSession.contains($0.id) && $0.pageId == page }.map(\.id))
    }

    #if DEBUG
    func debugAnswer(_ mode: String) {
        guard let ex = state.current else { return }
        let right = mode != "wrong"
        switch ex.kind {
        case .mc, .tf, .defMc:
            answer = .choice(right ? ex.answer : (ex.options.first { $0 != ex.answer } ?? ""))
        case .explain, .picture:
            return
        case .teach:
            reveal(ex)
            return
        case .ask:
            typed = right ? ex.points.joined(separator: " ") : "Something about people"
            reveal(ex)
            return
        case .bank, .qBank1, .qBank3:
            answer = .words(right ? ex.blanks : ex.blanks.map { _ in ex.options.first { o in !ex.blanks.contains(o) } ?? "x" })
        case .qOrder:
            answer = .order(right ? ex.chunks : ex.chunks.reversed())
        case .match:
            answer = .match(mistakes: right ? 0 : 2)
        case .flash:
            answer = .flash(right ? .good : .again)
        default:
            answer = .text(right ? ex.answer : (ex.kind == .termType ? "Ribosome" : "The best way to win is to keep arguing"))
        }
        check()
        // Screenshots of the end screen (spec 36): past the feedback, as a tap on Continue would.
        if DebugLaunch.autoContinue { DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { if feedback != nil { next() } } }
    }

    func debugComplete() {
        var i = 0
        while let ex = state.current {
            if ex.kind == .teach { state.advance(); continue }
            state.submit(launch.isTest && i % 3 == 1 ? .wrong : .correct, seconds: 4); state.advance(); i += 1 }
        let s = store.finish(launch, state: state, seconds: 154)
        if let test = s.test { misses = store.missesExercises(test.missedCards) }
        summary = s
    }
    #endif
}

// MARK: - Feedback panel

struct FeedbackPanel: View {
    let feedback: Feedback
    let bookTitle: String?
    var onSource: () -> Void
    var onContinue: () -> Void

    var body: some View {
        let ok = feedback.result.passes
        let ex = feedback.exercise
        let tint = ok ? Palette.greenText : Palette.redText
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .font(.system(size: 26, weight: .bold))
                Text(headline).font(Typo.title)
            }
            .foregroundStyle(tint)
            detail(ex, ok: ok, tint: tint)
            if let why = ex.why, !why.isEmpty {
                Text(why).font(Typo.rounded(17, .regular)).foregroundStyle(Palette.ink)
                    .lineSpacing(3).fixedSize(horizontal: false, vertical: true)
            }
            SourceThumb(cardId: ex.cardId)
            if ex.isWritten { FlagQuestion(cardId: ex.cardId).padding(.vertical, -6) }
            if let bookTitle, !ex.isWritten {
                Button(action: onSource) {
                    HStack(spacing: 6) {
                        Image(systemName: "book.closed").font(.system(size: 13, weight: .bold))
                        Text("From \(bookTitle)").lineLimit(1)
                        Image(systemName: "chevron.right").font(.system(size: 11, weight: .bold))
                    }
                    .font(Typo.rounded(14, .bold))
                    .foregroundStyle(tint.opacity(0.85))
                }
                .accessibilityHint("Shows the source page")
            }
            Button("Continue", action: onContinue)
                .buttonStyle(.chunky(ok ? .green : .red))
                .padding(.top, 4)
        }
        .padding(.horizontal, 20)
        .padding(.top, 18)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background((ok ? Palette.greenSoft : Palette.redSoft).ignoresSafeArea(edges: .bottom))
    }

    var headline: String {
        switch feedback.result {
        case .correct: return feedback.exercise.kind == .apply ? "Nice, that counts" : "Correct"
        case .close: return "Almost"
        case .wrong: return "Not quite"
        }
    }

    @ViewBuilder
    func detail(_ ex: Exercise, ok: Bool, tint: Color) -> some View {
        let isQuoteTyped = ex.kind == .qLetters || ex.kind == .qRecall
        if isQuoteTyped, case .text(let given) = feedback.given, feedback.result != .correct {
            VStack(alignment: .leading, spacing: 6) {
                Text("Word for word:").font(Typo.small).foregroundStyle(tint)
                DiffText(tokens: AnswerChecker.diff(given, ex.answer))
            }
        } else if feedback.result == .close, ex.kind == .type || ex.kind == .termType, case .text = feedback.given {
            Text("\(AnswerChecker.closeHint(ex.answer)): \(ex.answer)").font(Typo.bodyBold).foregroundStyle(tint)
        } else if feedback.result == .close, ex.kind == .match {
            Text("One pair took a second try.").font(Typo.bodyBold).foregroundStyle(tint)
        } else if !ok {
            VStack(alignment: .leading, spacing: 4) {
                Text("Correct answer:").font(Typo.small).foregroundStyle(tint)
                Text(correctText(ex))
                    .font(ex.kind.isQuote || ex.kind == .tf ? Typo.serif(18, .medium) : AnswerChecker.isCode(correctText(ex)) ? Typo.code(17, .bold) : Typo.bodyBold)
                    .foregroundStyle(tint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    func correctText(_ ex: Exercise) -> String {
        switch ex.kind {
        case .tf: return ex.tfIsTrue ? "True. That is what the book says." : "False. The book says: \(ex.hint ?? "")"
        case .bank: return ex.blanks.joined(separator: ", ")
        case .qOrder, .qBank1, .qBank3: return ex.answer
        case .match: return "Matching takes practice. These pairs will come back."
        default: return ex.answer
        }
    }
}

/// Quote diff: missing words in red, extra words struck through.
struct DiffText: View {
    let tokens: [DiffToken]
    var body: some View {
        tokens.reduce(Text("")) { acc, t in
            let piece: Text
            switch t.kind {
            case .same: piece = Text(t.word + " ").foregroundColor(Palette.ink)
            case .missing: piece = Text(t.word + " ").foregroundColor(Palette.red).bold().underline()
            case .extra: piece = Text(t.word + " ").foregroundColor(Palette.muted).strikethrough()
            }
            return acc + piece
        }
        .font(Typo.serif(18))
        .fixedSize(horizontal: false, vertical: true)
    }
}
