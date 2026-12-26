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
                    PageWriter.shared.store = store
                    InboxReader.shared.store = store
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
    @State private var signingIn = false
    @State private var bringingInLibrary = false

    var body: some View {
        Group {
            if store.library.profile.onboarded {
                NavigationStack(path: $store.path) {
                    HomeView()
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case .project(Billing.lookedUpId): LookedUpView()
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
                WelcomeView(onStart: { withAnimation(Motion.slide) { showOnboarding = true } },
                            onSignIn: {
                                signingIn = true
                                if AccountController.shared.state.signedIn, !AccountController.shared.offerPassword { finishWelcomeSignIn() }
                            })
                    .transition(.opacity)
            }
        }
        .background(Palette.paper.ignoresSafeArea())
        .fullScreenCover(item: $store.session) { launch in
            SessionView(launch: launch)
        }
        .sheet(isPresented: $signingIn) {
            Group {
                if bringingInLibrary {
                    ProgressView("Bringing in your library...")
                        .font(Typo.body)
                        .foregroundStyle(Palette.ink)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Palette.paper.ignoresSafeArea())
                } else {
                    SignInView(mode: .signIn, onDone: finishWelcomeSignIn, onCancel: { signingIn = false })
                }
            }
            .interactiveDismissDisabled(bringingInLibrary)
        }
        .onChange(of: store.library.profile.onboarded) { _, onboarded in
            if onboarded { signingIn = false }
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
                    await store.accountSaver.requestSync().value
                    InboxReader.shared.check()
                    await store.refreshSmartStatus()
                }
            }
            if phase == .background { store.accountSaver.saveInBackground() }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            // Every minute while the app is open: what assistants saved, and every other minute the account's copy.
            for minute in 1... {
                do { try await Task.sleep(for: .seconds(60)) } catch { return }
                guard !Task.isCancelled else { return }
                if minute.isMultiple(of: 2) { await store.accountSaver.requestSync(poll: true).value }
                InboxReader.shared.check()
            }
        }
        // AI on the account server needs the signed-in account (spec 30): check again on sign in or out.
        .onReceive(AccountController.shared.$state.map(\.signedIn).removeDuplicates().dropFirst()) { _ in
            Task { await store.refreshSmartStatus() }
        }
        .onReceive(AccountController.shared.$state.map { $0.signedIn ? $0.userId : nil }.removeDuplicates()) { id in
            store.accountSaver.store = store
            store.accountSaver.show(id)
            if let id, !signingIn {
                Task {
                    guard AccountController.shared.state.userId == id else { return }
                    await store.accountSaver.requestSync().value
                    InboxReader.shared.check()
                }
            }
        }
        // Nothing went to the account while its password was in question (spec 54.8). It is settled now.
        .onReceive(AccountController.shared.$offerPassword.removeDuplicates().dropFirst()) { asked in
            if !asked, !signingIn {
                Task {
                    await store.accountSaver.requestSync().value
                    InboxReader.shared.check()
                }
            }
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

    private func finishWelcomeSignIn() {
        guard !bringingInLibrary else { return }
        bringingInLibrary = true
        Task {
            await store.accountSaver.requestSync().value
            InboxReader.shared.check()
            bringingInLibrary = false
            signingIn = false
            guard !store.library.profile.onboarded else { return }
            if store.accountSaver.status == .failed {
                store.toast = "Could not bring in your library. Check your connection."
            } else {
                withAnimation(Motion.slide) { showOnboarding = true }
            }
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
