import Combine
import Foundation

/// The signed-in account and its subscription (spec 11.3 to 11.5, 24). Every screen reads account
/// state through this file. Nothing is locked unless the server sells OpenStudy Plus.
struct AccountState: Equatable {
    /// "off": no accounts or payments configured for this app.
    var billingOn: Bool
    var signedIn: Bool
    var userId: String?
    var email: String?
    var entitlement: Entitlement
    /// OpenStudy Plus is for sale (spec 24). Off means everything is free, signed in or not.
    var plusForSale: Bool = false

    static let billingOff = AccountState(billingOn: false, signedIn: false, entitlement: Entitlement(active: true, status: "none"))

    /// Creating projects and studying your own material needs OpenStudy Plus.
    var needsPlus: Bool { plusForSale && !entitlement.active }
}

/// Screen-level view of AccountController.shared (the one owner of the session and entitlement).
@MainActor
final class AccountService: ObservableObject {
    @Published private(set) var state: AccountState
    private var sub: AnyCancellable?

    init() {
        state = AccountController.shared.state
        sub = AccountController.shared.$state.receive(on: RunLoop.main).sink { [weak self] in self?.state = $0 }
    }

    func reload() async {
        await AccountController.shared.reload()
    }
}
