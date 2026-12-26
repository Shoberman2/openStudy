import SwiftUI

// Written lessons in a drill (spec 54.6): the covered idea, the open question with help in steps, and what a
// learner needs to judge an answer.

/// A quiet text button: the second thing to do on a screen, never a pill.
struct QuietButton: ButtonStyle {
    var color: Color = Palette.blueText
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Typo.rounded(17, .bold))
            .foregroundStyle(isEnabled ? color : Palette.muted)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}

/// Where the learner writes or dictates what they remember. It never asks for the keyboard by itself: many
/// people would rather think, or say it out loud.
struct RecallField: View {
    let placeholder: String
    @Binding var text: String
    var typing: FocusState<Bool>.Binding

    var body: some View {
        TextField(placeholder, text: $text, axis: .vertical)
            .font(Typo.rounded(18, .medium))
            .foregroundStyle(Palette.ink)
            .lineLimit(4...12)
            .focused(typing)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Palette.shelf))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(typing.wrappedValue ? Palette.blue : .clear, lineWidth: 2))
            .onTapGesture { typing.wrappedValue = true }
    }
}

/// What a theme teaches: its claim, the explanation, and the line from the page.
struct ThemeText: View {
    let lesson: Lesson
    /// The claim is the screen's heading in a drill; a theme's own sheet shows it before this.
    var showsIdea = true

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            if showsIdea, let idea = lesson.idea, !idea.isEmpty {
                Text(idea).font(Typo.rounded(23, .heavy)).foregroundStyle(Palette.ink)
                    .lineSpacing(2).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array((lesson.teach ?? "").components(separatedBy: "\n\n").filter { !$0.isEmpty }.enumerated()), id: \.offset) { _, p in
                Text(p).font(Typo.rounded(18, .regular)).foregroundStyle(Palette.ink)
                    .lineSpacing(5).fixedSize(horizontal: false, vertical: true)
            }
            if let quote = lesson.quote { QuoteBlock(text: quote.text, pageId: quote.pageId ?? lesson.pageIds?.first) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A line from the learner's own page, with the page itself when this iPhone has its picture.
struct QuoteBlock: View {
    @EnvironmentObject var store: Store
    let text: String
    let pageId: String?
    @State private var viewing: ViewedImage?
    @State private var reading: Page?

    var body: some View {
        let page = pageId.flatMap { id in store.library.pages.first { $0.id == id } }
        let image = page.flatMap { store.image(for: $0) }
        VStack(alignment: .leading, spacing: 12) {
            Text("\u{201C}\(text)\u{201D}")
                .font(Typo.serif(20)).foregroundStyle(Palette.ink)
                .lineSpacing(5).fixedSize(horizontal: false, vertical: true)
            if let page {
                Button {
                    if let image { viewing = ViewedImage(image: image) } else { reading = page }
                } label: {
                    HStack(spacing: 12) {
                        if let image {
                            Image(uiImage: image).resizable().scaledToFill()
                                .frame(width: 44, height: 60).clipped()
                                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                        Text(page.pageNumber.map { "Your page, p. \($0)" } ?? "Your page")
                    }
                }
                .buttonStyle(QuietButton())
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Palette.shelf))
        .fullScreenCover(item: $viewing) { ImageViewer(image: $0.image) }
        .sheet(item: $reading) { PageDetail(page: $0) }
    }
}

/// The first step of a theme: its name, and a moment to remember before the idea is shown.
struct TeachView: View {
    let lesson: Lesson
    let revealed: Bool
    @Binding var typed: String
    var typing: FocusState<Bool>.Binding

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text(lesson.title).font(Typo.rounded(revealed ? 20 : 32, .heavy))
                .foregroundStyle(revealed ? Palette.muted : Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            if revealed {
                ThemeText(lesson: lesson).transition(.opacity)
            } else {
                Text("What do you already remember about this?")
                    .font(Typo.rounded(20, .semibold)).foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                RecallField(placeholder: "Write what comes to mind", text: $typed, typing: typing)
            }
        }
    }
}

/// An open question: alone at first, then with the help the learner asks for, then the answer to compare with.
struct AskQuestionView: View {
    let ex: Exercise
    let revealed: Bool
    let help: StudyHelp
    let locked: Bool
    @Binding var typed: String
    @Binding var marks: [Bool]
    @Binding var answer: Answer?
    var typing: FocusState<Bool>.Binding
    /// The ticks on screen. What the learner wrote is ticked from the start and shown one after another.
    @State private var ticked: Set<Int> = []
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text(ex.body).font(Typo.rounded(revealed || help == .choices ? 21 : 27, .heavy)).foregroundStyle(Palette.ink)
                .lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if revealed { answered } else { unanswered }
        }
    }

