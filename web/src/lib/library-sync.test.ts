import { describe, expect, it } from "vitest";
import { diffLibrary, type LibraryDelta } from "@/engine/delta";
import { emptyLibrary, logEvent } from "@/engine/library";
import type { Library, Page } from "@/engine/types";
import { LibrarySync, type JournalEntry, type LibraryChannel, type LibraryStorage } from "./library-sync";

// One shared "IndexedDB" (the library record plus journal entries) and one broadcast bus, as tabs see them.
function world(initial: Library = emptyLibrary()) {
  let stored: unknown = structuredClone(initial);
  const journal = new Map<string, LibraryDelta[]>();
  const fail = { modify: false, journal: false };
  const log: string[] = [];
  const listeners = new Set<() => void>();
  const storage: LibraryStorage = {
    read: async () => structuredClone(stored),
    journal: async (key, deltas) => {
      log.push(`journal ${key}`);
      if (fail.journal) {
        fail.journal = false;
        throw new Error("QuotaExceededError");
      }
      journal.set(key, structuredClone(deltas));
    },
    journalSize: async () => journal.size,
    modify: async (fn) => {
      await Promise.resolve();
      const entries: JournalEntry[] = [...journal].map(([key, deltas]) => ({ key, deltas: structuredClone(deltas) }));
      const out = fn(structuredClone(stored), entries);
      if (fail.modify) {
        fail.modify = false;
        throw new Error("QuotaExceededError");
      }
      if (!out) return { lib: structuredClone(stored) as Library, folded: [] };
      log.push("fold");
      stored = structuredClone(out);
      for (const e of entries) journal.delete(e.key);
      return { lib: out, folded: entries.map((e) => e.key) };
    },
  };
  const tab = () => {
    let mine: (() => void) | null = null;
    const channel: LibraryChannel = {
      post: () => {
        for (const l of listeners) if (l !== mine) queueMicrotask(l);
      },
      listen: (cb) => {
        mine = cb;
        listeners.add(cb);
        return () => void listeners.delete(cb);
      },
    };
    const sync = new LibrarySync(storage, () => undefined);
    return { sync, load: () => sync.load(channel) };
  };
  return {
    tab,
    stored: () => stored as Library,
    journalSize: () => journal.size,
    log,
    failJournalOnce: () => (fail.journal = true),
    failModifyOnce: () => (fail.modify = true),
    /** A page closed after its journal put but before the fold. */
    orphan: (key: string, deltas: LibraryDelta[]) => journal.set(key, deltas),
  };
}

