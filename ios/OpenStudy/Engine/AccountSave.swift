import CryptoKit
import Foundation

/// The iPhone's account backup format and the decisions for live sync (specs 35 and 52).
public enum AccountSave {
    /// A copy over this size (bytes of JSON) is not saved.
    public static let limit = 8_000_000

    /// The keys the iPhone reads and writes for each part of the library. Any other key in the account's
    /// copy is kept as it is.
    static let modeled: [String: Set<String>] = [
        "library": Set(Library.CodingKeys.allCases.map(\.rawValue)),
        "profile": Set(Profile.CodingKeys.allCases.map(\.rawValue)),
        "stats": Set(Stats.CodingKeys.allCases.map(\.rawValue)),
        // Written lessons (spec 54) synced to an older build lost their extra fields here, so the copy's stay
        // unless this library has them too.
        "projects": Set(Project.CodingKeys.allCases.map(\.rawValue)).subtracting(["about", "written"]),
        // A page brought in before the iPhone read `sourceTitle` or `setFrom` doesn't have it here, so the copy's stays.
        "pages": Set(Page.CodingKeys.allCases.map(\.rawValue)).subtracting(["sourceTitle", "setFrom"]),
        "lessons": Set(Lesson.CodingKeys.allCases.map(\.rawValue)).subtracting(["by", "idea", "teach", "textAt", "quote", "pageIds", "more", "links"]),
        "cards": Set(Card.CodingKeys.allCases.map(\.rawValue)).subtracting(["by", "form", "why", "hint", "points", "linkId", "bad", "answered"]),
        "srs": Set(Srs.CodingKeys.allCases.map(\.rawValue)),
        "words": Set(WordEntry.CodingKeys.allCases.map(\.rawValue)),
    ]
    static let collections = ["projects", "pages", "lessons", "cards"]

    /// This library as the account keeps it: no picture files (they stay on this iPhone) and no usage
    /// history (it leaves the iPhone only as Settings allows, spec 12.3).
    public static func backupForm(_ lib: Library) -> Library {
        var copy = lib
        copy.events = []
        copy.pages = copy.pages.map { var p = $0; p.image = nil; return p }
        return copy
    }

    /// Compares the library with the last sync without storing another copy of it.
    public static func fingerprint(_ lib: Library) -> String {
        guard let data = try? backupForm(lib).encoded() else { return "" }
        return fingerprint(data)
    }

    static func fingerprint(_ data: Data) -> String {
        "\(data.count):" + SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    enum SyncStep: Equatable {
        case nothing, take, merge, write
    }

    /// This iPhone's stored cursor for one account. Optional fields read older saved state.
    struct DeviceState: Codable, Equatable {
        var version: Int?
        var mine: String?
        var savedAt: Date?
        var status: Status?
        var logged: Bool?
        /// Versions sent without a definitive reply, with body fingerprints for new writes.
        var unanswered: [Int]?
        var unansweredBodies: [Int: String]?
        var unansweredGeneration: Int?
        var tookCopy: Bool?
        var resetPending: Bool?
        /// A cursor from before live sync, or from before a local Reset, is not a shared baseline.
        var generation: Int?

        func step(version remote: Int?, fingerprint: String, generation: Int, ownUnanswered: Bool = false) -> SyncStep {
            if resetPending == true { return .write }
            let current = self.generation == generation
            if remote != nil, (!current || remote != version), !ownUnanswered {
                return current && fingerprint == mine ? .take : .merge
            }
            if current, fingerprint == mine, remote == version, !ownUnanswered { return .nothing }
            return .write
        }

        mutating func recordWrite(version: Int, fingerprint: String, generation: Int, clearReset: Bool, now: Date = Date()) {
            self.version = version
            mine = fingerprint
            self.generation = generation
            savedAt = now
            status = .saved
            logged = true
            tookCopy = false
            unanswered = nil
            unansweredBodies = nil
            unansweredGeneration = nil
            if clearReset { resetPending = nil }
        }
    }

    public enum Failure: Error, Equatable { case unreadable }

    /// The legacy union copy from spec 35, including records only the account has.
    /// Throws when the account's copy can't be read as a library, so it is never replaced by a guess.
    public static func copy(_ lib: Library, over base: [String: Any]?) throws -> [String: Any] {
        var mine = backupForm(lib)
        if let base {
            mine.mergeProfileAndStats(try decode(base))
        }
        return try preservingUnread(in: mine, over: base) { _, _ in true }
    }

    /// Spec 52 writes the synced library exactly. The only account-only records it keeps are
    /// picture cards whose set and page are still on this iPhone.
    public static func exactCopy(_ lib: Library, over base: [String: Any]?) throws -> [String: Any] {
        if let base { _ = try decode(base) }
        let projects = Set(lib.projects.map(\.id))
        let pages = Set(lib.pages.map(\.id))
        return try preservingUnread(in: backupForm(lib), over: base) { part, record in
            guard part == "cards", record["kind"] as? String == "picture",
                  let id = record["projectId"] as? String, projects.contains(id) else { return false }
            // A picture card whose page this iPhone deleted goes with it.
            return (record["pageId"] as? String).map(pages.contains) ?? true
        }
    }

    static func decode(_ json: [String: Any]) throws -> Library {
        guard JSONSerialization.isValidJSONObject(json),
              let data = try? JSONSerialization.data(withJSONObject: json),
              let library = try? Library.decode(data) else { throw Failure.unreadable }
        return library
    }

    private static func preservingUnread(
        in mine: Library, over base: [String: Any]?, keepAccountOnly: (String, [String: Any]) -> Bool
    ) throws -> [String: Any] {
        guard let data = try? mine.encoded(), var out = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            throw Failure.unreadable
        }
        guard let base else { return out }
        keepUnread(&out, from: base, modeled: modeled["library"]!)
        for part in ["profile", "stats"] {
            if var mineObj = out[part] as? [String: Any], let theirs = base[part] as? [String: Any] {
                keepUnread(&mineObj, from: theirs, modeled: modeled[part]!)
                out[part] = mineObj
            }
        }
        for part in collections {
            let mineList = out[part] as? [[String: Any]] ?? []
            let theirList = (base[part] as? [Any] ?? []).compactMap { $0 as? [String: Any] }
            // Every record the copy has under an id, in its order: a copy can hold the same id twice.
            var theirById: [String: [[String: Any]]] = [:]
            for r in theirList { if let id = r["id"] as? String { theirById[id, default: []].append(r) } }
            var ids = Set<String>()
            var merged: [[String: Any]] = mineList.map { r in
                var r = r
                guard let id = r["id"] as? String else { return r }
                ids.insert(id)
                for theirs in theirById[id] ?? [] {
                    keepUnread(&r, from: theirs, modeled: modeled[part]!)
                    keepUnreadInside(&r, from: theirs, part: part)
                }
                return r
            }
            for r in theirList where !((r["id"] as? String).map(ids.contains) ?? false) && keepAccountOnly(part, r) {
                merged.append(r)
            }
            out[part] = merged
        }
        return out
    }

