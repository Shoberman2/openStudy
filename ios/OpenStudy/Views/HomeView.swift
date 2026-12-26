import SwiftUI

struct HomeView: View {
    @EnvironmentObject var store: Store
    @EnvironmentObject var importer: Importer
    @ObservedObject private var account = AccountController.shared
    @State private var practiceEmpty = false
    #if DEBUG
    @State private var signingIn = ["signin", "hadpassword"].contains(DebugLaunch.screen)
    #else
    @State private var signingIn = false
    #endif

    var body: some View {
        let lib = store.library
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                statsBar
                SignInPrompt { signingIn = true }
                if store.inboxCount > 0 { inboxRow }
                todayPlan
                streakLine
                if let (project, lesson) = lib.continueTarget() {
                    continueCard(project, lesson)
                    practiceButton
                } else {
                    emptyCard
                }
                BooksMeetSection().padding(.top, 14)
                shelf
                ConnectionsSection()
            }
            .padding(.horizontal, 20)
            .padding(.top, 4)
            // Room under the last row for Dewey's button.
            .padding(.bottom, lib.projects.isEmpty ? 30 : 96)
        }
        .debugScrolledToEnd("deweycard")
        .overlay(alignment: .bottomTrailing) {
            if !lib.projects.isEmpty {
                AskDeweyButton().padding(.trailing, 20).padding(.bottom, 12)
            }
        }
        .background(Palette.paper.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .onAppear { store.writeAhead(); PageWriter.shared.writeAhead() }
        // The sheet belongs to Home, not to the row that opens it: signing in takes the row away, and the sheet may
        // still have something to say.
        .sheet(isPresented: $signingIn) {
            SignInView(mode: .signIn, onDone: { signingIn = false }, onCancel: { signingIn = false })
        }
        .onChange(of: account.state.signedIn, initial: true) { _, signedIn in if signedIn, account.asksPasswordAgain() { signingIn = true } }
        .alert("Practice", isPresented: $practiceEmpty) { Button("OK", role: .cancel) {} } message: { Text(store.nextReviewText) }
    }

    // MARK: Top bar and the streak (spec 27: no XP counter and no goal ring on Home)

    var statsBar: some View {
        let lib = store.library
        return HStack(spacing: 12) {
            Spacer()
            Button { store.path.append(.settings) } label: {
                Image(systemName: "gearshape.fill").font(.system(size: 20, weight: .semibold)).foregroundStyle(Palette.muted)
                    .frame(width: 36, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Settings")
            Button { store.path.append(.profile) } label: {
                AvatarCircle(initial: ProfileInfo.avatarInitial(name: lib.profile.name, email: nil), size: 34)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Profile")
        }
        .frame(height: 52)
    }

    /// While there is a streak: how long it is, and whether today still needs a drill or yesterday can be
    /// repaired for free. The time is read again every minute, so it never shows yesterday's streak.
    var streakLine: some View {
        TimelineView(.everyMinute) { context in
            if let line = store.streak(now: context.date).homeLine {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: "flame.fill").font(.system(size: 17, weight: .bold)).foregroundStyle(Palette.yellowLip)
                    Text(line).font(Typo.bodyBold).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    var inboxRow: some View {
        Button { store.path.append(.sort) } label: {
            HStack(spacing: 12) {
                Image(systemName: "tray.full.fill").font(.system(size: 18, weight: .semibold)).foregroundStyle(Palette.blue)
                Text("New pages to sort").font(Typo.bodyBold).foregroundStyle(Palette.ink)
                Spacer()
                Text("\(store.inboxCount)")
                    .font(Typo.rounded(14, .heavy)).foregroundStyle(.white)
                    .padding(.horizontal, 9).frame(minWidth: 26, minHeight: 24)
                    .background(Capsule().fill(Palette.red))
                Image(systemName: "chevron.right").font(.system(size: 14, weight: .bold)).foregroundStyle(Palette.muted)
            }
        }
        .buttonStyle(TileStyle(minHeight: 54))
    }

    // MARK: Today's plan

    @ViewBuilder var todayPlan: some View {
        let plan = store.plan
        if let today = plan.today, !today.items.isEmpty {
            let items = Array(today.items.prefix(5))
            let left = today.items.filter { !$0.done }.reduce(0) { $0 + $1.minutes }
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Today's plan").font(Typo.headline).foregroundStyle(Palette.ink)
                    Spacer()
                    Button { store.path.append(.plan) } label: {
                        HStack(spacing: 3) { Text("Full plan"); Image(systemName: "chevron.right").font(.system(size: 12, weight: .bold)) }
                            .font(Typo.rounded(15, .bold))
                    }
                }
                Text(left < 0.5 ? "All done for today." : "About \(Int(left.rounded(.up))) min left")
                    .font(Typo.small).foregroundStyle(Palette.muted)
                    .padding(.bottom, 4)
                VStack(spacing: 0) {
                    ForEach(items) { item in
                        Button { if !item.done { store.startPlanItem(item) } } label: {
                            PlanRow(item: item, color: planColor(item)).padding(.vertical, 9).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(item.done)
                        if item.id != items.last?.id { Rectangle().fill(Palette.line).frame(height: 1).padding(.leading, 50) }
                    }
                }
                .padding(.horizontal, 14).padding(.vertical, 4)
                .background(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Palette.line, lineWidth: 2))
                if let f = plan.feasibility.first {
                    FeasibilityCard(f: f).padding(.top, 10)
                }
            }
        }
    }

    func planColor(_ item: PlanItem) -> Color {
        guard let p = store.project(item.projectId) else { return Palette.blue }
        return p.color == .yellow ? Palette.yellowLip : p.color.fill
    }

    // MARK: Continue

    func continueCard(_ project: Project, _ lesson: Lesson) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .center, spacing: 16) {
                PathNode(color: project.color, level: lesson.level, isQuotes: lesson.isQuotes, isCurrent: true)
                    .scaleEffect(0.78)
                    .frame(width: 78, height: 82)
                VStack(alignment: .leading, spacing: 4) {
                    Text(project.title).font(Typo.small).foregroundStyle(Palette.muted).lineLimit(1)
                    Text(lesson.title).font(Typo.title).foregroundStyle(Palette.ink).lineLimit(2).minimumScaleFactor(0.8)
                    Text(lesson.level == 0 ? "New lesson" : "Level \(lesson.level) of 5")
                        .font(Typo.rounded(14, .bold)).foregroundStyle(Palette.muted)
                }
                Spacer(minLength: 0)
            }
            Button("Continue") { store.start(lesson: lesson) }
                .buttonStyle(.chunky)
        }
        .padding(18)
        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Palette.shelf))
        .onTapGesture { store.path.append(.project(project.id)) }
    }

    var practiceButton: some View {
        let due = store.dueCount
        return Button {
            if !store.startPractice() { practiceEmpty = true }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "arrow.triangle.2.circlepath").font(.system(size: 17, weight: .bold))
                Text("Practice")
                Spacer()
                Text(due == 0 ? "Nothing due" : "\(due) due")
                    .font(Typo.rounded(15, .heavy))
                    .foregroundStyle(due == 0 ? Palette.muted : Palette.blue)
            }
        }
        .buttonStyle(.chunky(.secondary))
    }

    var emptyCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Add your first book").font(Typo.title).foregroundStyle(Palette.ink)
            Text("Import screenshots of book pages or paste excerpts from Notes. We sort them by book and build the lessons.")
                .font(Typo.body).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            Button("Find books in Photos") {
                store.showImport = true
                Task { await importer.findBooksInPhotos() }
            }
            .buttonStyle(.chunky).padding(.top, 6)
            Button("Add pages") { store.showImport = true }.buttonStyle(.chunky(.secondary))
            Button("Try a sample book") { store.addSample() }.buttonStyle(QuietButton()).frame(maxWidth: .infinity)
        }
        .padding(18)
        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Palette.shelf))
    }

    // MARK: Shelf

    /// Books, classes and courses, and everything else, each on its own shelf (spec 50). The add spine
    /// stays on the first shelf; an empty shelf says what it is for.
    var shelf: some View {
        let spots = Spots.group(store.library.projects)
        return VStack(alignment: .leading, spacing: 26) {
            ForEach(Array(spots.enumerated()), id: \.element.spot.type) { i, s in
                shelfRow(s.spot, s.projects, adds: i == 0)
            }
        }
        .padding(.top, 6)
    }

    func shelfRow(_ spot: Spots.Spot, _ projects: [Project], adds: Bool) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(spot.title).font(Typo.headline).foregroundStyle(Palette.ink)
                Spacer()
                if !projects.isEmpty { Text(spot.count(projects.count)).font(Typo.small).foregroundStyle(Palette.muted) }
            }
            if projects.isEmpty {
                Text(spot.empty).font(Typo.body).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
            if !projects.isEmpty || adds {
                shelfBoard(projects, adds: adds)
            }
        }
    }

    func shelfBoard(_ projects: [Project], adds: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .bottom, spacing: 10) {
                    let clusters = Self.clusters(projects)
                    if clusters.count >= 2 {
                        // Spec 9.7: one labeled cluster per category, side by side on the same board.
                        ForEach(clusters, id: \.name) { c in
                            VStack(alignment: .leading, spacing: 6) {
                                Text("\(c.name) (\(c.items.count))").font(Typo.rounded(13, .bold)).foregroundStyle(Palette.muted).lineLimit(1)
                                HStack(alignment: .bottom, spacing: 10) { spines(c.items) }
                            }
                            .padding(.trailing, 12)
                        }
                    } else {
                        spines(Array(projects.enumerated()).map { ($0.offset, $0.element) })
                    }
                    if adds {
                        Button { store.showImport = true } label: { AddSpine(badge: store.inboxCount) }
                            .buttonStyle(SpineButtonStyle())
                            .accessibilityLabel("Add notes")
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 10)
            }
            .padding(.horizontal, -20)
            // The plank.
            RoundedRectangle(cornerRadius: 4).fill(Palette.line).frame(height: 10).padding(.top, -2)
        }
    }
}