const page = (id: string, text: string): Page => ({ id, projectId: null, kind: "note", text, createdAt: "2026-12-02T10:00:00.000Z" });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("LibrarySync (spec 21)", () => {
  it("puts a change in the journal in the same tick it is made, then folds it in", async () => {
    const w = world();
    const a = w.tab();
    await a.load();
    a.sync.update((l) => logEvent(l, "paywall_view"));
    await Promise.resolve();
    expect(w.log).toEqual([`journal ${a.sync.id}:000000`]);
    await a.sync.settle();
    expect(w.journalSize()).toBe(0);
    expect(w.stored().events.map((e) => e.name)).toEqual(["paywall_view"]);
  });

  it("a stale tab's edit does not overwrite pages another tab imported", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    // A imports while B sits on its old copy, then B logs an event.
    await a.sync.commitImport([page("p1", "Merge sort splits the list in half and merges the sorted halves back.")], { hash: "h1" });
    b.sync.update((l) => logEvent(l, "paywall_view"));
    await b.sync.settle();
    await a.sync.settle();
    expect(w.stored().pages.map((p) => p.id)).toEqual(["p1"]);
    expect(w.stored().events.map((e) => e.name)).toEqual(["paywall_view"]);
    expect(w.stored().webStudy!.imports!.h1.pageIds).toEqual(["p1"]);
  });

  it("the other tab refreshes and keeps its own unfolded change on top", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    await a.sync.commitImport([page("p1", "A heap keeps the smallest item at the root of a binary tree.")]);
    await tick();
    await b.sync.settle();
    expect(b.sync.latest.pages.map((p) => p.id)).toEqual(["p1"]);
    b.sync.update((l) => ({ ...l, pages: l.pages.map((p) => ({ ...p, projectId: "set1" })) }));
    await b.sync.settle();
    expect(w.stored().pages[0].projectId).toBe("set1");
  });

  it("two tabs importing the same file save it once", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    const text = "Dijkstra's algorithm finds shortest paths from one source when edge weights are not negative.";
    const [ra, rb] = await Promise.all([a.sync.commitImport([page("a1", text)], { hash: "same" }), b.sync.commitImport([page("b1", text)], { hash: "same" })]);
    expect(ra.added.length + rb.added.length).toBe(1);
    expect(w.stored().pages).toHaveLength(1);
  });

  it("a change journaled by a page that closed before folding it is folded in by the next tab", async () => {
    const w = world();
    const before = emptyLibrary();
    const after = { ...logEvent(before, "fact_remembered"), pages: [page("j1", "Topological sort orders a directed acyclic graph so every edge points forward.")] };
    w.orphan("gone:000000", [diffLibrary(before, after)!]);
    const a = w.tab();
    const lib = await a.load();
    expect(lib.pages.map((p) => p.id)).toEqual(["j1"]);
    expect(w.stored().pages.map((p) => p.id)).toEqual(["j1"]);
    expect(w.journalSize()).toBe(0);
    // Folding the same entry twice adds nothing.
    w.orphan("dup:000000", [diffLibrary(before, after)!]);
    await w.tab().load();
    expect(w.stored().events).toHaveLength(1);
    expect(w.stored().pages).toHaveLength(1);
  });

  it("an open tab shows another tab's change once it is folded", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    a.sync.update((l) => ({ ...l, pages: [page("x1", "Bellman-Ford handles negative edge weights by relaxing every edge repeatedly.")] }));
    await a.sync.settle();
    await tick();
    await b.sync.settle();
    expect(b.sync.latest.pages.map((p) => p.id)).toEqual(["x1"]);
  });

  it("a failed journal put keeps the change and writes it straight into the library", async () => {
    const w = world();
    const a = w.tab();
    await a.load();
    w.failJournalOnce();
    a.sync.update((l) => logEvent(l, "app_open"));
    await a.sync.settle();
    expect(w.stored().events.map((e) => e.name)).toEqual(["app_open"]);
  });

  it("a failed import save is reported and nothing is counted", async () => {
    const w = world();
    const a = w.tab();
    await a.load();
    w.failModifyOnce();
    await expect(a.sync.commitImport([page("p1", "Quicksort picks a pivot and partitions the list around it.")], { hash: "h" })).rejects.toThrow("Quota");
    expect(w.stored().pages).toHaveLength(0);
    expect(a.sync.latest.pages).toHaveLength(0);
    const r = await a.sync.commitImport([page("p1", "Quicksort picks a pivot and partitions the list around it.")], { hash: "h" });
    expect(r.added).toHaveLength(1);
  });

  it("a failed fold leaves the change in the journal for the next fold", async () => {
    const w = world();
    const a = w.tab();
    await a.load();
    w.failModifyOnce();
    a.sync.update((l) => logEvent(l, "app_open"));
    await a.sync.settle().catch(() => undefined);
    await a.sync.settle();
    expect(w.stored().events.map((e) => e.name)).toEqual(["app_open"]);
    expect(w.journalSize()).toBe(0);
  });

  it("replace (Reset) writes the whole library and clears the journal", async () => {
    const w = world();
    const a = w.tab();
    await a.load();
    await a.sync.commitImport([page("p1", "Hash tables map keys to buckets with a hash function.")]);
    w.orphan("other:000000", [{ events: { append: [{ t: "2026-12-02T00:00:00Z", name: "x" }] } }]);
    await a.sync.replace(emptyLibrary());
    expect(w.stored().pages).toHaveLength(0);
    expect(w.journalSize()).toBe(0);
  });
});
