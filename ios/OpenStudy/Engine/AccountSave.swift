import CryptoKit
import Foundation

// MARK: - The library saved to the account from the iPhone (spec 29, on the iPhone in spec 35)

/// The copy of the library the iPhone saves to the account. Pure, so it can be tested.
///
/// It is this iPhone's library in its backup form (no picture files, no usage history), plus everything
/// only the account's copy has, so a save never drops another device's work: projects, pages, lessons and
/// cards this iPhone doesn't have (picture cards too), and every field the iPhone doesn't read, as the
/// copy has it (a field the web added later, a page still waiting to be built). Where both have the same
/// record, this iPhone's version wins.
public enum AccountSave {
    /// A copy over this size (bytes of JSON) is not saved.
    public static let limit = 8_000_000

    /// The keys the iPhone reads and writes for each part of the library. Any other key in the account's
    /// copy is kept as it is.
    static let modeled: [String: Set<String>] = [
        "library": Set(Library.CodingKeys.allCases.map(\.rawValue)),
        "profile": Set(Profile.CodingKeys.allCases.map(\.rawValue)),
        "stats": Set(Stats.CodingKeys.allCases.map(\.rawValue)),
        "projects": Set(Project.CodingKeys.allCases.map(\.rawValue)),
        // A page brought in before the iPhone read `sourceTitle` or `setFrom` doesn't have it here, so the copy's stays.
        "pages": Set(Page.CodingKeys.allCases.map(\.rawValue)).subtracting(["sourceTitle", "setFrom"]),
        "lessons": Set(Lesson.CodingKeys.allCases.map(\.rawValue)),
        "cards": Set(Card.CodingKeys.allCases.map(\.rawValue)),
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

    /// Tells whether the library changed since this iPhone last saved it, without keeping it.
    public static func fingerprint(_ lib: Library) -> String {
        guard let data = try? backupForm(lib).encoded() else { return "" }
        return "\(data.count):" + SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    public enum Failure: Error, Equatable { case unreadable }

    /// The copy to save: this library over the account's copy (`base`, as JSON; nil when there is none).
    /// Throws when the account's copy can't be read as a library, so it is never replaced by a guess.
    public static func copy(_ lib: Library, over base: [String: Any]?) throws -> [String: Any] {
        var mine = backupForm(lib)
        if let base {
            guard JSONSerialization.isValidJSONObject(base), let data = try? JSONSerialization.data(withJSONObject: base),
                  var theirs = try? Library.decode(data) else { throw Failure.unreadable }
            // Profile and stats merge as an import does (XP and the days studied, spec 27); records are
            // added below, as the copy has them.
            theirs.projects = []; theirs.pages = []; theirs.lessons = []; theirs.cards = []; theirs.events = []
            mine.mergeProfileAndStats(theirs)
        }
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
            // What only the account's copy has, as it has it (all of it, the same id twice included).
            for r in theirList where !((r["id"] as? String).map(ids.contains) ?? false) { merged.append(r) }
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
