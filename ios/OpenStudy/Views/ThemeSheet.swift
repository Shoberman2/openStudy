import SwiftUI

// A written theme on its own (spec 54.6), what was looked up about it, and where it meets another book.

/// A theme: its idea, its explanation (covered once it has been studied, since reading it again is not
/// remembering it), the line from the page, More to Know, Where It Meets, and Start.
struct ThemeSheet: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    let lesson: Lesson
    @State private var uncovered = false
    @State private var lookingUp = false
    @State private var link: ShownLink?

    var body: some View {
        let covered = lesson.sessions > 0 && !uncovered
        let links = StudyEngine.links(store.library, lessonId: lesson.id)
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(lesson.title).font(Typo.rounded(28, .heavy)).foregroundStyle(Palette.ink)
                            .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                        if let idea = lesson.idea, !idea.isEmpty {
                            Text(idea).font(Typo.rounded(20, .semibold)).foregroundStyle(Palette.ink)
                                .lineSpacing(3).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    if covered {
                        Button("Show the explanation") { withAnimation(Motion.slide) { uncovered = true } }.buttonStyle(QuietButton())
                    } else {
                        ThemeText(lesson: lesson, showsIdea: false).transition(.opacity)
                    }
                    if !links.isEmpty {
                        VStack(alignment: .leading, spacing: 14) {
                            Text("Where It Meets").font(Typo.headline).foregroundStyle(Palette.ink)
                            ForEach(links) { l in
                                Button { link = l } label: { MeetRow(link: l, library: store.library, onlyOther: true) }.buttonStyle(.plain)
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 16) {
                        if let more = lesson.more, !more.isEmpty {
                            Text("More to Know").font(Typo.headline).foregroundStyle(Palette.ink)
                            ForEach(more.reversed()) { MoreRow(item: $0) }
                        }
                        Button("Look it up") { lookingUp = true }.buttonStyle(QuietButton())
                    }
                }
                .padding(.horizontal, 24).padding(.top, 32).padding(.bottom, 24)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !store.library.openTopics([lesson]).isEmpty {
                Button(lesson.sessions == 0 ? "Start" : lesson.level >= 5 ? "Practice again" : "Continue") {
                    dismiss()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { store.start(lesson: lesson) }
                }
                .buttonStyle(.chunky)
                .padding(.horizontal, 24).padding(.vertical, 12)
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Palette.paper)
        .sheet(isPresented: $lookingUp) { LookUpSheet(lessonId: lesson.id, words: LookUp.words(for: lesson, in: store.library)) }
        .sheet(item: $link) { l in LinkSheet(link: l) { dismiss() } }
        #if DEBUG
        .onAppear { if DebugLaunch.screen == "lookup" { lookingUp = true } }
        #endif
    }

}

/// One looked-up item: what it says and where it is from.
struct MoreRow: View {
    let item: MoreItem
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(item.title).font(Typo.bodyBold).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
            Text(item.text).font(Typo.rounded(17)).foregroundStyle(Palette.ink)
                .lineSpacing(3).lineLimit(open ? nil : 5).fixedSize(horizontal: false, vertical: true)
                .onTapGesture { withAnimation(Motion.quick) { open.toggle() } }
            SourceLink(title: item.source, url: item.url)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A source's name, opening its page in Safari.
struct SourceLink: View {
    let title: String
    let url: String
    var body: some View {
        if let u = URL(string: url), u.scheme == "https" {
            Link(title, destination: u).font(Typo.rounded(16, .bold)).foregroundStyle(Palette.blueText)
                .frame(minHeight: 44, alignment: .leading)
                .accessibilityHint("Opens in Safari")
        } else if !title.isEmpty {
            Text(title).font(Typo.rounded(16)).foregroundStyle(Palette.muted)
        }
    }
}

// MARK: - Where books meet

/// One connection: each idea with its book, and how they meet.
struct MeetRow: View {
    let link: ShownLink
    let library: Library
    /// On a theme's own sheet only the other side is named.
    var onlyOther = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !onlyOther { side(link.from) }
            side(link.to)
            Text(link.how).font(Typo.rounded(17)).foregroundStyle(Palette.ink).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.leading, 23)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }

    func side(_ lesson: Lesson) -> some View {
        let set = library.project(lesson.projectId)
        return HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 3, style: .continuous).fill((set?.color ?? .blue).fill).frame(width: 11).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(lesson.title).font(Typo.rounded(18, .heavy)).foregroundStyle(Palette.ink)
                Text(set?.title ?? "").font(Typo.rounded(16, .semibold)).foregroundStyle(Palette.muted)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// "Where Your Books Meet" on Home: the newest connections between two sets.
struct BooksMeetSection: View {
    @EnvironmentObject var store: Store
    @State private var link: ShownLink?
    @State private var all = false
    static let shown = 3

    var body: some View {
        let links = StudyEngine.links(store.library)
        if !links.isEmpty {
            VStack(alignment: .leading, spacing: 18) {
                Text("Where Your Books Meet").font(Typo.headline).foregroundStyle(Palette.ink)
                ForEach(all ? links : Array(links.prefix(Self.shown))) { l in
                    Button { store.library.log("link_opened"); link = l } label: { MeetRow(link: l, library: store.library) }.buttonStyle(.plain)
                }
                if links.count > Self.shown, !all {
                    Button("See all \(links.count)") { withAnimation(Motion.slide) { all = true } }.buttonStyle(QuietButton())
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .sheet(item: $link) { l in LinkSheet(link: l) }
            #if DEBUG
            .onAppear { if DebugLaunch.screen == "link" { link = links.first } }
            #endif
        }
    }
}

/// A connection on its own: how the two ideas meet, each idea in its book, and its question.
struct LinkSheet: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    let link: ShownLink
    /// Closes what is under this sheet too, before the question opens.
    var onStart: () -> Void = {}

    var body: some View {
        let card = store.library.cards.first { $0.linkId == link.id && $0.bad != true }
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 30) {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Where \(name(link.from)) Meets \(name(link.to))").font(Typo.rounded(28, .heavy)).foregroundStyle(Palette.ink)
                            .accessibilityAddTraits(.isHeader)
                        Text(link.how).font(Typo.rounded(19, .medium)).foregroundStyle(Palette.ink).lineSpacing(5)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    ForEach([link.from, link.to]) { side($0) }
                }
                .padding(.horizontal, 24).padding(.top, 36).padding(.bottom, 24)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let card {
                Button("Try the question") {
                    dismiss()
                    onStart()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { store.startQuestion(card, title: "Where Your Books Meet") }
                }
                .buttonStyle(.chunky)
                .padding(.horizontal, 24).padding(.vertical, 12)
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Palette.paper)
    }

    func name(_ lesson: Lesson) -> String { store.library.project(lesson.projectId)?.title ?? "One Book" }

    func side(_ lesson: Lesson) -> some View {
        let set = store.library.project(lesson.projectId)
        return HStack(alignment: .top, spacing: 14) {
            RoundedRectangle(cornerRadius: 4, style: .continuous).fill((set?.color ?? .blue).fill).frame(width: 12)
                .frame(minHeight: 60).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                Text(lesson.title).font(Typo.rounded(19, .heavy)).foregroundStyle(Palette.ink)
                Text(set?.title ?? "").font(Typo.rounded(16, .semibold)).foregroundStyle(Palette.muted)
                Text(lesson.idea ?? lesson.summary).font(Typo.rounded(17)).foregroundStyle(Palette.ink).lineSpacing(3).padding(.top, 3)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: - Look It Up

/// Searches Wikipedia, Open Library and Crossref for a theme's concept, or for the learner's own words
/// (spec 54.7). Nothing is sent before the button is pressed.
struct LookUpSheet: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    let lessonId: String
    @State var words: String
    @State private var results: [LookUp.Group: LookUpService.Answer] = [:]
    @State private var asked: String?
    @FocusState private var typing: Bool

    init(lessonId: String, words: String) {
        self.lessonId = lessonId
        _words = State(initialValue: words)
    }

    var body: some View {
        let added = Set(store.library.lessons.first { $0.id == lessonId }?.more?.map(\.url) ?? [])
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                HStack {
                    Text("Look It Up").font(Typo.rounded(28, .heavy)).foregroundStyle(Palette.ink).accessibilityAddTraits(.isHeader)
                    Spacer()
                    IconButton(systemName: "xmark", label: "Close") { dismiss() }
                }
                VStack(spacing: 12) {
                    TextField("A concept, a person or a book", text: $words)
                        .font(Typo.rounded(18, .semibold)).foregroundStyle(Palette.ink)
                        .submitLabel(.search).focused($typing).onSubmit(search)
                        .padding(.horizontal, 16).frame(minHeight: 54)
                        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Palette.shelf))
                        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(typing ? Palette.blue : .clear, lineWidth: 2))
                    Button("Look it up", action: search).buttonStyle(.chunky).disabled(LookUp.clean(words).isEmpty || LookUp.clean(words) == asked)
                }
                if asked != nil {
                    ForEach(LookUp.Group.allCases, id: \.self) { g in group(g, added: added) }
                }
            }
            .padding(24)
        }
        .scrollDismissesKeyboard(.interactively)
        .presentationDetents([.large])
        .presentationBackground(Palette.paper)
        #if DEBUG
        .onAppear { if DebugLaunch.screen == "lookup" { search() } }
        #endif
    }

    @ViewBuilder func group(_ g: LookUp.Group, added: Set<String>) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            Text(g.title).font(Typo.headline).foregroundStyle(Palette.ink)
            switch results[g] {
            case nil:
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Asking \(g.source)").font(Typo.rounded(16)).foregroundStyle(Palette.muted)
                }
            case .unavailable:
                Text("\(g.source) is not answering right now.").font(Typo.rounded(16)).foregroundStyle(Palette.muted)
            case .found(let items) where items.isEmpty:
                Text("Nothing found.").font(Typo.rounded(16)).foregroundStyle(Palette.muted)
            case .found(let items):
                ForEach(items) { f in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(f.title).font(Typo.bodyBold).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                        Text(f.text).font(Typo.rounded(17)).foregroundStyle(Palette.ink).lineSpacing(3)
                            .lineLimit(6).fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 24) {
                            if added.contains(f.url) {
                                Text("Added").font(Typo.rounded(17, .bold)).foregroundStyle(Palette.greenText).frame(minHeight: 44)
                            } else {
                                Button("Add to this theme") { Haptics.tap(); store.addLookedUp(f.item, to: lessonId) }.buttonStyle(QuietButton())
                            }
                            SourceLink(title: f.group.source, url: f.url)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .transition(.opacity)
    }

    func search() {
        let q = LookUp.clean(words)
        guard !q.isEmpty, q != asked else { return }
        typing = false
        Haptics.tap()
        withAnimation(Motion.slide) { asked = q; results = [:] }
        let set = store.library.lessons.first { $0.id == lessonId }.flatMap { store.library.project($0.projectId) }
        let author = set?.author, title = set?.title ?? ""
        Task {
            var found = 0
            await withTaskGroup(of: (LookUp.Group, LookUpService.Answer).self) { tasks in
                for g in LookUp.Group.allCases { tasks.addTask { (g, await LookUpService.search(g, q, author: author, title: title)) } }
                for await (g, a) in tasks {
                    guard asked == q else { return }
                    if case .found(let items) = a { found += items.count }
                    withAnimation(Motion.slide) { results[g] = a }
                }
            }
            if asked == q { store.library.log("lookup_searched", ["found": .number(Double(found))]) }
        }
    }
}
