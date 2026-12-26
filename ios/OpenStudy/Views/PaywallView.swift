import SwiftUI

/// The OpenStudy Plus paywall (spec 11.5). Shown when someone creates a project or studies their own
/// material without an active subscription. One price, one button, no countdowns.
struct PaywallView: View {
    var from: String
    /// Whether this paywall is still the one showing: once closed or replaced, nothing it started may buy,
    /// restore or unlock (an answer can arrive after that).
    var isCurrent: () -> Bool = { true }
    /// Runs when the subscription is active (trial started, restored, or already on).
    var onUnlocked: () -> Void
    var onClose: () -> Void

    @EnvironmentObject var store: Store
    @ObservedObject var account = AccountController.shared
    @ObservedObject var shop = StoreService.shared
    @State private var signingIn = false
    @State private var message: String?
    @State private var restoring = false
    /// The server has been asked whether Plus is for sale since this opened (spec 24): no offer before.
    @State private var checked = false
    @State private var starting = false
    /// Closed or unlocked: nothing that answers later may unlock again.
    @State private var finished = false

    static let title = "Keep everything you saved, and learn it."
    static let lines = ["All your projects and lessons", "Your study plan and practice tests", "Smart organize and Ask your notes"]
    /// Terms and Privacy live on the OpenStudy website (the same server that owns accounts).
    static var termsURL: URL? { ServerConfig.base?.appendingPathComponent("terms") }
    static var privacyURL: URL? { ServerConfig.base?.appendingPathComponent("privacy") }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                IconButton(systemName: "xmark", label: "Close") {
                    store.library.log("paywall_close")
                    close()
                }
            }
            .padding(.horizontal, 8)
            if !checked {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 22) {
                        Text("OpenStudy Plus").font(Typo.small).foregroundStyle(Palette.blue)
                        Text(Self.title).font(Typo.display).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                        VStack(alignment: .leading, spacing: 14) {
                            ForEach(Self.lines, id: \.self) { line in
                                HStack(spacing: 12) {
                                    Image(systemName: "checkmark").font(.system(size: 14, weight: .heavy)).foregroundStyle(Palette.greenText)
                                        .frame(width: 28, height: 28).background(Circle().fill(Palette.greenSoft))
                                    Text(line).font(Typo.bodyBold).foregroundStyle(Palette.ink)
                                }
                            }
                        }
                        if unavailable {
                            Text("Subscriptions are not available yet.").font(Typo.bodyBold).foregroundStyle(Palette.muted)
                        } else {
                            Text(shop.priceLine).font(Typo.bodyBold).foregroundStyle(Palette.ink)
                        }
                        if let message { Text(message).font(Typo.small).foregroundStyle(Palette.redText).fixedSize(horizontal: false, vertical: true) }
                        VStack(spacing: 8) {
                            Button((shop.busy || starting) && !restoring ? "Starting..." : (shop.trialEligible ? "Start free trial" : "Subscribe")) { Task { await start() } }
                                .buttonStyle(.chunky(.green)).disabled(shop.busy || starting || restoring || unavailable)
                            Button(restoring ? "Restoring..." : "Restore purchases") { Task { await restore() } }
                                .buttonStyle(.chunky(.secondary)).disabled(shop.busy || starting || restoring || unavailable)
                        }
                        Text("Payment is charged to your Apple ID. It renews monthly unless you cancel at least 24 hours before the period ends, in Settings > Apple ID > Subscriptions.")
                            .font(Typo.tiny).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 16) {
                            if let terms = Self.termsURL { Link("Terms", destination: terms) }
                            if let privacy = Self.privacyURL { Link("Privacy", destination: privacy) }
                        }
                        .font(Typo.small).foregroundStyle(Palette.blue)
                        .frame(maxWidth: .infinity)
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 40)
                }
            }
        }
        .background(Palette.paper.ignoresSafeArea())
        .task {
            store.library.log("paywall_view", ["from": .string(from)])
            // An app left open since Plus went off sale opens the paywall from old state: ask now, and
            // carry on if nothing is locked any more (spec 24). Offline, the paywall stays as it was.
            if !(await AccountController.shared.confirmForSale()), !AccountController.shared.state.needsPlus {
                unlock()
                return
            }
            checked = true
            await shop.loadProduct()
        }
        // Nothing locked any more while it is open (Plus went off sale on a foreground check, or the account
        // has Plus): carry on with what was asked for.
        .onChange(of: account.state.needsPlus) { _, needs in
            // Not while the sign-in sheet still has something to say; `afterSignIn` carries on then.
            if !needs, checked, !AccountController.shared.offerPassword { unlock() }
        }
        .sheet(isPresented: $signingIn) {
            SignInView(onDone: {
                signingIn = false
                Task { await afterSignIn() }
            }, onCancel: { signingIn = false })
        }
    }

    var unavailable: Bool { !account.state.plusForSale }

    func start() async {
        // One purchase at a time: the button stays off from the tap to StoreKit's answer.
        guard !starting, !restoring else { return }
        starting = true
        defer { starting = false }
        message = nil
        // Not for sale any more (spec 24): nothing is locked, so carry on instead of buying.
        guard await AccountController.shared.confirmForSale() else { notForSale(); return }
        guard live else { return }
        guard account.state.signedIn, let id = account.state.userId else { signingIn = true; return }
        if account.state.entitlement.active { unlock(); return }
        let wasTrial = shop.trialEligible
        let isCurrent = self.isCurrent
        // The last check before StoreKit: still for sale, and this paywall still open.
        switch await shop.purchase(accountId: id, confirm: { await AccountController.shared.confirmForSale() && isCurrent() }) {
        case .purchased:
            store.library.log(wasTrial ? "trial_start" : "subscribe", ["source": .string("apple")])
            if account.state.entitlement.active { unlock() } else { message = "Your purchase went through. It can take a moment to unlock; try again shortly." }
        case .pending: message = "Your purchase is waiting for approval."
        case .canceled: break
        case .otherAccount: message = "This Apple ID's subscription belongs to another OpenStudy account. Sign in with that account."
        case .unavailable: message = "The App Store is not available right now."
        case .failed: message = "The purchase did not go through. Try again."
        case .notForSale: notForSale()
        }
    }

    func restore() async {
        // One restore at a time, and not while a purchase is starting: the button stays off until it answers.
        guard !restoring, !starting else { return }
        restoring = true
        defer { restoring = false }
        message = nil
        guard await AccountController.shared.confirmForSale() else { notForSale(); return }
        guard live else { return }
        guard account.state.signedIn else { signingIn = true; return }
        let isCurrent = self.isCurrent
        let result = await shop.restore(confirm: { await AccountController.shared.confirmForSale() && isCurrent() })
        store.library.log("restore", ["ok": .bool(result == .purchased)])
        switch result {
        case .purchased where account.state.entitlement.active: unlock()
        case .notForSale: notForSale()
        case .otherAccount: message = "This Apple ID's subscription belongs to another OpenStudy account. Sign in with that account."
        default: message = "No subscription to restore on this Apple ID."
        }
    }

    /// Still open and still the paywall showing.
    var live: Bool { !finished && isCurrent() }

    /// Carry on with what was asked for, once: never after Close, never twice.
    func unlock() {
        guard live else { return }
        finished = true
        onUnlocked()
    }

    func close() {
        guard !finished else { return }
        finished = true
        onClose()
    }

    /// The server no longer sells Plus, or could not be asked: unlock if nothing is locked, else say why.
    func notForSale() {
        guard live else { return }
        if !AccountController.shared.state.needsPlus { unlock() } else { message = "Could not reach OpenStudy. Check your connection." }
    }

    /// Signed in: carry on when nothing is locked any more, whether the account has Plus or Plus went off sale.
    func afterSignIn() async {
        await account.reload()
        if !account.state.needsPlus { unlock() }
    }
}
