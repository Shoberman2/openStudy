import Foundation
import UIKit

/// Saves the library to the signed-in account (spec 29, on the iPhone in spec 35): about 20 seconds
/// after it changes (at least once a minute while changes keep coming), when the app goes to the
/// background, and right after the account's first bring-in on this iPhone was checked. A save keeps what
/// only the account's copy has (`AccountSave.copy`) and only replaces the version it read: when another
/// device saved in between, it reads that copy and tries again, three times at most.
@MainActor
final class AccountSaver: ObservableObject {
    weak var store: Store?

    /// This iPhone's last save for the signed-in account, as Profile shows it.
    @Published private(set) var status: AccountSave.Status?
    @Published private(set) var savedAt: Date?

    /// The accounts whose first bring-in was checked since launch: only their library is saved.
    private var ready: Set<String> = []
    private var timer: Task<Void, Never>?
    private var firstChange: Date?
    /// The last save asked for. Saves run one after another, each in its own task, so cancelling the
    /// timer never cancels a save it started.
    private var chain: Task<Void, Never>?
    /// A save is waiting for the one before it to finish: a new ask joins it.
    private var queued = false
    /// The copy this iPhone saved last, so an unchanged copy is not read again.
    private var cached: (userId: String, version: Int, json: [String: Any])?

    /// This iPhone's record for one account (UserDefaults).
    struct DeviceState: Codable, Equatable {
        var version: Int?
        var mine: String?
        var savedAt: Date?
        var status: AccountSave.Status?
        var logged: Bool?
        /// The versions writes were sent for without an answer since the last save: any may be this iPhone's copy.
        var unanswered: [Int]?
    }
    static func key(_ userId: String) -> String { "accountSave.\(userId)" }
    static func state(_ userId: String) -> DeviceState {
        UserDefaults.standard.data(forKey: key(userId)).flatMap { try? JSONDecoder().decode(DeviceState.self, from: $0) } ?? DeviceState()
    }
    private func update(_ userId: String, _ change: (inout DeviceState) -> Void) {
        var s = Self.state(userId)
        change(&s)
        UserDefaults.standard.set(try? JSONEncoder().encode(s), forKey: Self.key(userId))
        if signedInId == userId { status = s.status; savedAt = s.savedAt }
    }

    private var signedInId: String? {
        let s = AccountController.shared.state
        return s.signedIn ? s.userId : nil
    }

    /// The account signed in or out: Profile shows that account's last save.
    func show(_ userId: String?) {
        let s = userId.map(Self.state)
        status = s?.status
        savedAt = s?.savedAt
    }

    /// The account's first bring-in on this iPhone was checked (or was done before): its library can be saved.
    func accountReady(_ userId: String) {
        ready.insert(userId)
        requestSave()
    }

    func isReady(_ userId: String) -> Bool { ready.contains(userId) }

