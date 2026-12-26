import SwiftUI

/// The path (spec 28, 39, 54): each topic on a rail in path order, with a ring that fills a fifth per level
/// and a green check once the topic is begun. The next topic shows a blue dot. A written theme shows its idea
/// as a sentence and where it meets another book. Every topic opens. Used on the Project screen and, not
/// tappable, behind the Welcome screen.
struct LessonPath: View {
    let library: Library
    let project: Project
    var interactive = true
    /// While this iPhone writes from the pages: what the app's own rules built from them, and nobody has begun, is
    /// about to give way and is left out.
    var writing = false
    var onTap: (Lesson) -> Void = { _ in }

    static let pad: CGFloat = 12
    static let ring: CGFloat = 44

    var body: some View {
        let lessons = library.lessons(of: project.id).filter { !writing || $0.isWritten || $0.isQuotes || $0.sessions > 0 }
        let next = library.currentLesson(of: project.id)
        let meets = interactive ? meeting(lessons) : [:]
        VStack(spacing: 0) {
            ForEach(Array(lessons.enumerated()), id: \.element.id) { i, lesson in
                Button { onTap(lesson) } label: {
                    PathRow(lesson: lesson, isNext: lesson.id == next?.id, meets: meets[lesson.id])
                }
                .buttonStyle(PathRowStyle())
                .disabled(!interactive)
                .background(alignment: .topLeading) {
                    if i < lessons.count - 1 { rail(begun: lesson.level > 0) }
                }
                .accessibilityLabel("\(lesson.title), level \(lesson.level) of 5" + (lesson.isWritten ? ". \(lesson.idea ?? "")" : ""))
                .accessibilityValue([lesson.id == next?.id ? "Next up" : nil, meets[lesson.id]].compactMap { $0 }.joined(separator: ". "))
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 12)
    }

    /// "Meets Moral Foundations in The Righteous Mind", for the themes with a connection: its newest one.
    func meeting(_ lessons: [Lesson]) -> [String: String] {
        var out: [String: String] = [:]
        let own = Set(lessons.map(\.id))
        for l in StudyEngine.links(library) {
            for (mine, other) in [(l.from, l.to), (l.to, l.from)] where own.contains(mine.id) && out[mine.id] == nil {
                if let set = library.project(other.projectId) { out[mine.id] = "Meets \(other.title) in \(set.title)" }
            }
        }
        return out
    }

    /// From under this topic's ring to the top of the next one: green below a begun topic, grey otherwise.
    func rail(begun: Bool) -> some View {
        GeometryReader { geo in
            Capsule()
                .fill(begun ? Palette.green : Palette.line)
                .frame(width: 3, height: max(0, geo.size.height - Self.ring))
                .offset(x: 12 + Self.ring / 2 - 1.5, y: Self.pad + Self.ring)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// One topic on the path: its ring, its title, and what it says; a written theme's idea is never cut off.
struct PathRow: View {
    let lesson: Lesson
    let isNext: Bool
    var meets: String?

    var body: some View {
        HStack(alignment: .top, spacing: 16) {
            TopicRing(level: lesson.level, isNext: isNext)
            VStack(alignment: .leading, spacing: 3) {
                Text(lesson.title)
                    .font(Typo.rounded(18, .heavy))
                    .foregroundStyle(Palette.ink)
                    .lineLimit(lesson.isWritten ? nil : 1)
                if lesson.isWritten {
                    if let idea = lesson.idea, !idea.isEmpty {
                        Text(idea).font(Typo.rounded(16)).foregroundStyle(Palette.muted).lineSpacing(2)
                    }
                    if let meets {
                        Text(meets).font(Typo.rounded(16, .semibold)).foregroundStyle(Palette.blueText).padding(.top, 1)
                    }
                } else if isNext {
                    Text("Next up").font(Typo.rounded(16, .bold)).foregroundStyle(Palette.blueText)
                } else if lesson.level > 0 {
                    Text(lesson.level >= 5 ? "Mastered" : "Level \(lesson.level) of 5")
                        .font(Typo.rounded(16, .bold)).monospacedDigit().foregroundStyle(Palette.muted)
                } else if !lesson.summary.isEmpty {
                    Text(lesson.summary).font(Typo.rounded(16)).foregroundStyle(Palette.muted).lineLimit(1)
                }
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(minHeight: LessonPath.ring, alignment: .leading)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, LessonPath.pad)
        .contentShape(Rectangle())
    }
}

/// A topic's ring on the path (spec 28, 39): a green arc a fifth per level on the rail's grey, a check once
/// begun, a blue dot on the next topic.
struct TopicRing: View {
    let level: Int
    let isNext: Bool

    var body: some View {
        let value = Double(min(max(level, 0), 5)) / 5
        ZStack {
            Circle().stroke(Palette.line, lineWidth: 5)
            if value > 0 {
                Circle().trim(from: 0, to: value)
                    .stroke(Palette.green, style: StrokeStyle(lineWidth: 5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            if level > 0 {
                Image(systemName: "checkmark").font(.system(size: 18, weight: .heavy)).foregroundStyle(Palette.green)
            } else if isNext {
                Circle().fill(Palette.blue).frame(width: 14, height: 14)
            }
        }
        .padding(2.5)
        .frame(width: LessonPath.ring, height: LessonPath.ring)
        .accessibilityHidden(true)
    }
}

/// A quiet fill while a path row is pressed.
struct PathRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(configuration.isPressed ? Palette.shelf : .clear))
    }
}

struct LessonSheet: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    let lessonId: String

    var body: some View {
        let lib = store.library
        if let lesson = lib.lessons.first(where: { $0.id == lessonId }), lesson.isWritten {
            ThemeSheet(lesson: lesson)
        } else if let lesson = lib.lessons.first(where: { $0.id == lessonId }), let project = lib.project(lesson.projectId) {
            let count = lib.cards(of: lesson.id).count
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 12) {
                    LevelRing(level: lesson.level, diameter: 44, lineWidth: 5)
                        .overlay(Text("\(lesson.level)").font(Typo.rounded(16, .heavy)).foregroundStyle(Palette.ink))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(lesson.title).font(Typo.title).foregroundStyle(Palette.ink)
                        Text(lesson.isQuotes ? "\(count) quotes, level \(lesson.level) of 5" : "\(count) cards, level \(lesson.level) of 5")
                            .font(Typo.small).foregroundStyle(Palette.muted)
                    }
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        Text(lesson.summary)
                            .font(Typo.serif(18))
                            .foregroundStyle(Palette.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        LessonCardList(cards: lib.cards(of: lesson.id))
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Button(lesson.level == 0 ? "Start" : lesson.level >= 5 ? "Practice again" : "Start level \(lesson.level + 1)") {
                    dismiss()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { store.start(lesson: lesson) }
                }
                .buttonStyle(.chunky(.custom(fill: project.color.fill, lip: project.color.lip, text: project.color.text)))
            }
            .padding(24)
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationBackground(Palette.paper)
        } else {
            // What an assistant wrote took its place while it was open: the set shows that now.
            Color.clear.onAppear { dismiss() }
        }
    }
}

/// The lesson's cards with the page image they came from (spec 11.1). Max 20 rows.
struct LessonCardList: View {
    @EnvironmentObject var store: Store
    let cards: [Card]
    static let maxRows = 20
    @State private var viewing: ViewedImage?

    var body: some View {
        if !cards.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                SectionLabel(text: "In this lesson")
                ForEach(cards.prefix(Self.maxRows)) { c in
                    HStack(alignment: .top, spacing: 10) {
                        if let pid = c.pageId, let page = store.library.pages.first(where: { $0.id == pid }), let img = store.image(for: page) {
                            Button { viewing = ViewedImage(image: img) } label: {
                                Image(uiImage: img).resizable().scaledToFill()
                                    .frame(width: 36, height: 48).clipped()
                                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Palette.line, lineWidth: 2))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Open the page image")
                        }
                        Text(rowText(c))
                            .font(c.isQuote ? Typo.serif(16) : Typo.rounded(15, .semibold))
                            .foregroundStyle(Palette.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                    .padding(10)
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 2))
                }
                if cards.count > Self.maxRows {
                    Text("And \(cards.count - Self.maxRows) more.").font(Typo.small).foregroundStyle(Palette.muted)
                }
            }
            .fullScreenCover(item: $viewing) { ImageViewer(image: $0.image) }
        }
    }

    func rowText(_ c: Card) -> String {
        if c.isPicture { return "Picture. " + TextKit.truncate(c.statement, 140) }
        if c.isDefinition { return "\(c.term!): " + TextKit.truncate(c.definition!, 140) }
        return TextKit.truncate(c.statement, 140)
    }
}
