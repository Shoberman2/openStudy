import Foundation
import UIKit

/// Keeps this iPhone in step with the signed-in account (spec 52).
@MainActor
final class AccountSaver: ObservableObject {
    weak var store: Store?

    /// This iPhone's last save for the signed-in account, as Profile shows it.
    @Published private(set) var status: AccountSave.Status?
    @Published private(set) var savedAt: Date?

    private var timer: Task<Void, Never>?
    private var firstChange: Date?
    /// Automatic sync and Profile's bring-in run one at a time.
    private var chain: Task<Void, Never>?
    private var cached: (userId: String, version: Int, json: [String: Any], library: Library)?

    typealias DeviceState = AccountSave.DeviceState

    private static let generationKey = "accountSync.localResetGeneration"
    private var generation: Int { UserDefaults.standard.integer(forKey: Self.generationKey) }
    /// The account this iPhone last synced with. Signing in to another one leaves the first account's
    /// library here, which is no common ground with the new account's copy.
    private static let accountKey = "accountSync.lastAccount"

    /// Mark before clearing the library, so an offline Reset survives a relaunch.
    func markResetEverywhere() -> String? {
        guard let userId = signedInId, AccountController.shared.isSignedIn(as: userId) else {
            // Signed out, the Reset is this iPhone's alone: no account's waiting Reset may write it anywhere.
            dropPendingResets(except: nil)
            return nil
        }
        guard Self.state(userId).resetPending != true else { return nil }
        update(userId) { $0.resetPending = true }
        return userId
    }

    /// If the library could not be cleared on disk, undo only the flag this Reset set.
    func undoResetMark(_ userId: String?) {
        if let userId { update(userId) { $0.resetPending = nil } }
    }

    func libraryDidReset() {
        UserDefaults.standard.set(generation + 1, forKey: Self.generationKey)
    }

    private static let keyPrefix = "accountSave."
    static func key(_ userId: String) -> String { keyPrefix + userId }

    /// Drops every account's waiting Reset but `keep`'s: the library here is no longer the one it cleared.
    private func dropPendingResets(except keep: String?) {
        for key in UserDefaults.standard.dictionaryRepresentation().keys where key.hasPrefix(Self.keyPrefix) {
            let id = String(key.dropFirst(Self.keyPrefix.count))
            if id != keep, Self.state(id).resetPending == true { update(id) { $0.resetPending = nil } }
        }
    }
    static func state(_ userId: String) -> DeviceState {
        UserDefaults.standard.data(forKey: key(userId)).flatMap { try? JSONDecoder().decode(DeviceState.self, from: $0) } ?? DeviceState()
    }
    private func update(_ userId: String, _ change: (inout DeviceState) -> Void) {
        var s = Self.state(userId)
        change(&s)
        UserDefaults.standard.set(try? JSONEncoder().encode(s), forKey: Self.key(userId))
        if signedInId == userId { status = s.status; savedAt = s.savedAt }
    }

    /// The account to keep in step with: none while it is in question who else knows its password (spec 54.8).
    private var signedInId: String? {
        let account = AccountController.shared
        return account.state.signedIn && !account.offerPassword ? account.state.userId : nil
    }

    /// The account signed in or out: Profile shows that account's last save.
    func show(_ userId: String?) {
        clearTimer()
        cached = nil
        let s = userId.map(Self.state)
        status = s?.status
        savedAt = s?.savedAt
    }

