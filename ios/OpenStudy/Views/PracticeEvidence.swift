import SwiftUI

/// What a study set's studied ideas have proven (spec 36, the web's spec 26), per topic and per idea, with
/// dates. Only answers recorded on this iPhone since proof of recall began count: nothing is inferred from
/// levels, XP or accuracy.
struct PracticeEvidenceSheet: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) var dismiss
    let projectId: String

    /// Cards of this set studied since proof of recall began.
    static func studied(_ library: Library, _ log: ProofLog, projectId: String) -> [Card] {
        library.cards.filter { $0.projectId == projectId && log.exposures[$0.id] != nil }
    }

    /// The idea a card asks about, in a few words.
    static func idea(_ c: Card) -> String { c.term ?? c.concept ?? TextKit.truncate(c.statement, 70) }

    static func dateText(_ day: String) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm"
        guard let d = f.date(from: day + " 12:00") else { return day }
        return d.formatted(.dateTime.month(.abbreviated).day())
    }

    static func statusText(_ s: Mastery.ConceptStatus) -> String {
        if let d = s.connectedOn { return "\(Stage.connected.copy) \(dateText(d))" }
        if let d = s.appliedOn { return "\(Stage.applied.copy) \(dateText(d))" }
        if let d = s.rememberedOn { return "\(Stage.remembered.copy) \(dateText(d))" }
        let n = s.recallDays.count
        return n > 0 ? "From memory on \(n) day\(n == 1 ? "" : "s")" : "Not yet from memory"
    }

    var body: some View {
        let now = Date()
        let log = store.proofLog
        let grouped = Mastery.attemptsByCard(log, now: now)
        let studied = Self.studied(store.library, log, projectId: projectId)
        let topics = store.library.lessons(of: projectId)
            .map { l in (lesson: l, cards: studied.filter { $0.lessonId == l.id }) }
            .filter { !$0.cards.isEmpty }
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top) {
                    Text("Practice Evidence").font(Typo.title).foregroundStyle(Palette.ink)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 8)
                    IconButton(systemName: "xmark", label: "Close") { dismiss() }
                        .padding(.top, -10).padding(.trailing, -10)
                }
                Text("An idea is Remembered once you answer it correctly from memory, without help, on two later days when it is due, one of them a week or more after you first studied it.")
                    .font(Typo.body).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 6)
                ForEach(topics, id: \.lesson.id) { t in
                    let ev = Mastery.topicEvidence(lessonId: t.lesson.id, cards: t.cards, log: log, now: now)
                    VStack(alignment: .leading, spacing: 14) {
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(t.lesson.title).font(Typo.headline).foregroundStyle(Palette.ink).lineLimit(2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if let stage = ev.stage {
                                Text(stage.copy).font(Typo.bodyBold).foregroundStyle(Palette.greenText)
                            }
                        }
                        ForEach(t.cards) { c in
                            let s = Mastery.cardStatus(c, log: log, now: now, grouped: grouped)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(Self.idea(c)).font(Typo.body).foregroundStyle(Palette.ink)
                                    .fixedSize(horizontal: false, vertical: true)
                                Text(Self.statusText(s)).font(Typo.rounded(16, .semibold)).foregroundStyle(Palette.muted)
                                if s.reviewDue {
                                    Text("Review due").font(Typo.rounded(16, .bold)).foregroundStyle(Palette.ink)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityElement(children: .combine)
                        }
                    }
                    .padding(.top, 28)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("evidence-topic")
                }
                Text("This page shows what you remember, not whether you can use an idea somewhere new.")
                    .font(Typo.rounded(16, .bold)).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 32)
            }
            .padding(24)
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Palette.paper)
    }
}
