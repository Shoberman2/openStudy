import SwiftUI

/// Looked Up (specs 19, 43, 54.8): what you asked your assistants, or saved yourself, quizzed from the day
/// after until you know it.
struct LookedUpView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    @State private var search = ""
    @State private var adding = false
    @State private var deleting: Card?
    @State private var busy = false

    var body: some View {
        let facts = RememberInbox.facts(store.library)
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let shown = q.isEmpty ? facts : facts.filter { "\($0.question ?? "") \($0.answer ?? "")".lowercased().contains(q) }
        let due = facts.filter { SessionBuilder.isDue($0, now: Date()) }.count
        VStack(spacing: 0) {
            HStack {
                IconButton(systemName: "chevron.left", label: "Back") { dismiss() }
                Spacer()
                Button("Add") { adding = true }.buttonStyle(QuietButton()).padding(.trailing, 12).accessibilityLabel("Add a fact")
            }
            .padding(.horizontal, 8)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 22) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Looked Up").font(Typo.rounded(30, .heavy)).foregroundStyle(Palette.ink).accessibilityAddTraits(.isHeader)
                        Text(facts.isEmpty ? "What you ask your assistants is saved here, and you get quizzed on it." : "\(facts.count) saved, \(due) ready to review")
                            .font(Typo.rounded(17)).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                    }
                    if facts.count >= 8 {
                        TextField("Search what you looked up", text: $search)
                            .font(Typo.rounded(17, .semibold)).submitLabel(.search)
                            .padding(.horizontal, 16).frame(minHeight: 50)
                            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Palette.shelf))
                    }
                    ForEach(shown) { c in fact(c) }
                    if shown.isEmpty, !q.isEmpty {
                        Text("Nothing you looked up matches \u{201C}\(search.trimmingCharacters(in: .whitespaces))\u{201D}.").font(Typo.rounded(17)).foregroundStyle(Palette.muted)
                    }
                }
                .padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
            if !facts.isEmpty {
                Button("Quiz me") { store.startFacts() }.buttonStyle(.chunky).padding(.horizontal, 20).padding(.vertical, 12)
            }
        }
        .background(Palette.paper.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .sheet(isPresented: $adding) { AddFactSheet() }
        .confirmationDialog("Delete this fact?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { c in
            Button("Delete", role: .destructive) { Task { busy = true; await store.forget(factId: c.id); busy = false } }
        } message: { c in Text(c.question ?? "") }
        .disabled(busy)
    }

    func fact(_ c: Card) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                Text(c.question ?? c.statement).font(Typo.rounded(18, .bold)).foregroundStyle(Palette.ink)
                Text(c.answer ?? "").font(Typo.rounded(17)).foregroundStyle(Palette.muted).lineSpacing(3)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            Menu {
                if let s = c.attribution, let u = URL(string: s), u.scheme == "https" { Link(destination: u) { Label("Open the source", systemImage: "safari") } }
                Button(role: .destructive) { deleting = c } label: { Label("Delete", systemImage: "trash") }
            } label: {
                Image(systemName: "ellipsis").font(.system(size: 17, weight: .bold)).foregroundStyle(Palette.muted)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .padding(.top, -10).padding(.trailing, -10)
            .accessibilityLabel("More for \(c.question ?? "this fact")")
        }
    }
}

/// Saves one fact by hand (spec 19).
struct AddFactSheet: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    @State private var question = ""
    @State private var answer = ""
    @FocusState private var focus: Int?

    var body: some View {
        let ready = ![question, answer].contains { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        VStack(alignment: .leading, spacing: 20) {
            HStack {
                Text("Remember a Fact").font(Typo.title).foregroundStyle(Palette.ink)
                Spacer()
                IconButton(systemName: "xmark", label: "Close") { dismiss() }
            }
            field("What did you look up?", text: $question, at: 0)
            field("The answer", text: $answer, at: 1)
            Spacer(minLength: 0)
            Button("Remember") {
                store.remember(question: question, answer: answer)
                Haptics.success()
                dismiss()
            }
            .buttonStyle(.chunky).disabled(!ready)
        }
        .padding(24)
        .onAppear { focus = 0 }
        .presentationDetents([.medium, .large])
        .presentationBackground(Palette.paper)
    }

    func field(_ label: String, text: Binding<String>, at: Int) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(Typo.rounded(16, .semibold)).foregroundStyle(Palette.muted)
            TextField("", text: text, axis: .vertical)
                .font(Typo.rounded(18, .medium)).lineLimit(1...4).focused($focus, equals: at)
                .padding(.horizontal, 16).padding(.vertical, 14)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Palette.shelf))
                .accessibilityLabel(label)
        }
    }
}