extension HomeView {
    /// Categories sorted by name, projects in creation order inside each.
    static func clusters(_ projects: [Project]) -> [(name: String, items: [(Int, Project)])] {
        var order: [String] = []
        var by: [String: (name: String, items: [(Int, Project)])] = [:]
        for (i, p) in projects.enumerated() {
            let name = (p.category ?? "").trimmingCharacters(in: .whitespaces).isEmpty ? "General" : p.category!.trimmingCharacters(in: .whitespaces)
            let k = name.lowercased()
            if by[k] == nil { order.append(k); by[k] = (name, []) }
            by[k]!.items.append((i, p))
        }
        return order.sorted().map { by[$0]! }
    }

    func spines(_ items: [(Int, Project)]) -> some View {
        ForEach(items, id: \.1.id) { i, p in
            Button { store.path.append(.project(p.id)) } label: {
                BookSpine(title: p.title, author: p.author, color: p.color, height: [220, 204, 214, 196, 210][i % 5])
            }
            .buttonStyle(SpineButtonStyle())
        }
    }
}

struct AddSpine: View {
    var badge: Int = 0
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Palette.line).offset(y: 4)
            RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Palette.paper)
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Palette.line, lineWidth: 2))
            Image(systemName: "plus").font(.system(size: 24, weight: .heavy)).foregroundStyle(Palette.muted)
        }
        .frame(width: 64, height: 190)
        .overlay(alignment: .topTrailing) {
            if badge > 0 {
                Text("\(badge)").font(Typo.rounded(13, .heavy)).foregroundStyle(.white)
                    .padding(.horizontal, 7).frame(minWidth: 24, minHeight: 24)
                    .background(Capsule().fill(Palette.red))
                    .offset(x: 8, y: -8)
            }
        }
        .padding(.bottom, 4)
    }
}

extension View {
    /// DEBUG `-screen deweycard` and `-screen assistants`: Home opens scrolled to the end, where Dewey is, or
    /// Profile, where the assistants are.
    @ViewBuilder func debugScrolledToEnd(_ screen: String) -> some View {
        #if DEBUG
        if DebugLaunch.screen == screen { defaultScrollAnchor(.bottom) } else { self }
        #else
        self
        #endif
    }
}

/// While signed out with pages of your own: they are nowhere else, and no assistant can reach them (spec 54.8).
struct SignInPrompt: View {
    @EnvironmentObject var store: Store
    @ObservedObject private var account = AccountController.shared
    var onSignIn: () -> Void

    var body: some View {
        if account.state.billingOn && (!account.state.signedIn || account.offerPassword) && store.library.hasOwnPages {
            Button(action: onSignIn) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Sign in to save your library").font(Typo.bodyBold).foregroundStyle(Palette.ink)
                        Text("Then your assistants can write lessons from your pages.").font(Typo.small).foregroundStyle(Palette.muted)
                    }
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.system(size: 14, weight: .bold)).foregroundStyle(Palette.muted)
                }
            }
            .buttonStyle(TileStyle(minHeight: 64))
        }
    }
}
