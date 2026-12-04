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
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                stat("Accuracy", "\(Int((summary.accuracy * 100).rounded()))%", Palette.greenText, "target")
                stat("Time", timeText, Palette.blue, "clock")
                stat("From memory", "\(summary.xp) XP", Palette.ink, "bolt.fill")
                stat("Streak", days(summary.streak.current), Palette.yellowLip, "flame.fill")
            }
            if summary.streak.current > 0 {
                Text(summary.streak.note)
                    .font(Typo.body).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    var timeText: String {
        let m = summary.seconds / 60, s = summary.seconds % 60
        return "\(m):\(String(format: "%02d", s))"
    }

    func days(_ n: Int) -> String { "\(n) \(n == 1 ? "day" : "days")" }

    func stat(_ label: String, _ value: String, _ color: Color, _ icon: String) -> some View {
        VStack(spacing: 6) {
            Text(label).font(Typo.rounded(16, .bold)).foregroundStyle(Palette.muted)
            HStack(spacing: 5) {
                Image(systemName: icon).font(.system(size: 17, weight: .bold))
                Text(value).font(Typo.rounded(22, .heavy)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
            }
            .foregroundStyle(color)
        }
        .frame(maxWidth: .infinity, minHeight: 84)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.line, lineWidth: 2))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label), \(value)")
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