    @ViewBuilder private var unanswered: some View {
        if help >= .hint, let hint = ex.hint, !hint.isEmpty {
            Text(hint).font(Typo.rounded(18, .medium)).foregroundStyle(Palette.ink)
                .lineSpacing(3).fixedSize(horizontal: false, vertical: true)
                .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Palette.yellowSoft))
                .transition(.opacity)
        }
        if help == .choices {
            VStack(spacing: 10) {
                ForEach(Array(ex.options.enumerated()), id: \.offset) { _, o in
                    Button { Haptics.tap(); answer = .choice(o) } label: { Text(o).frame(maxWidth: .infinity, alignment: .leading) }
                        .buttonStyle(TileStyle(state: state(o)))
                        .disabled(locked)
                }
            }
            .transition(.opacity)
        } else {
            RecallField(placeholder: "Say it in your own words", text: $typed, typing: typing)
        }
    }

    @ViewBuilder private var answered: some View {
        let said = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if !said.isEmpty {
            Text(said).font(Typo.rounded(17, .regular)).foregroundStyle(Palette.muted)
                .lineSpacing(3).fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel("You said: \(said)")
        }
        // With key points the learner compares point by point first; the whole answer reads on under them.
        if ex.points.isEmpty {
            Text(ex.answer).font(ex.answer.count > 120 ? Typo.rounded(19, .medium) : Typo.rounded(22, .bold))
                .foregroundStyle(ex.answer.count > 120 ? Palette.ink : Palette.greenText)
                .lineSpacing(4).fixedSize(horizontal: false, vertical: true)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text("Tick what you had").font(Typo.rounded(17, .semibold)).foregroundStyle(Palette.muted).padding(.bottom, 4)
                ForEach(Array(ex.points.enumerated()), id: \.offset) { i, p in
                    let counts = i < marks.count && marks[i], on = counts && ticked.contains(i)
                    Button { Haptics.tap(); withAnimation(Motion.quick) { tick(i) } } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                .font(.system(size: 22, weight: .semibold))
                                .foregroundStyle(on ? Palette.green : Palette.lineStrong)
                                .contentTransition(.symbolEffect(.replace))
                            Text(p).font(Typo.rounded(18, on ? .semibold : .regular)).foregroundStyle(Palette.ink)
                                .multilineTextAlignment(.leading).lineSpacing(3)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .padding(.vertical, 9)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(counts ? .isSelected : [])
                }
            }
            .task { await showTicks() }
            Text(ex.answer).font(Typo.rounded(18, .regular)).foregroundStyle(Palette.ink)
                .lineSpacing(4).fixedSize(horizontal: false, vertical: true)
        }
        if let why = ex.why, !why.isEmpty {
            Text(why).font(Typo.rounded(18, .regular)).foregroundStyle(Palette.ink)
                .lineSpacing(4).fixedSize(horizontal: false, vertical: true)
        }
        SourceThumb(cardId: ex.cardId)
        FlagQuestion(cardId: ex.cardId)
    }

    /// Ticks or clears a point. One that counts already but is not on screen yet is only shown.
    private func tick(_ i: Int) {
        guard i < marks.count else { return }
        if !marks[i] || ticked.contains(i) { marks[i].toggle() }
        ticked.insert(i)
    }

    private func showTicks() async {
        for i in marks.indices where marks[i] && !ticked.contains(i) {
            if !reduceMotion { try? await Task.sleep(for: .milliseconds(ticked.isEmpty ? 350 : 280)) }
            guard !Task.isCancelled else { return }
            if !reduceMotion { Haptics.tap() }
            withAnimation(Motion.quick) { _ = ticked.insert(i) }
        }
    }

    private func state(_ o: String) -> TileState {
        let chosen = answer == .choice(o)
        if locked { return o == ex.answer ? .correct : (chosen ? .wrong : .normal) }
        return chosen ? .selected : .normal
    }
}

/// "Not a good question": the learner takes a written question out for good (spec 54.6).
struct FlagQuestion: View {
    @EnvironmentObject var store: Store
    @Environment(\.questionDropped) private var dropped
    let cardId: String

    var body: some View {
        let card = store.library.cards.first { $0.id == cardId }
        if card?.bad == true {
            Text("We will not ask it again.").font(Typo.rounded(16, .semibold)).foregroundStyle(Palette.muted)
                .frame(minHeight: 44)
        } else if card?.by != nil {
            Button("Not a good question") {
                Haptics.tap()
                store.turnDown(cardId: cardId)
                dropped?(cardId)
            }
            .buttonStyle(QuietButton(color: Palette.muted))
        }
    }
}

/// Told when a question is turned down during a session, so it does not come back in it.
private struct QuestionDroppedKey: EnvironmentKey { static let defaultValue: ((String) -> Void)? = nil }
extension EnvironmentValues {
    var questionDropped: ((String) -> Void)? {
        get { self[QuestionDroppedKey.self] }
        set { self[QuestionDroppedKey.self] = newValue }
    }
}

/// How well an open answer without key points went: one control, one tap.
struct SelfGrade: View {
    var onGrade: (Grade) -> Void
    var body: some View {
        HStack(spacing: 4) {
            ForEach([("Forgot", Grade.again), ("Almost", .hard), ("Knew it", .good)], id: \.0) { title, grade in
                Button { onGrade(grade) } label: {
                    Text(title).font(Typo.bodyBold).foregroundStyle(Palette.ink)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(Capsule().fill(Palette.paper))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(4)
        .background(Capsule().fill(Palette.shelf))
    }
}