    /// The library changed: saved about 20 seconds later, and at least once a minute while it keeps changing.
    func libraryChanged() {
        guard let id = signedInId, ready.contains(id) else { return }
        let now = Date()
        let first = firstChange ?? now
        firstChange = first
        let due = min(now.addingTimeInterval(20), first.addingTimeInterval(60))
        timer?.cancel()
        timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0, due.timeIntervalSinceNow) * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.requestSave()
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
        let save = requestSave()
        Task {
            await save.value
            if task != .invalid { UIApplication.shared.endBackgroundTask(task); task = .invalid }
        }
    }

    /// Asks for a save after the one running, if any. Returns the save, to wait for it.
    @discardableResult
    func requestSave() -> Task<Void, Never> {
        timer?.cancel()
        timer = nil
        firstChange = nil
        if queued, let chain { return chain }
        queued = true
        let before = chain
        let save = Task { [weak self] in
            await before?.value
            self?.queued = false
            await self?.performSave()
        }
        chain = save
        return save
    }

    /// The library is what this iPhone last saved to the account: nothing to send. An edit undone after a
    /// failed try shows as saved again.
    private func unchanged(_ fingerprint: String, _ userId: String) -> Bool {
        let s = Self.state(userId)
        guard fingerprint == s.mine else { return false }
        if s.status != .saved { update(userId) { $0.status = .saved } }
        return true
    }

    private func performSave() async {
        guard let store, let userId = signedInId, ready.contains(userId) else { return }
        // A demo library kept in memory (debug builds) is saved only to an account the launch itself signed
        // in to, a throwaway one, never to an account that was already signed in.
        if !store.persists {
            #if DEBUG
            guard ProcessInfo.processInfo.environment["DEBUG_SIGN_IN_EMAIL"] != nil else { return }
            #else
            return
            #endif
        }
        // Started from an older copy while a newer library waits for a build that can read it (spec 50):
        // saving now could put older records over the account's.
        if store.holdsUnreadLibrary { return }
        // Nothing is sent when the library has not changed since this iPhone's last save to this account,
        // unless it started from an older copy: that is settled first (spec 50).
        let settling = store.persists && store.fallback != nil
        if !settling, unchanged(AccountSave.fingerprint(store.library), userId) { return }
        for _ in 0..<3 {
            let resets = store.resets
            var base: [String: Any]?
            var at: Int?
            switch await AccountController.shared.readStoredCopy(versionOnly: true) {
            case .copy(let id, _, let version) where id == userId:
                if let c = cached, c.userId == userId, c.version == version {
                    base = c.json; at = version
                } else {
                    switch await AccountController.shared.readStoredCopy(versionOnly: false) {
                    case .copy(let id, let json, let version) where id == userId: base = json; at = version
                    case .none(let id) where id == userId: base = nil; at = nil
                    case .signedOut, .copy, .none: return
                    case .failed: update(userId) { $0.status = .failed }; return
                    }
                }
            case .none(let id) where id == userId:
                base = nil; at = nil
            case .signedOut, .copy, .none:
                return
            case .failed:
                update(userId) { $0.status = .failed }
                return
            }
            // A Reset (or another sign-in) while the copy was read: the save is asked for again after this one.
            guard store.resets == resets, signedInId == userId else { requestSave(); return }
            // Started from an older copy (spec 50): the account's copy settles which records are newer first.
            if store.persists, store.fallback != nil {
                var account: Library?
                if let base {
                    account = (try? JSONSerialization.data(withJSONObject: base)).flatMap { try? Library.decode($0) }
                    guard account != nil else { update(userId) { $0.status = .failed }; return }
                }
                let s = Self.state(userId)
                let readAt = store.fallback?.readAt ?? .distantFuture
                let own = at.map { v in (v == s.version && (s.savedAt ?? .distantPast) > readAt) || (s.unanswered ?? []).contains(v) } ?? false
                guard store.settleFallback(with: account, newer: own) else { update(userId) { $0.status = .failed }; return }
            }
            // The library as it is now, read after the copy, and on this iPhone's disk before it goes to the
            // account: the account's copy is never ahead of the library a relaunch reads.
            let lib = store.library
            let mine = AccountSave.fingerprint(lib)
            if unchanged(mine, userId) { return }
            if store.persists, !store.saveNow() { update(userId) { $0.status = .failed }; return }
            guard let copy = try? AccountSave.copy(lib, over: base) else { update(userId) { $0.status = .failed }; return }
            guard let body = AccountSave.body(copy) else { update(userId) { $0.status = .tooLarge }; return }
            let pages = (copy["pages"] as? [Any])?.count ?? 0
            // Noted before sending: if the answer is lost, a relaunch still knows this version may be its own.
            let sending = (at ?? 0) + 1
            update(userId) { s in if !(s.unanswered ?? []).contains(sending) { s.unanswered = (s.unanswered ?? []) + [sending] } }
            switch await AccountController.shared.writeStoredCopy(body, pages: pages, prev: at, userId: userId) {
            case .saved:
                let version = (at ?? 0) + 1
                cached = (userId, version, copy)
                let first = Self.state(userId).logged != true
                update(userId) { $0.version = version; $0.unanswered = nil; $0.mine = mine; $0.savedAt = Date(); $0.status = .saved; $0.logged = true }
                // Once per account on this iPhone. The usage history is not in the copy, so this is not a change to save.
                if first, signedInId == userId { store.library.log("library_saved", ["kind": .string("first")]) }
                return
            case .conflict:
                // Another device saved that version: it is not this iPhone's.
                update(userId) { $0.unanswered?.removeAll { $0 == sending } }
                continue
            case .signedOut:
                // The write may have reached the account: the next save writes, whatever this library is.
                update(userId) { $0.mine = nil }
                return
            case .failed:
                // No answer (a timeout) can still mean the write landed: the next save writes, even when the
                // library is back to what was saved before, so the account never keeps an undone edit.
                update(userId) { $0.status = .failed; $0.mine = nil }
                return
            }
        }
        update(userId) { $0.status = .failed }
    }
}
