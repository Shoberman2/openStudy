import AuthenticationServices
import SwiftUI

/// Sign in with Apple first (spec 54.8), then email and password (spec 12.1): create an account or sign in, with
/// no codes or emails to wait for. `onDone` runs once signed in.
struct SignInView: View {
    @ObservedObject var account = AccountController.shared
    @EnvironmentObject var store: Store
    var onDone: () -> Void
    var onCancel: () -> Void
    @State private var mode: AccountController.Mode
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var message: String?
    @State private var notice: String?
    @State private var nonce = ""
    @Environment(\.colorScheme) private var scheme
    @FocusState private var focus: Field?

    init(mode: AccountController.Mode = .create, onDone: @escaping () -> Void, onCancel: @escaping () -> Void) {
        _mode = State(initialValue: mode)
        self.onDone = onDone
        self.onCancel = onCancel
    }

    enum Field { case email, password }

    var body: some View {
        Group {
            if account.offerPassword { hadPassword } else { form }
        }
        .background(Palette.paper.ignoresSafeArea())
        .onChange(of: account.state.signedIn) { _, signedIn in if signedIn, !account.offerPassword { onDone() } }
        .interactiveDismissDisabled(account.offerPassword)
    }

    /// The first time Apple opens an account that was made with a password: whose it is, and a way to make sure
    /// nobody else knows the password (spec 54.8).
    var hadPassword: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("Welcome Back").font(Typo.title).foregroundStyle(Palette.ink)
            Text("\(account.state.email ?? "This address") already had an account with a password, and this is it. If you do not know that password, set a new one: the website asks for it, and it signs out everyone else.")
                .font(Typo.rounded(17)).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            PasswordForm(action: "Set password") { onDone() }
            Button("Keep the old password") { account.passwordAnswered(); onDone() }.buttonStyle(QuietButton()).frame(maxWidth: .infinity)
        }
        .padding(.horizontal, 20).padding(.top, 36).padding(.bottom, 12)
    }

    var form: some View {
        VStack(spacing: 0) {
            HStack {
                IconButton(systemName: "xmark", label: "Close", action: onCancel)
                Spacer()
            }
            .padding(.horizontal, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Text(mode == .create ? "Create your account" : "Sign in").font(Typo.title).foregroundStyle(Palette.ink)
                    Text(AccountController.shared.state.plusForSale
                         ? "Your account holds your subscription, and your library is saved to it."
                         : "Everything is free. Your library is saved to your account and stays on this iPhone.")
                        .font(Typo.body).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                    SignInWithAppleButton(.continue) { request in
                        nonce = AppleNonce.make()
                        request.requestedScopes = [.email]
                        request.nonce = AppleNonce.hash(nonce)
                    } onCompletion: { result in Task { await apple(result) } }
                        .signInWithAppleButtonStyle(scheme == .dark ? .white : .black)
                        .id(scheme)
                        .frame(height: 52).clipShape(Capsule())
                        .disabled(busy)
                    if mode == .signIn {
                        // Hiding the address makes a second, empty account.
                        Text("Have an account already? Choose Share My Email.")
                            .font(Typo.rounded(16)).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                            .padding(.top, -6)
                    }
                    field("Email") {
                        TextField("you@example.com", text: $email)
                            .keyboardType(.emailAddress)
                            .textContentType(.emailAddress)
                            .focused($focus, equals: .email)
                            .submitLabel(.next)
                            .onSubmit { focus = .password }
                    }
                    field("Password") {
                        SecureField(mode == .create ? "At least 8 characters" : "Your password", text: $password)
                            .textContentType(mode == .create ? .newPassword : .password)
                            .focused($focus, equals: .password)
                            .submitLabel(.go)
                            .onSubmit { Task { await submit() } }
                    }
                    if let message {
                        Text(message).font(Typo.small).foregroundStyle(Palette.redText).fixedSize(horizontal: false, vertical: true)
                    }
                    if let notice {
                        Text(notice).font(Typo.small).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                    }
                    Button(busy ? "One moment..." : mode == .create ? "Create account" : "Sign in") { Task { await submit() } }
                        .buttonStyle(.chunky).disabled(busy)
                    Button(mode == .create ? "I already have an account" : "I need an account") {
                        mode = mode == .create ? .signIn : .create
                        message = nil; notice = nil
                    }
                    .font(Typo.bodyBold).foregroundStyle(Palette.blue).frame(maxWidth: .infinity)
                    if mode == .signIn {
                        Button("Forgot password?") { Task { await reset() } }
                            .font(Typo.bodyBold).foregroundStyle(Palette.muted).frame(maxWidth: .infinity).disabled(busy)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 40)
            }
            .scrollDismissesKeyboard(.interactively)
        }
    }

    func field(_ label: String, @ViewBuilder input: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            SectionLabel(text: label)
            input()
                .font(Typo.bodyBold)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .padding(.horizontal, 14).padding(.vertical, 12)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Palette.shelf))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 2))
        }
    }

    func submit() async {
        busy = true; notice = nil
        let m = mode
        message = await account.submit(m, email: email, password: password)
        busy = false
        guard message == nil else { return }
        if m == .signIn { store.library.log("sign_in", [:]) }
        if account.state.signedIn { onDone() }
    }

    func apple(_ result: Result<ASAuthorization, Error>) async {
        switch result {
        case .failure(let error):
            // Closing Apple's sheet is not a problem to report.
            if (error as? ASAuthorizationError)?.code != .canceled { message = "Could not sign in with Apple. Try your email instead." }
        case .success(let auth):
            guard let c = auth.credential as? ASAuthorizationAppleIDCredential, let token = c.identityToken.flatMap({ String(data: $0, encoding: .utf8) }) else {
                message = "Could not sign in with Apple. Try your email instead."
                return
            }
            busy = true; notice = nil
            message = await account.signInWithApple(idToken: token, nonce: nonce)
            busy = false
            guard message == nil else { return }
            store.library.log("sign_in", ["kind": "apple"])
            if account.state.signedIn, !account.offerPassword { onDone() }
        }
    }

    func reset() async {
        busy = true; message = nil
        notice = await account.resetPassword(email: email)
        busy = false
    }
}
