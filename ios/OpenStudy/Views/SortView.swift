import SwiftUI

struct SortView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    @State private var groups: [SuggestedGroup] = []
    @State private var smartBusy = false
    @State private var viewing: Page?
    @State private var organizing: (index: Int, total: Int, title: String)?

    var body: some View {
        let inbox = store.library.inbox
        VStack(spacing: 0) {
            HStack {
                IconButton(systemName: "chevron.left", label: "Back") { dismiss() }
                Spacer()
                if store.smartClient != nil {
                    Button {
                        Task { await smartSort() }
                    } label: {
                        HStack(spacing: 6) {
                            if smartBusy { ProgressView().controlSize(.small) } else { Image(systemName: "sparkle") }
                            Text("Smart organize")
                        }
                        .font(Typo.rounded(15, .bold))
                    }
                    .disabled(smartBusy || !store.smartOn)
                    .padding(.trailing, 12)
                }
            }
            .padding(.horizontal, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Sort new pages").font(Typo.title).foregroundStyle(Palette.ink)
                        if !inbox.isEmpty {
                            Text(Grouper.detectionSummary(groups)).font(Typo.bodyBold).foregroundStyle(Palette.ink)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Text(inbox.isEmpty ? "Everything is sorted." : "\(inbox.count) \(inbox.count == 1 ? "page" : "pages") in \(groups.count) suggested \(groups.count == 1 ? "project" : "projects"). Fix titles and types, then create each one.")
                            .font(Typo.body).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    let bulk = Store.bulkGroups(groups)
                    if let o = organizing {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(o.total == 1 ? "Making your lesson from \(o.title)" : "Building \(o.index) of \(o.total): \(o.title)").font(Typo.headline).foregroundStyle(Palette.ink).lineLimit(2)
                            ProgressBar(value: Double(o.index - 1) / Double(max(1, o.total)))
                        }
                        .padding(16)
                        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Palette.shelf))
                    } else if bulk.count >= 2 {
                        let k = Set(bulk.compactMap { $0.category?.lowercased() }).count
                        VStack(alignment: .leading, spacing: 10) {
                            Button("Create all \(bulk.count) projects") { if store.plusAllowed(from: "create_all", then: { Task { await createAll() } }) { Task { await createAll() } } }
                                .buttonStyle(.chunky)
                            Text("Books, classes and topics, sorted into \(k) \(k == 1 ? "category" : "categories").")
                                .font(Typo.small).foregroundStyle(Palette.muted)
                        }
                    }
                    ForEach($groups) { $group in
                        GroupCard(group: $group, allGroups: groups,
                                  onCreate: { if store.plusAllowed(from: "create_project", then: { create(group) }) { create(group) } },
                                  onMove: { pageId, target in move(pageId, to: target) },
                                  onView: { viewing = $0 })
                    }
                    if inbox.isEmpty {
                        Button("Back to the shelf") { dismiss() }.buttonStyle(.chunky(.secondary))
                    }
                }
                .padding(20)
            }
        }
        .background(Palette.paper.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .disabled(organizing != nil)
        .onAppear {
            sync()
            #if DEBUG
            if DebugLaunch.value("-autocreate") != nil { DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { if let g = groups.first { create(g) } } }
            #endif
        }
        .onChange(of: store.library.inbox.map(\.id)) { _, _ in sync() }
        .onChange(of: groups) { _, _ in persist() }
        .sheet(item: $viewing) { PageDetail(page: $0) }
    }

    func sync() {
        let inboxIds = Set(store.library.inbox.map(\.id))
        for i in groups.indices { groups[i].pageIds.removeAll { !inboxIds.contains($0) } }
        groups.removeAll { $0.pageIds.isEmpty }
        let known = Set(groups.flatMap(\.pageIds))
        let fresh = store.library.inbox.filter { !known.contains($0.id) }
        guard !fresh.isEmpty else { return }
        let found = Grouper.group(fresh)
        // What people sort their pages into, as counts and categories only (spec 12.3).
        store.library.log("sort_done", Usage.sortProps(found.map { ($0.type, $0.category, $0.pageIds.count) }))
        for g in found {
            if let i = groups.firstIndex(where: { $0.title.lowercased() == g.title.lowercased() }) { groups[i].pageIds += g.pageIds }
            else { groups.append(g) }
        }
        // Keep Unsorted last.
        groups.sort { ($0.title == Grouper.unsorted ? 1 : 0) < ($1.title == Grouper.unsorted ? 1 : 0) }
    }

    /// Writes Sort edits (renames, author, moves) onto the pages so they survive a relaunch,
    /// because grouping prefers suggestedTitle (same as the web app).
    func persist() {
        var lib = store.library
        var changed = false
        for g in groups {
            let unsorted = g.title == Grouper.unsorted
            let trimmed = g.title.trimmingCharacters(in: .whitespaces)
            let title = unsorted || trimmed.isEmpty ? nil : trimmed
            let author = unsorted ? nil : g.author
            for id in g.pageIds {
                guard let i = lib.pages.firstIndex(where: { $0.id == id }) else { continue }
                if lib.pages[i].suggestedTitle != title || lib.pages[i].suggestedAuthor != author {
                    lib.pages[i].suggestedTitle = title
                    lib.pages[i].suggestedAuthor = author
                    changed = true
                }
            }
        }
        if changed { store.library = lib }
    }

    func move(_ pageId: String, to target: String?) {
        for i in groups.indices { groups[i].pageIds.removeAll { $0 == pageId } }
        if let target, let i = groups.firstIndex(where: { $0.id == target }) {
            groups[i].pageIds.append(pageId)
        } else if target == nil {
            store.discardPages([pageId])
        } else {
            groups.append(SuggestedGroup(id: target!, title: "New book", pageIds: [pageId]))
        }
        groups.removeAll { $0.pageIds.isEmpty }
    }

    /// Makes the set and gives the lesson: nothing is asked first (spec 54.6). It opens at once when nothing else
    /// waits to be sorted.
    func create(_ g: SuggestedGroup) {
        guard organizing == nil else { return }
        organizing = (1, 1, g.title.trimmingCharacters(in: .whitespaces))
        Task {
            let p = await store.createSet(from: g)
            organizing = nil
            if store.library.lessons(of: p.id).isEmpty, !PageWriter.shared.writes(p.id) { store.toast = "Not enough text to build lessons yet" }
            if store.library.inbox.isEmpty || DebugLaunchFlag.opensNewSet { store.path = [.project(p.id)] } else { store.toast = "\(p.title) is ready" }
        }
    }

    /// Spec 9.6: builds every group but Unsorted and Loose notes, then goes Home.
    func createAll() async {
        let todo = Store.bulkGroups(groups)
        organizing = (1, todo.count, todo.first?.title ?? "")
        await store.organizeAll(groups) { i, title in organizing = (i, todo.count, title) }
        organizing = nil
        store.path = []
        store.toast = "Your shelf is ready"
    }

    func smartSort() async {
        guard let client = store.smartClient else { return }
        smartBusy = true
        defer { smartBusy = false }
        // Word pages never go to the server: they always group offline (spec 10.10).
        // Sets named by a folder or album keep their pages (spec 47): they group offline too.
        let inbox = store.library.inbox
        let wordPages = inbox.filter { !($0.words ?? []).isEmpty }
        let named = inbox.filter { ($0.words ?? []).isEmpty && $0.setFrom != nil }
        let rest = inbox.filter { ($0.words ?? []).isEmpty && $0.setFrom == nil }
        let offline = (wordPages.isEmpty ? [] : Grouper.group(wordPages)) + (named.isEmpty ? [] : Grouper.group(named))
        if rest.isEmpty { withAnimation(Motion.quick) { groups = offline }; return }
        if let result = await client.sort(rest) { withAnimation(Motion.quick) { groups = offline + result } }
        else { store.toast = "Smart organize is off, using offline sorting" }
    }
}

