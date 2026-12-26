import SwiftUI

/// Your assistants, in Profile (spec 54.8): whether the assistant key may read pages and write lessons, the
/// assistants connected by signing in, each with a way out, and the address another one connects with.
struct AssistantsSection: View {
    @State private var assistants: AccountController.Assistants?
    @State private var checked = false
    @State private var busy = false
    @State private var message: String?
    @State private var leaving: AccountController.ConnectedAssistant?
    @State private var copied = false

    private var address: String? { AccountController.shared.server.map { $0.absoluteString + "/mcp" } }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Your assistants").font(Typo.headline).foregroundStyle(Palette.ink)
            Panel {
                VStack(alignment: .leading, spacing: 24) {
                    if let key = assistants?.key { keyRow(key) }
                    ForEach(assistants?.connected ?? []) { connected($0) }
                    if let address { connect(address) }
                    if checked, assistants == nil { note("We could not check which assistants are connected right now.") }
                    if let message { note(message) }
                }
            }
        }
        .task { assistants = await AccountController.shared.assistants(); checked = true }
        .confirmationDialog("Disconnect \(leaving?.name ?? "")?", isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }), titleVisibility: .visible, presenting: leaving) { a in
            Button("Disconnect", role: .destructive) { Task { await disconnect(a) } }
        } message: { _ in Text("It loses access right away. What it saved stays.") }
    }

    /// The key made on the website, for Claude Code, Codex and others on a computer.
    func keyRow(_ key: AccountController.AssistantKey) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Your assistant key").font(Typo.bodyBold).foregroundStyle(Palette.ink)
                used(key.lastUsedAt)
            }
            Toggle(isOn: Binding(get: { key.canStudy }, set: { on in Task { await letStudy(on) } })) {
                Text("Can read your pages and write lessons").font(Typo.rounded(17, .semibold)).foregroundStyle(Palette.ink)
            }
            .tint(Palette.green).disabled(busy)
            note("The company that runs it sees the pages it reads.")
        }
    }

    func connected(_ a: AccountController.ConnectedAssistant) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(a.name).font(Typo.bodyBold).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Button("Disconnect") { leaving = a }.buttonStyle(QuietButton(color: Palette.redText)).padding(.vertical, -11).disabled(busy)
                    .accessibilityLabel("Disconnect \(a.name)")
            }
            used(a.lastUsedAt)
        }
    }

    func connect(_ address: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Connect ChatGPT, Claude or another app").font(Typo.bodyBold).foregroundStyle(Palette.ink)
            note("Add this address as a connector or MCP server in its settings. It opens the OpenStudy website, where you sign in with your website password.")
            Text(address).font(Typo.code(16)).foregroundStyle(Palette.ink).textSelection(.enabled)
            Button(copied ? "Copied" : "Copy address") {
                UIPasteboard.general.string = address
                Haptics.tap()
                copied = true
                Task { try? await Task.sleep(for: .seconds(2)); copied = false }
            }
            .buttonStyle(.chunky(.secondary))
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    func used(_ at: String?) -> some View { note(at.flatMap(SupabaseAuth.date).map { "Last used \(ProfileView.longDate($0))" } ?? "Not used yet") }

    func note(_ text: String) -> some View {
        Text(text).font(Typo.rounded(16)).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
    }

    func letStudy(_ on: Bool) async {
        // One at a time: of two saves on their way, the older one could arrive last.
        busy = true; message = nil
        assistants?.key?.canStudy = on
        if !(await AccountController.shared.letKeyStudy(on)) {
            message = "We could not save that. Try again."
            // It may have been saved all the same: the server says what the key may do now.
            assistants = await AccountController.shared.assistants()
        }
        busy = false
    }

    func disconnect(_ a: AccountController.ConnectedAssistant) async {
        busy = true; message = nil
        if await AccountController.shared.disconnect(a.id) { assistants?.connected.removeAll { $0.id == a.id }; Haptics.success() }
        else { message = "We could not disconnect it. Try again." }
        busy = false
    }
}
