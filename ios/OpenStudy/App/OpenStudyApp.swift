import SwiftUI
import Combine

@main
struct OpenStudyApp: App {
    @StateObject private var store: Store
    @StateObject private var importer = Importer()
    @AppStorage(Appearance.key) private var theme = "light"

    init() {
        #if DEBUG
        let s = DebugLaunch.makeStore()
        #else
        let s = Store()
        #endif
        _store = StateObject(wrappedValue: s)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .environmentObject(importer)
                .tint(Palette.blue)
                .preferredColorScheme(theme == "dark" ? .dark : .light)
                .onChange(of: theme) { _, t in Appearance.apply(t) }
                .onAppear {
                    Appearance.apply(theme)
                    importer.store = store
                    #if DEBUG
                    DebugLaunch.apply(store: store, importer: importer)
                    #endif
                    EventUploader.shared.start(store: store)
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
                    store.saveNow()
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
                    EventUploader.shared.flushInBackground()
                }
        }
    }
}

struct RootView: View {
    @EnvironmentObject var store: Store
    @EnvironmentObject var importer: Importer
    @Environment(\.scenePhase) private var scenePhase
    @State private var showOnboarding = false

    var body: some View {
        Group {
            if store.library.profile.onboarded {
                NavigationStack(path: $store.path) {
                    HomeView()
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case .project(let id): ProjectView(projectId: id)
                            case .sort: SortView()
                            case .settings: SettingsView()
                            case .plan: PlanView()
                            case .profile: ProfileView()
                            }
                        }
                }
                .transition(.opacity)
            } else if showOnboarding {
                OnboardingView(onBack: { withAnimation(Motion.slide) { showOnboarding = false } })
                    .transition(.move(edge: .trailing))
            } else {
                WelcomeView(onStart: { withAnimation(Motion.slide) { showOnboarding = true } })
                    .transition(.opacity)
            }
        }
        .background(Palette.paper.ignoresSafeArea())
        .fullScreenCover(item: $store.session) { launch in
            SessionView(launch: launch)
        }
        .sheet(isPresented: $store.showImport) {
            ImportSheet()
        }
        .fullScreenCover(item: $store.paywall) { req in
            PaywallView(from: req.from, isCurrent: { store.paywall?.id == req.id }, onUnlocked: {
                // Only the paywall still showing may carry on, and only once: a late answer after Close,
                // or a second tap's answer, finds it gone and does nothing.
                guard store.paywall?.id == req.id else { return }
                store.paywall = nil
                // Carry on with what was asked for, once the cover has gone.
                if let then = req.then { Task { @MainActor in try? await Task.sleep(for: .milliseconds(400)); then() } }
            }, onClose: { if store.paywall?.id == req.id { store.paywall = nil } })
                .environmentObject(store)
        }
        .overlay { WritingQuestionsView() }
        .overlay(alignment: .top) { ToastView() }
        .task { await store.refreshSmartStatus() }
        .task {
            StoreService.shared.start()
            await AccountController.shared.reload()
        }
        // Back in the foreground: check the account again (the config is asked at most every 5 minutes),
        // so a change on the server reaches an app left open (spec 24).
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task {
                    await AccountController.shared.reload()
                    await store.refreshSmartStatus()
                    // Offline at the first check: the account's first bring-in is checked again (spec 35).
                    let s = AccountController.shared.state
                    if s.signedIn, let id = s.userId, !store.accountSaver.isReady(id) { await store.bringInOnFirstSignIn(userId: id) }
                }
            }
            // Leaving the app: the library is saved to the account now (spec 35).
            if phase == .background { store.accountSaver.saveInBackground() }
        }
        // AI on the account server needs the signed-in account (spec 30): check again on sign in or out.
        .onReceive(AccountController.shared.$state.map(\.signedIn).removeDuplicates().dropFirst()) { _ in
            Task { await store.refreshSmartStatus() }
        }
        // The first sign-in on this iPhone brings in what the account saved from the web (spec 31).
        .onReceive(AccountController.shared.$state.map { $0.signedIn ? $0.userId : nil }.removeDuplicates()) { id in
            store.accountSaver.store = store
            store.accountSaver.show(id)
            if let id { Task { await store.bringInOnFirstSignIn(userId: id) } }
        }
        // openstudy://import-notes: the Apple Notes Shortcut put every note on the clipboard (spec 9.2).
        .onOpenURL { url in
            guard url.scheme == "openstudy", url.host == "import-notes" else { return }
            importer.store = store
            store.showImport = true
            // After the sheet appears (it clears old messages), so the result stays visible.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { importer.importNotesFromClipboard() }
        }
        #if DEBUG
        .onAppear { if DebugLaunch.screen == "onboarding" { showOnboarding = true } }
        #endif
    }
}

/// "Writing questions for <lesson>" while a writer works on a lesson (spec 13.6).
struct WritingQuestionsView: View {
    @EnvironmentObject var store: Store
    var body: some View {
        if let title = store.writingFor {
            VStack(spacing: 14) {
                ProgressView().controlSize(.large)
                Text("Writing questions for \(title)").font(Typo.headline).foregroundStyle(Palette.ink).multilineTextAlignment(.center)
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.paper.ignoresSafeArea())
            .transition(.opacity)
        }
    }
}

struct ToastView: View {
    @EnvironmentObject var store: Store
    var body: some View {
        if let t = store.toast {
            Text(t)
                .font(Typo.bodyBold)
                .foregroundStyle(Palette.paper)
                .padding(.horizontal, 18).padding(.vertical, 12)
                .background(Capsule().fill(Palette.ink))
                .padding(.top, 8)
                .transition(.move(edge: .top).combined(with: .opacity))
                .task(id: t) {
                    try? await Task.sleep(nanoseconds: 2_200_000_000)
                    withAnimation(Motion.quick) { store.toast = nil }
                }
                .onTapGesture { store.toast = nil }
        }
    }
}