struct GroupCard: View {
    @EnvironmentObject var store: Store
    @Binding var group: SuggestedGroup
    let allGroups: [SuggestedGroup]
    var onCreate: () -> Void
    var onMove: (String, String?) -> Void
    var onView: (Page) -> Void

    var body: some View {
        let pages = group.pageIds.compactMap { id in store.library.pages.first { $0.id == id } }
        let match = store.matchingProject(title: group.title, author: group.author, named: pages.contains { $0.setFrom != nil })
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                TextField("Book title", text: $group.title)
                    .font(Typo.headline).foregroundStyle(Palette.ink)
                    .submitLabel(.done)
                TextField(group.type == "class" ? "Teacher or term (optional)" : "Author (optional)", text: Binding(get: { group.author ?? "" }, set: { group.author = $0.isEmpty ? nil : $0 }))
                    .font(Typo.rounded(15, .medium)).foregroundStyle(Palette.muted)
                    .submitLabel(.done)
            }
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 12).fill(Palette.shelf))

            CategoryField(category: Binding(get: { group.category ?? "" }, set: { group.category = $0.isEmpty ? nil : $0 }),
                          suggestions: store.categorySuggestions)

            HStack(spacing: 8) {
                ForEach([("book", "Book", "book.closed"), ("class", "Class", "graduationcap"), ("other", "Other", "square.stack")], id: \.0) { t in
                    Button { group.type = t.0 } label: { Label(t.1, systemImage: t.2).font(Typo.rounded(14, .bold)) }
                        .buttonStyle(ChipStyle(state: group.type == t.0 ? .selected : .normal))
                        .accessibilityAddTraits(group.type == t.0 ? .isSelected : [])
                }
            }
            Text(summary(pages)).font(Typo.small).foregroundStyle(Palette.muted)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(pages) { p in
                        PageThumb(page: p)
                            .onTapGesture { onView(p) }
                            .contextMenu {
                                ForEach(allGroups.filter { $0.id != group.id }) { g in
                                    Button { onMove(p.id, g.id) } label: { Label("Move to \(g.title)", systemImage: "arrow.right") }
                                }
                                Button { onMove(p.id, IDGen.make()) } label: { Label("Move to a new book", systemImage: "plus") }
                                Button(role: .destructive) { onMove(p.id, nil) } label: { Label("Discard page", systemImage: "trash") }
                            }
                    }
                }
                .padding(.vertical, 2)
            }
            Text("Long press a page to move or discard it.").font(Typo.rounded(13, .medium)).foregroundStyle(Palette.muted)

            if let match {
                Button("Add all to \(match.title)") { store.addPages(group.pageIds, toProject: match.id) }
                    .buttonStyle(.chunky)
                Button("Create a separate project", action: onCreate).buttonStyle(.chunky(.secondary))
            } else {
                Button(group.type == "class" ? "Create class" : group.type == "book" ? "Create book" : "Create project", action: onCreate)
                    .buttonStyle(.chunky)
                    .disabled(group.title.trimmingCharacters(in: .whitespaces).isEmpty || group.title == Grouper.unsorted && pages.isEmpty)
                HStack(spacing: 10) {
                    if !store.library.pageSets.isEmpty {
                        Menu {
                            ForEach(store.library.pageSets) { p in
                                Button(p.title) { store.addPages(group.pageIds, toProject: p.id) }
                            }
                        } label: {
                            Text("Merge into a project").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.chunky(.secondary))
                    }
                    if group.title == Grouper.unsorted {
                        Button("Discard all") { store.discardPages(group.pageIds) }.buttonStyle(.chunky(.secondary))
                    }
                }
            }
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Palette.paper))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Palette.line, lineWidth: 2))
    }
}