    /// Inside a record: a card's schedule, and each entry of a word-list page (matched by its term, the
    /// first not matched yet), keep what the iPhone doesn't read in them. Entries this iPhone removed stay removed.
    static func keepUnreadInside(_ r: inout [String: Any], from theirs: [String: Any], part: String) {
        if part == "cards", var srs = r["srs"] as? [String: Any], let theirSrs = theirs["srs"] as? [String: Any] {
            keepUnread(&srs, from: theirSrs, modeled: modeled["srs"]!)
            r["srs"] = srs
        }
        if part == "pages", var words = r["words"] as? [[String: Any]], let theirWords = theirs["words"] as? [Any] {
            let entries = theirWords.map { $0 as? [String: Any] }
            var used = Set<Int>()
            for i in words.indices {
                guard let term = words[i]["term"] as? String,
                      let j = entries.indices.first(where: { !used.contains($0) && entries[$0]?["term"] as? String == term }),
                      let entry = entries[j] else { continue }
                used.insert(j)
                keepUnread(&words[i], from: entry, modeled: modeled["words"]!)
            }
            r["words"] = words
        }
    }

    /// Adds the keys of `theirs` the iPhone doesn't read, unless `mine` already has them.
    static func keepUnread(_ mine: inout [String: Any], from theirs: [String: Any], modeled: Set<String>) {
        for (k, v) in theirs where !modeled.contains(k) && mine[k] == nil { mine[k] = v }
    }

    /// The copy as JSON to send, or nil when it is over the limit.
    public static func body(_ copy: [String: Any]) -> Data? {
        guard let data = try? JSONSerialization.data(withJSONObject: copy, options: [.sortedKeys]), data.count <= limit else { return nil }
        return data
    }

    /// Profile's line about this iPhone's last save to the account (spec 29).
    public enum Status: String, Codable { case saved, tooLarge = "too_large", failed }
    public static func savedLine(_ status: Status?, savedAt: Date?, now: Date = Date()) -> String {
        switch status {
        case .tooLarge: return "Your library is too large to save to your account (over 8 MB)."
        case .failed: return "Your library is not saved to your account yet. It tries again after the next change."
        case .saved?:
            guard let savedAt else { return "Your library is saved to your account soon after each change." }
            let minutes = Int(now.timeIntervalSince(savedAt) / 60)
            func plural(_ n: Int, _ unit: String) -> String { "\(n) \(unit)\(n == 1 ? "" : "s")" }
            let when: String
            if minutes < 1 { when = "just now" }
            else if minutes < 60 { when = "\(plural(minutes, "minute")) ago" }
            else if minutes < 24 * 60 { when = "\(plural(minutes / 60, "hour")) ago" }
            else {
                let f = DateFormatter()
                f.locale = Locale(identifier: "en_US_POSIX")
                f.setLocalizedDateFormatFromTemplate("MMMMd")
                when = "on \(f.string(from: savedAt))"
            }
            return "Your library is saved to your account. Saved \(when)."
        case nil:
            return "Your library is saved to your account soon after each change."
        }
    }
}
