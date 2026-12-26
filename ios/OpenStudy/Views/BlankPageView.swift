import SwiftUI

/// The way in to a blank page, above the themes so it is met before they give anything away: it looks like
/// the page itself, waiting to be written on.
struct BlankPageRow: View {
    let title: String
    var onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            Text("What do you still remember from \(title)?")
                .font(Typo.rounded(18, .semibold)).foregroundStyle(Palette.muted)
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 18).padding(.vertical, 16)
                .frame(maxWidth: .infinity, minHeight: 80, alignment: .topLeading)
                .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Palette.shelf))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens a blank page to write or dictate on")
    }
}

/// Blank Page (spec 54.6): only the title and an empty page. The app marks the themes the answer brings back,
/// the learner corrects the marks, and what is missing becomes the next questions.
struct BlankPageView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    let projectId: String
    @State private var text = ""
    /// The themes brought back, once the page is done.
    @State private var got: Set<String>?
    @State private var confirmClose = false
    @FocusState private var typing: Bool

    var body: some View {
        let project = store.library.project(projectId)
        let themes = store.library.lessons(of: projectId).filter(\.isWritten)
        VStack(spacing: 0) {
            HStack {
                IconButton(systemName: "xmark", label: "Close") { if got == nil, !said.isEmpty { confirmClose = true } else { dismiss() } }
                Spacer()
            }
            .padding(.horizontal, 8).frame(height: 56)
            if let got { marked(themes, got) } else { page(project?.title ?? "") }
        }
        .background(Palette.paper.ignoresSafeArea())
        .confirmationDialog("Leave this page?", isPresented: $confirmClose, titleVisibility: .visible) {
            Button("Leave", role: .destructive) { dismiss() }
            Button("Keep writing", role: .cancel) {}
        } message: { Text("What you wrote is not kept.") }
        #if DEBUG
        .onAppear {
            if let t = DebugLaunch.value("-blankText") { text = t; if DebugLaunch.args.contains("-blankDone") { finish(themes) } }
        }
        #endif
    }

    var said: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    func page(_ title: String) -> some View {
        let themes = store.library.lessons(of: projectId).filter(\.isWritten)
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(Typo.rounded(28, .heavy)).foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                Text("Write down everything you still remember. Bits and pieces count.")
                    .font(Typo.rounded(17)).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 24)
            TextEditor(text: $text)
                .font(Typo.rounded(19, .medium)).foregroundStyle(Palette.ink).lineSpacing(5)
                .scrollContentBackground(.hidden)
                .focused($typing)
                .padding(.horizontal, 19).padding(.top, 14)
                .accessibilityLabel("Your page")
            Button("See what came back") { finish(themes) }
                .buttonStyle(.chunky).disabled(said.isEmpty)
                .padding(.horizontal, 24).padding(.vertical, 12)
        }
        .onAppear { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { if got == nil { typing = true } } }
    }

    func finish(_ themes: [Lesson]) {
        typing = false
        let ids = Set(StudyEngine.recalledThemes(store.library, projectId: projectId, text: said))
        store.library.log("blank_page_done", ["themes": .number(Double(themes.count)), "recalled": .number(Double(ids.count))])
        withAnimation(Motion.slide) { got = [] }
        // One after another, so each one that came back is seen.
        for (i, id) in themes.map(\.id).filter(ids.contains).enumerated() {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4 + Double(i) * 0.25) {
                guard got != nil else { return }
                Haptics.tap()
                withAnimation(Motion.quick) { _ = got?.insert(id) }
            }
        }
    }

    func marked(_ themes: [Lesson], _ got: Set<String>) -> some View {
        let missing = themes.filter { !got.contains($0.id) }
        return VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("\(got.count) of \(themes.count) \(themes.count == 1 ? "Idea" : "Ideas") Came Back")
                            .font(Typo.rounded(28, .heavy)).foregroundStyle(Palette.ink)
                            .contentTransition(.numericText())
                            .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                        Text("Tap one to correct it.").font(Typo.rounded(17)).foregroundStyle(Palette.muted)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(themes) { l in
                            let on = got.contains(l.id)
                            Button {
                                Haptics.tap()
                                withAnimation(Motion.quick) { if on { self.got?.remove(l.id) } else { self.got?.insert(l.id) } }
                            } label: {
                                HStack(alignment: .top, spacing: 14) {
                                    Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                        .font(.system(size: 24, weight: .semibold)).foregroundStyle(on ? Palette.green : Palette.lineStrong)
                                        .contentTransition(.symbolEffect(.replace))
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(l.title).font(Typo.rounded(18, .heavy)).foregroundStyle(Palette.ink)
                                        // The idea is shown for what came back; the rest is asked first.
                                        if on, let idea = l.idea { Text(idea).font(Typo.rounded(16)).foregroundStyle(Palette.muted).lineSpacing(2) }
                                    }
                                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                                    Spacer(minLength: 0)
                                }
                                .padding(.vertical, 11).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                }
                .padding(.horizontal, 24).padding(.bottom, 20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Button(missing.isEmpty ? "Done" : "Bring back the rest") {
                dismiss()
                guard !missing.isEmpty else { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { store.startOpenQuestions(missing.map(\.id), projectId: projectId) }
            }
            .buttonStyle(.chunky)
            .padding(.horizontal, 24).padding(.vertical, 12)
        }
    }
}