    /// The library changed: saved about 20 seconds later, and at least once a minute while it keeps changing.
    func libraryChanged() {
        guard signedInId != nil else { return }
        let now = Date()
        let first = firstChange ?? now
        firstChange = first
        let due = min(now.addingTimeInterval(20), first.addingTimeInterval(60))
        timer?.cancel()
        timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0, due.timeIntervalSinceNow) * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.requestSync()
        }
    }

    /// Going to the background: saved now, with the time iOS gives to finish.
    func saveInBackground() {
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask(withName: "Save to account") {
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        // The save running now finishes first; this one comes after it and sees every change.
        let save = requestSync()
        Task {
            await save.value
            if task != .invalid { UIApplication.shared.endBackgroundTask(task); task = .invalid }
        }
    }

    private func clearTimer() {
        timer?.cancel()
        timer = nil
        firstChange = nil
    }

    @discardableResult
    func requestSync(poll: Bool = false) -> Task<Void, Never> {
        if !poll { clearTimer() }
        let before = chain
        let userId = signedInId
        let epoch = AccountController.shared.epoch
        let sync = Task { [weak self] in
            await before?.value
            guard let userId, AccountController.shared.epoch == epoch else { return }
            await self?.performSync(userId: userId, epoch: epoch, poll: poll)
        }
        chain = sync
        return sync
    }

    func bringInManually() async -> String? {
        guard let store, let userId = signedInId else { return nil }
        let before = chain
        let epoch = AccountController.shared.epoch
        let resets = store.resets
        let bringIn = Task {
            await before?.value
            guard AccountController.shared.epoch == epoch, store.resets == resets else { return nil as String? }
            guard Self.state(userId).resetPending != true else { return "Your account reset is still syncing." }
            return await store.bringInFromAccount(userId: userId)
        }
        chain = Task { _ = await bringIn.value }
        return await bringIn.value
    }

    private func performSync(userId: String, epoch: Int, poll: Bool) async {
        let account = AccountController.shared
        guard let store, signedInId == userId else { return }
        let resets = store.resets
        func isCurrent() -> Bool {
            store.resets == resets && account.epoch == epoch && account.isSignedIn(as: userId)
        }
        func fail() {
            if isCurrent() { update(userId) { $0.status = .failed } }
        }
        // A debug library in memory may sync only with the throwaway account the launch signs in to.
        if !store.persists {
            #if DEBUG
            guard ProcessInfo.processInfo.environment["DEBUG_SIGN_IN_EMAIL"] != nil else { return }
            #else
            return
            #endif
        }
        // The library in use may be older than a file a later build can read (spec 50).
        guard !store.holdsUnreadLibrary else { return }
        // Another account synced here last: every step is stale, so this account merges with its copy,
        // and a Reset still waiting for the other account is dropped (the library here is not its any more).
        if let previous = UserDefaults.standard.string(forKey: Self.accountKey), previous != userId {
            dropPendingResets(except: userId)
            libraryDidReset()
        }
        UserDefaults.standard.set(userId, forKey: Self.accountKey)
        let generation = self.generation

        for _ in 0..<3 {
            let state = Self.state(userId)
            let fallback = store.persists ? store.fallback : nil
            let versionRead = await account.readStoredCopy(versionOnly: true)
            guard isCurrent() else { return }
            var version: Int?
            switch versionRead {
            case .copy(let id, _, let remoteVersion) where id == userId: version = remoteVersion
            case .none(let id) where id == userId: break
            case .failed: fail(); return
            default: return
            }

            let beforeRead = state.step(version: version, fingerprint: AccountSave.fingerprint(store.library),
                                        generation: generation)
            if fallback == nil, state.resetPending != true {
                if beforeRead == .nothing {
                    if state.status != .saved { update(userId) { $0.status = .saved } }
                    return
                }
                // The edit timer handles a local change when the periodic version check finds no new copy.
                // After a failed try (offline when the timer fired), the check writes it.
                if poll, beforeRead == .write, state.status != .failed { return }
            }

            var base: [String: Any]?
            var remote: Library?
            if let currentVersion = version {
                if let cached, cached.userId == userId, cached.version == currentVersion {
                    base = cached.json
                    remote = cached.library
                } else {
                    let copyRead = await account.readStoredCopy(versionOnly: false)
                    guard isCurrent() else { return }
                    switch copyRead {
                    case .copy(let id, let json?, let remoteVersion) where id == userId:
                        guard let library = try? AccountSave.decode(json) else { fail(); return }
                        version = remoteVersion
                        base = json
                        remote = library
                        cached = (userId, remoteVersion, json, library)
                    case .none(let id) where id == userId: version = nil
                    case .failed: fail(); return
                    default: return
                    }
                }
            }

            let ownUnanswered = version.map { v in
                guard (state.unansweredGeneration ?? state.generation ?? 0) == generation,
                      (state.unanswered ?? []).contains(v) else { return false }
                // A write an older build sent kept no fingerprint, so it is not known to be ours: merge.
                guard let fingerprint = state.unansweredBodies?[v] else { return false }
                return base.flatMap(AccountSave.body).map(AccountSave.fingerprint) == fingerprint
            } ?? false

            var baseline = state
            if let fallback {
                let newerOwnSave = version != nil && version == state.version && state.tookCopy != true
                    && (state.savedAt ?? .distantPast) > (fallback.readAt ?? .distantFuture)
                let restoreOwnSave = state.resetPending != true && (newerOwnSave || ownUnanswered)
                guard store.settleFallback(with: remote, newer: restoreOwnSave) else { fail(); return }
                // The fallback already reconciled our own copy, including local deletions. A legacy
                // cursor for that exact version must not cause the same copy to be merged back in.
                if restoreOwnSave, newerOwnSave, state.generation == nil { baseline.generation = generation }
            }

            // Read the local library after the account request, so an edit made during the read is included.
            var library = store.library
            let step = baseline.step(version: version, fingerprint: AccountSave.fingerprint(library),
                                     generation: generation, ownUnanswered: ownUnanswered)
            // A drill keeps the questions it began with: another device's copy comes in when it is over (spec 54.4).
            if store.session != nil, step == .take || step == .merge { return }
            var firstBringIn: BroughtIn?
            if let remote, step == .take || step == .merge {
                let first = UserDefaults.standard.bool(forKey: Store.broughtInKey(userId)) == false
                if step == .take {
                    library.takeAccountCopy(remote)
                } else {
                    let added = library.mergeAccountCopy(remote)
                    if first {
                        firstBringIn = added
                        library.log("library_brought_in", added.eventProperties(kind: "first"))
                    }
                }

                if step == .take || library != store.library {
                    library.log("library_synced", ["kind": .string(step == .take ? "took" : "merged")])
                    guard store.commitSyncedLibrary(library) else { fail(); return }
                }
                if first, !remote.projects.isEmpty || !remote.pages.isEmpty {
                    UserDefaults.standard.set(true, forKey: Store.broughtInKey(userId))
                    if let added = firstBringIn, added.line.hasPrefix("Brought in") { store.toast = added.line }
                }
            }

            let mine = AccountSave.fingerprint(library)
            switch step {
            case .nothing:
                if state.status != .saved || state.generation != generation {
                    update(userId) { $0.status = .saved; $0.generation = generation }
                }
                return
            case .take:
                update(userId) {
                    $0.version = version; $0.mine = mine; $0.status = .saved; $0.tookCopy = true
                    $0.generation = generation
                    $0.unanswered = nil; $0.unansweredBodies = nil; $0.unansweredGeneration = nil
                }
                return
            case .merge, .write: break
            }

            guard isCurrent(), !store.holdsUnreadLibrary else { return }
            // The account must never be ahead of what a relaunch reads from disk (spec 50).
            if store.persists, !store.saveNow() { fail(); return }
            guard let copy = try? AccountSave.exactCopy(library, over: base) else { fail(); return }
            guard let body = AccountSave.body(copy) else { update(userId) { $0.status = .tooLarge }; return }
            let pages = (copy["pages"] as? [Any])?.count ?? 0
            let sending = (version ?? 0) + 1
            update(userId) {
                if ($0.unansweredGeneration ?? $0.generation ?? 0) != generation {
                    $0.unanswered = nil
                    $0.unansweredBodies = nil
                }
                $0.unansweredGeneration = generation
                if !($0.unanswered ?? []).contains(sending) { $0.unanswered = ($0.unanswered ?? []) + [sending] }
                if $0.unansweredBodies == nil { $0.unansweredBodies = [:] }
                $0.unansweredBodies?[sending] = AccountSave.fingerprint(body)
            }
            let result = await account.writeStoredCopy(body, pages: pages, prev: version, userId: userId) {
                isCurrent() && !store.holdsUnreadLibrary
            }
            switch result {
            case .saved:
                // Keep the baseline of the snapshot actually written, even if a local edit arrived meanwhile.
                let first = state.logged != true
                update(userId) {
                    $0.recordWrite(version: sending, fingerprint: mine, generation: generation,
                                   clearReset: state.resetPending == true && isCurrent())
                }
                if let written = try? AccountSave.decode(copy) { cached = (userId, sending, copy, written) }
                if first, isCurrent() { store.library.log("library_saved", ["kind": .string("first")]) }
                return
            case .conflict, .cancelled:
                update(userId) {
                    $0.unanswered?.removeAll { $0 == sending }
                    $0.unansweredBodies?.removeValue(forKey: sending)
                }
                guard result == .conflict, isCurrent() else { return }
                continue
            case .signedOut, .failed:
                // The write might have landed. Retry even if the edit was undone locally in the meantime.
                update(userId) {
                    $0.mine = nil
                    if result == .failed { $0.status = .failed }
                }
                return
            }
        }
        fail()
    }
}
