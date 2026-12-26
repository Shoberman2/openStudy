import SwiftUI

/// End of a lesson, a review or the review of misses (specs 27 and 28): the moment, if any, how it went,
/// the XP typed from memory and the kind streak, one quiet line about tomorrow, one Continue.
struct CompletionView: View {
    let summary: SessionSummary
    let title: String
    var onContinue: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            // Centered when it fits; a long title or large text scrolls, with Continue kept in reach.
            GeometryReader { geo in
                ScrollView {
                    content
                        .padding(.horizontal, 20).padding(.vertical, 16)
                        .frame(maxWidth: .infinity, minHeight: geo.size.height)
                }
                .scrollBounceBehavior(.basedOnSize)
            }
            Button("Continue", action: onContinue)
                .buttonStyle(.chunky)
                .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 8)
        }
        .background(Palette.paper.ignoresSafeArea())
        // With a moment, its ring gives the one light tap (spec 28).
        .onAppear { if summary.celebration == nil { Haptics.success() } }
    }

    var content: some View {
        VStack(spacing: 26) {
            let words = summary.celebration.map(CelebrationEngine.words)
            VStack(spacing: 6) {
                if let c = summary.celebration, let words {
                    CelebrationRing(celebration: c, from: words.from, to: words.to).padding(.bottom, 14)
                }
                Text(words?.title ?? title)
                    .font(Typo.display).tracking(-0.6).foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                if let words {
                    Text(words.line).font(Typo.body).foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                } else if let level = summary.level {
                    Text("Level \(level) of 5").font(Typo.body).foregroundStyle(Palette.muted)
                }
            }
            // Plain figures, as on the web (spec 17.2, 42): a label over its value, no boxes or colored icons.
            // A drill that asked without choices leads with what came from memory (spec 54.6).
            if summary.asked > 0 { stat("From memory", "\(summary.fromMemory) of \(summary.asked)", size: 44).padding(.top, 8) }
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 16), GridItem(.flexible(), spacing: 16)], spacing: 24) {
                if summary.asked == 0 { stat("Accuracy", "\(Int((summary.accuracy * 100).rounded()))%") }
                stat("Time", timeText)
                if summary.asked == 0 { stat("From memory", "\(summary.xp) XP") }
                stat("Streak", days(summary.streak.current), flame: true)
            }
            .padding(.top, summary.asked > 0 ? 0 : 8)
            if summary.streak.current > 0 {
                Text(summary.streak.note)
                    .font(Typo.body).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
            if let pid = summary.askExamFor { ExamQuestion(projectId: pid).padding(.top, 8) }
        }
    }

    var timeText: String {
        let m = summary.seconds / 60, s = summary.seconds % 60
        return "\(m):\(String(format: "%02d", s))"
    }

    func days(_ n: Int) -> String { "\(n) \(n == 1 ? "day" : "days")" }

    func stat(_ label: String, _ value: String, flame: Bool = false, size: CGFloat = 28) -> some View {
        VStack(spacing: 4) {
            Text(label).font(Typo.rounded(16, .bold)).foregroundStyle(Palette.muted)
            HStack(spacing: 5) {
                if flame { Image(systemName: "flame.fill").font(.system(size: 22, weight: .bold)).foregroundStyle(Palette.yellowLip) }
                Text(value).font(Typo.rounded(size, .heavy)).monospacedDigit().foregroundStyle(Palette.ink)
                    .lineLimit(1).minimumScaleFactor(0.7)
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label), \(value)")
    }
}

/// "Got an exam for <set>?" after a first drill (spec 17.2, 42). Adding the date sets the set's exam date, which
/// the plan works back from; it can be changed here or on the set's screen. Continue skips it.
struct ExamQuestion: View {
    @EnvironmentObject var store: Store
    let projectId: String

    var body: some View {
        let project = store.library.project(projectId)
        VStack(alignment: .leading, spacing: 4) {
            Text("Got an exam for \(project?.title ?? "this set")?").font(Typo.bodyBold).foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("Add the date and your plan works back from it.").font(Typo.rounded(16, .regular)).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            Group {
                if let goal = project?.goalDate, !goal.isEmpty {
                    DatePicker("Exam date", selection: Binding(get: { DayKey.date(goal) ?? Date() }, set: { set(DayKey.of($0)) }),
                               in: tomorrow..., displayedComponents: .date)
                        .font(Typo.rounded(16, .bold)).foregroundStyle(Palette.ink)
                } else {
                    Button("Add exam date") { Haptics.tap(); set(DayKey.of(Calendar.current.date(byAdding: .day, value: 14, to: Date())!)) }
                        .buttonStyle(.chunky(.secondary, height: 48))
                }
            }
            .padding(.top, 10)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Palette.shelf))
    }

    var tomorrow: Date { Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: Date()))! }

    func set(_ day: String) {
        if let i = store.library.projects.firstIndex(where: { $0.id == projectId }) { store.library.projects[i].goalDate = day }
    }
}

/// The moment's ring (spec 28): it fills once from where it was, with a light tap. Green with a check for
/// a topic, yellow with a flame for a streak. With Reduce Motion it shows filled at once.
struct CelebrationRing: View {
    let celebration: Celebration
    let from: Double
    let to: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var value: Double?

    var isStreak: Bool { if case .streak = celebration { return true } else { return false } }

    var body: some View {
        let color = isStreak ? Palette.yellow : Palette.green
        ZStack {
            Circle().stroke(Palette.line, lineWidth: 10)
            Circle().trim(from: 0, to: value ?? (reduceMotion ? to : from))
                .stroke(color, style: StrokeStyle(lineWidth: 10, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Image(systemName: isStreak ? "flame.fill" : "checkmark")
                .font(.system(size: isStreak ? 44 : 46, weight: .heavy))
                .foregroundStyle(isStreak ? Palette.yellowLip : Palette.green)
        }
        .frame(width: 112, height: 112)
        .accessibilityHidden(true)
        .onAppear {
            Haptics.tap()
            guard !reduceMotion else { value = to; return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { withAnimation(.easeOut(duration: 0.9)) { value = to } }
        }
    }
}