extension GroupCard {
    func summary(_ pages: [Page]) -> String {
        if !pages.isEmpty, pages.allSatisfy({ !($0.words ?? []).isEmpty }) {
            let n = Set(pages.flatMap { $0.words ?? [] }.map { $0.term.lowercased() }).count
            return "\(n) \(n == 1 ? "word" : "words")"
        }
        let p = "\(pages.count) \(pages.count == 1 ? "page" : "pages")"
        if !pages.isEmpty, pages.allSatisfy({ $0.noteId != nil }) {
            let notes = Set(pages.compactMap(\.noteId)).count
            return notes > 1 ? "\(p) from \(notes) notes" : p
        }
        let files = Set(pages.compactMap(\.sourceName)).count
        return files > 1 ? "\(p) from \(files) files" : p
    }
}

/// Editable category with suggestions from the shelf (spec 9.6, 9.7).
struct CategoryField: View {
    @Binding var category: String
    var suggestions: [String]
    var onCommit: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "tag").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.muted)
            TextField("Category", text: $category)
                .font(Typo.rounded(15, .bold)).foregroundStyle(Palette.ink)
                .submitLabel(.done)
                .onSubmit { onCommit?() }
            Menu {
                ForEach(suggestions, id: \.self) { c in Button(c) { category = c; onCommit?() } }
            } label: {
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 14, weight: .bold)).foregroundStyle(Palette.blue)
                    .frame(width: 32, height: 32)
            }
            .accessibilityLabel("Pick a category")
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.line, lineWidth: 2))
    }
}

struct PageThumb: View {
    @EnvironmentObject var store: Store
    let page: Page
    var body: some View {
        Group {
            if let img = store.image(for: page) {
                Image(uiImage: img).resizable().scaledToFill()
            } else {
                Text(page.text)
                    .font(Typo.serif(11))
                    .foregroundStyle(Palette.ink)
                    .lineSpacing(1)
                    .padding(9)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .background(Color(uiColor: .dynamic(0xFBF8F1, 0x1E1D1A)))
            }
        }
        .frame(width: 96, height: 150)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Palette.line, lineWidth: 2))
        .overlay(alignment: .bottomTrailing) {
            if let n = page.pageNumber {
                Text("p. \(n)").font(Typo.rounded(11, .bold)).foregroundStyle(Palette.ink)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Capsule().fill(Palette.paper))
                    .padding(5)
            }
        }
        .accessibilityLabel(String(page.text.prefix(80)))
    }
}

/// DEBUG `-autocreate full`: the new set opens even when other pages wait on Sort.
enum DebugLaunchFlag {
    static var opensNewSet: Bool {
        #if DEBUG
        return DebugLaunch.value("-autocreate") == "full"
        #else
        return false
        #endif
    }
}
