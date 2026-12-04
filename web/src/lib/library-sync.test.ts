import { describe, expect, it } from "vitest";
import { bringInto } from "@/engine/backup";
import { applyDelta, diffLibrary, type LibraryDelta } from "@/engine/delta";
import { emptyLibrary, logEvent } from "@/engine/library";
import type { Library, Page } from "@/engine/types";
import { CHANGE_STOPPED, LibrarySync, type JournalEntry, type LibraryChannel, type LibraryStorage } from "./library-sync";

// One shared "IndexedDB" (the library record plus journal entries) and one broadcast bus, as tabs see them.
function world(initial: Library = emptyLibrary()) {
  let stored: unknown = structuredClone(initial);
  const journal = new Map<string, { deltas: LibraryDelta[]; epoch?: string }>();
  const fail = { modify: false, journal: false };
  const log: string[] = [];
  const listeners = new Set<() => void>();
  const storage: LibraryStorage = {
    journal: async (key, deltas, epoch) => {
      log.push(`journal ${key}`);
      if (fail.journal) {
        fail.journal = false;
        // The failure arrives late, after any later put has already landed.
        await new Promise((r) => setTimeout(r, 5));
        throw new Error("QuotaExceededError");
      }
      journal.set(key, { deltas: structuredClone(deltas), epoch });
    },
    modify: async (fn) => {
      await Promise.resolve();
      const entries: JournalEntry[] = [...journal].map(([key, e]) => ({ key, deltas: structuredClone(e.deltas), epoch: e.epoch }));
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
    reset: async (lib) => {
      if (fail.modify) {
        fail.modify = false;
        await Promise.resolve();
        throw new Error("QuotaExceededError");
      }
      log.push("reset");
      stored = structuredClone(lib);
      journal.clear();
    },
  };
  const tab = (emit: (lib: Library) => void = () => undefined) => {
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
    const sync = new LibrarySync(storage, emit);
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
    orphan: (key: string, deltas: LibraryDelta[]) => journal.set(key, { deltas }),
    /** Another tab folds every journal entry right now. */
    foldElsewhere: () => {
      let lib = structuredClone(stored) as Library;
      for (const e of journal.values()) if (e.epoch === lib.webStudy?.resetId) lib = e.deltas.reduce(applyDelta, lib);
      stored = lib;
      journal.clear();
    },
    put: (lib: Library) => (stored = structuredClone(lib)),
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
    expect(w.log).toEqual([`journal ${a.sync.id}:0000000000`]);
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

  it("Reset is written without reading storage first, so a page closed right after keeps it", async () => {
    const w = world();
    const a = w.tab();
    await a.load();
    await a.sync.commitImport([page("p1", "Hash tables map keys to buckets with a hash function.")]);
    w.log.length = 0;
    void a.sync.replace(emptyLibrary());
    // Nothing waited on a read: the write is already handed to storage before the next tick.
    expect(w.log).toEqual(["reset"]);
    expect(w.stored().pages).toHaveLength(0);
  });

  it("a save made right after Reset is kept", async () => {
    const w = world();
    const a = w.tab();
    await a.load();
    await a.sync.commitImport([page("old", "Selection sort finds the smallest item and swaps it to the front.")]);
    void a.sync.replace(emptyLibrary());
    a.sync.update((l) => ({ ...l, pages: [page("new", "Insertion sort grows a sorted prefix one item at a time.")] }));
    await a.sync.settle();
    expect(w.stored().pages.map((p) => p.id)).toEqual(["new"]);
    expect(w.journalSize()).toBe(0);
  });

  it("an import queued before Reset stops instead of coming back after it", async () => {
    const w = world();
    const a = w.tab();
    await a.load();
    let heard = 0;
    a.sync.onReset(() => heard++);
    const saving = a.sync.commitImport([page("p1", "Counting sort tallies how often each key appears in the input.")]);
    const reset = a.sync.replace(emptyLibrary());
    expect(heard).toBe(1);
    await expect(saving).rejects.toThrow("Import stopped");
    await reset;
    expect(a.sync.latest.pages).toHaveLength(0);
    expect(w.stored().pages).toHaveLength(0);
  });

  it("a change another tab folded first is not replayed over that tab's later edit", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "Radix sort orders numbers digit by digit from the least significant.")] });
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    a.sync.update((l) => ({ ...l, pages: l.pages.map((p) => ({ ...p, heading: "A" })) }));
    await Promise.resolve();
    w.foldElsewhere();
    await a.sync.settle();
    await b.sync.settle();
    // B (now up to date) edits the same page after A's edit was folded.
    b.sync.update((l) => ({ ...l, pages: [...w.stored().pages.map((p) => ({ ...p, heading: "B" }))] }));
    await b.sync.settle();
    await tick();
    await a.sync.settle();
    expect(w.stored().pages[0].heading).toBe("B");
    expect(a.sync.latest.pages[0].heading).toBe("B");
  });

  it("a failed older save does not overwrite a newer edit of the same page", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "Bubble sort swaps neighbours until no swap is needed.")] });
    const a = w.tab();
    await a.load();
    w.failJournalOnce();
    a.sync.update((l) => ({ ...l, pages: l.pages.map((p) => ({ ...p, heading: "first" })) }));
    await Promise.resolve();
    a.sync.update((l) => ({ ...l, pages: l.pages.map((p) => ({ ...p, heading: "second" })) }));
    await a.sync.settle();
    await a.sync.settle();
    expect(w.stored().pages[0].heading).toBe("second");
    expect(a.sync.latest.pages[0].heading).toBe("second");
  });

  it("when a waiting change cannot be folded at load, the library still shows with it", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "Shell sort compares items far apart, then closer and closer.")] });
    const before = w.stored();
    w.orphan("gone:0000000000", [diffLibrary(before, { ...before, pages: [...before.pages, page("p2", "Heap sort builds a heap, then pops the largest item repeatedly.")] })!]);
    w.failModifyOnce();
    const lib = await w.tab().load();
    expect(lib.pages.map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(w.journalSize()).toBe(1);
  });
});

// Round-two review cases (GPT-6.2-Sol): a storage whose transactions and puts can be held open, to
// interleave tabs, Reset and failures the way a real browser can.
describe("LibrarySync under held transactions (spec 21)", () => {
  const p = (id: string, heading = id): Page => ({
    id,
    heading,
    projectId: null,
    kind: "note",
    text: `${id} descriptions of singular concepts keep these deterministic examples distinct.`,
    createdAt: "2026-12-02T10:00:00.000Z",
  });
  const gate = () => {
    let open!: () => void;
    const ready = new Promise<void>((r) => (open = r));
    return { ready, open };
  };
  function heldWorld(initial = emptyLibrary()) {
    let lib: Library = initial;
    const journal = new Map<string, JournalEntry>();
    let putHook: ((e: JournalEntry) => Promise<void>) | undefined;
    let beforeModify: (() => void) | undefined;
    let afterModify: (() => Promise<void>) | undefined;
    const storage: LibraryStorage = {
      journal: async (key, deltas, epoch) => {
        const entry = { key, deltas, epoch };
        await putHook?.(entry);
        journal.set(key, entry);
      },
      modify: async (fn) => {
        const entries = [...journal.values()];
        const before = structuredClone(lib);
        beforeModify?.();
        const next = fn(before, entries);
        if (!next) return { lib: before, folded: [] };
        lib = next;
        for (const e of entries) journal.delete(e.key);
        await afterModify?.();
        return { lib: structuredClone(lib), folded: entries.map((e) => e.key) };
      },
      reset: async (next) => {
        beforeModify?.();
        lib = next;
        journal.clear();
        await afterModify?.();
      },
    };
    return {
      tab: (emit: (l: Library) => void = () => undefined) => new LibrarySync(storage, emit),
      add: (a: LibrarySync, page: Page) => a.update((l) => ({ ...l, pages: [...l.pages, page] })),
      edit: (a: LibrarySync, id: string, heading: string) => a.update((l) => ({ ...l, pages: l.pages.map((x) => (x.id === id ? { ...x, heading } : x)) })),
      stored: () => lib,
      journal,
      afterModify: (h: typeof afterModify) => (afterModify = h),
      beforeModify: (h: typeof beforeModify) => (beforeModify = h),
      putHook: (h: typeof putHook) => (putHook = h),
    };
  }
  const listening = () => {
    let fire!: () => void;
    const ch: LibraryChannel = { post: () => undefined, listen: (cb) => ((fire = cb), () => undefined) };
    return { ch, fire: () => fire() };
  };

  it("keeps a post-Reset add and edit while an import from before the Reset is still queued", async () => {
    const w = heldWorld();
    const a = w.tab();
    await a.load();
    const held = gate();
    w.afterModify(() => held.ready);
    const blocker = a.commitImport([p("holding operation")]);
    await tick();
    const saving = a.commitImport([p("old")]).catch((e: Error) => e.message);
    const reset = a.replace(emptyLibrary());
    w.add(a, p("new"));
    await tick();
    w.afterModify(undefined);
    held.open();
    await blocker;
    expect(await saving).toBe("Import stopped");
    await reset;
    w.edit(a, "new", "new edited");
    await a.settle();
    expect(a.latest.pages.map((x) => x.heading)).toEqual(["new edited"]);
    expect(w.stored().pages.map((x) => x.heading)).toEqual(["new edited"]);
  });

  it("keeps a post-Reset save when a refresh from before the Reset runs after it", async () => {
    const w = heldWorld();
    const a = w.tab();
    const { ch, fire } = listening();
    await a.load(ch);
    const held = gate();
    w.afterModify(() => held.ready);
    const blocker = a.commitImport([p("holding operation")]);
    await tick();
    fire();
    const reset = a.replace(emptyLibrary());
    w.add(a, p("new"));
    await tick();
    w.afterModify(undefined);
    held.open();
    await Promise.all([blocker, reset]);
    await a.settle();
    expect(w.stored().pages.map((x) => x.id)).toEqual(["new"]);
  });

  it("keeps the newer edit when another tab folds it before the older put fails", async () => {
    const w = heldWorld({ ...emptyLibrary(), pages: [p("p")] });
    const a = w.tab();
    const b = w.tab();
    await a.load();
    const fail = gate();
    w.putHook(async (e) => {
      if (e.key.endsWith("0000000000")) {
        await fail.ready;
        throw new Error("put failed");
      }
    });
    w.edit(a, "p", "older");
    await tick();
    w.edit(a, "p", "newer");
    await tick();
    await b.load();
    expect(w.stored().pages[0].heading).toBe("newer");
    fail.open();
    await a.settle();
    expect(w.stored().pages[0].heading).toBe("newer");
    expect(a.latest.pages[0].heading).toBe("newer");
  });

  it("keeps an edit that another tab folded before the failed add it depends on was retried", async () => {
    const w = heldWorld();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    const fail = gate();
    w.putHook(async (e) => {
      if (e.key.endsWith("0000000000")) {
        await fail.ready;
        throw new Error("put failed");
      }
    });
    w.add(a, p("p", "created"));
    await tick();
    w.edit(a, "p", "edited");
    await tick();
    await b.load();
    expect(w.journal.size).toBe(0);
    fail.open();
    await a.settle();
    expect(w.stored().pages[0].heading).toBe("edited");
  });

  it("an import running in another tab stops after a Reset instead of filling the library again", async () => {
    const w = heldWorld();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    let stopped = false;
    b.onReset(() => (stopped = true));
    await a.replace(emptyLibrary());
    await expect(b.commitImport([p("pre-reset job finished after reset")])).rejects.toThrow("Import stopped");
    await b.settle();
    expect(stopped).toBe(true);
    expect(w.stored().pages).toEqual([]);
    // B's changes after it has seen the Reset are kept.
    w.add(b, p("after"));
    await b.settle();
    expect(w.stored().pages.map((x) => x.id)).toEqual(["after"]);
  });

  it("a change another tab made before it saw a Reset is dropped when folded after it", async () => {
    const w = heldWorld();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    await a.replace(emptyLibrary());
    w.add(b, p("stale"));
    await b.settle();
    expect(w.stored().pages).toEqual([]);
  });

  it("does not replay its own folded change over a later removal when the fold cannot be written", async () => {
    const before = { ...emptyLibrary(), pages: [p("p")] };
    const w = heldWorld(before);
    const shown: string[][] = [];
    const a = w.tab((l) => shown.push(l.pages.map((x) => x.id)));
    const { ch, fire } = listening();
    await a.load(ch);
    const held = gate();
    w.afterModify(() => held.ready);
    const blocker = a.commitImport([]);
    await tick();
    fire();
    w.add(a, p("added"));
    await tick();
    const added = { ...before, pages: [...before.pages, p("added")] };
    w.journal.set("peer", { key: "peer", deltas: [diffLibrary(added, before)!] });
    w.beforeModify(() => {
      w.beforeModify(undefined);
      throw new Error("quota");
    });
    w.afterModify(undefined);
    held.open();
    await blocker;
    shown.length = 0;
    await a.settle();
    expect(w.stored().pages.map((x) => x.id)).toEqual(["p"]);
    expect(shown).not.toContainEqual(["p", "added"]);
  });

  it("reads a journal entry left in the first format", async () => {
    const w = heldWorld({ ...emptyLibrary(), pages: [p("existing")] });
    const old = { pages: { upsert: [p("orphan")], remove: [] } } as unknown as LibraryDelta;
    w.journal.set("old:0000000000", { key: "old:0000000000", deltas: [old] });
    const lib = await w.tab().load();
    expect(lib.pages.map((x) => x.id)).toEqual(["existing", "orphan"]);
  });

  it("keeps dependent edits in order when both puts land", async () => {
    const w = heldWorld();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    w.add(a, p("p", "created"));
    await tick();
    w.edit(a, "p", "edited");
    await tick();
    await b.load();
    expect(w.stored().pages[0].heading).toBe("edited");
  });

  // Round three.
  const failNext = (w: ReturnType<typeof heldWorld>) =>
    w.beforeModify(() => {
      w.beforeModify(undefined);
      throw new Error("QuotaExceededError");
    });

  it("a Reset whose write failed is written by the next save, and that save is kept", async () => {
    const w = heldWorld({ ...emptyLibrary(), pages: [p("old")] });
    const a = w.tab();
    await a.load();
    failNext(w);
    await a.replace(emptyLibrary());
    expect(w.stored().pages.map((x) => x.id)).toEqual(["old"]);
    w.add(a, p("after"));
    await a.settle();
    expect(w.stored().pages.map((x) => x.id)).toEqual(["after"]);
    expect(a.latest.pages.map((x) => x.id)).toEqual(["after"]);
  });

  it("a failed change whose first retry also failed is written once storage works again", async () => {
    const w = heldWorld();
    const a = w.tab();
    await a.load();
    w.putHook(async (e) => {
      if (e.key.endsWith("0000000000")) throw new Error("put failed");
    });
    failNext(w);
    w.add(a, p("first"));
    await tick();
    await tick();
    w.putHook(undefined);
    const healthy = Array.from({ length: 12 }, (_, i) => `healthy${i}`);
    for (const id of healthy) {
      w.add(a, p(id));
      await tick();
    }
    // No settle(): the page could close now, so the later saves must already have written it.
    await new Promise((r) => setTimeout(r, 20));
    expect(w.stored().pages.map((x) => x.id).sort()).toEqual(["first", ...healthy].sort());
  });

  it("recovering a failed change does not undo another tab's newer edit of a different record", async () => {
    const w = heldWorld({ ...emptyLibrary(), pages: [p("P", "orig")] });
    const a = w.tab();
    const b = w.tab();
    await a.load();
    const fail = gate();
    w.putHook(async (e) => {
      if (e.key === `${a.id}:0000000000`) {
        await fail.ready;
        throw new Error("put failed");
      }
    });
    w.add(a, p("Q"));
    await tick();
    w.edit(a, "P", "A");
    await tick();
    await b.load();
    w.edit(b, "P", "B");
    await b.settle();
    fail.open();
    await a.settle();
    expect(w.stored().pages.find((x) => x.id === "P")!.heading).toBe("B");
    expect(w.stored().pages.some((x) => x.id === "Q")).toBe(true);
  });

  it("recovering a failed change does not bring back a record another tab deleted", async () => {
    const w = heldWorld();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    const fail = gate();
    w.putHook(async (e) => {
      if (e.key === `${a.id}:0000000000`) {
        await fail.ready;
        throw new Error("put failed");
      }
    });
    w.add(a, p("Q"));
    await tick();
    w.add(a, p("P"));
    await tick();
    await b.load();
    b.update((l) => ({ ...l, pages: l.pages.filter((x) => x.id !== "P") }));
    await b.settle();
    fail.open();
    await a.settle();
    expect(w.stored().pages.map((x) => x.id)).toEqual(["Q"]);
  });

  // Round five: IndexedDB runs this tab's Reset, then another tab's Reset and save, then a fold this
  // tab asked for while its Reset was still being written.
  it("a fold asked for during this tab's Reset does not write it again over another tab's later Reset", async () => {
    let stored: Library = emptyLibrary();
    const journal = new Map<string, JournalEntry>();
    let hold: Promise<void> | null = null;
    let putHold: Promise<void> | null = null;
    const resetWrite = gate();
    const storage: LibraryStorage = {
      journal: async (key, deltas, epoch) => {
        if (putHold) await putHold;
        journal.set(key, { key, deltas, epoch });
      },
      modify: async (fn) => {
        if (hold) await hold;
        const entries = [...journal.values()];
        const next = fn(structuredClone(stored), entries);
        if (!next) return { lib: stored, folded: [] };
        stored = next;
        for (const e of entries) journal.delete(e.key);
        return { lib: next, folded: entries.map((e) => e.key) };
      },
      reset: async (lib) => {
        stored = lib;
        journal.clear();
        await resetWrite.ready;
      },
    };
    const a = new LibrarySync(storage, () => undefined);
    await a.load();
    const fold = gate();
    const put = gate();
    hold = fold.ready;
    putHold = put.ready;
    // A save is under way (its put not done yet) when this tab Resets; it then asks for a fold.
    a.update((l) => ({ ...l, pages: [p("before")] }));
    await tick();
    const reset = a.replace(emptyLibrary());
    put.open();
    await tick();
    // The other tab's Reset and its save land next.
    const theirs: Library = { ...emptyLibrary(), webStudy: { schema: 1, resetId: "theirs" } };
    stored = theirs;
    const d = diffLibrary(theirs, { ...theirs, pages: [p("after their reset")] })!;
    journal.set("other:0000000000", { key: "other:0000000000", deltas: [d], epoch: "theirs" });
    resetWrite.open();
    await reset;
    fold.open();
    await a.settle();
    expect(stored.webStudy?.resetId).toBe("theirs");
    expect(stored.pages.map((x) => x.id)).toEqual(["after their reset"]);
  });
});

describe("commitChange (spec 23)", () => {
  // Files every page still in the inbox into one set: the second tab to commit finds none left.
  const file = (setId: string) => (l: Library): Library => {
    const free = l.pages.filter((p) => p.projectId === null);
    if (!free.length) return l;
    return { ...l, pages: l.pages.map((p) => (p.projectId === null ? { ...p, projectId: setId } : p)) };
  };

  it("two tabs filing the same pages file them once, into the first set", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "Quicksort partitions around a pivot.")] });
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    // Both began while the page was free; both commit.
    const [la, lb] = await Promise.all([a.sync.commitChange(file("A"), a.sync.resetEpoch), b.sync.commitChange(file("B"), b.sync.resetEpoch)]);
    expect(w.stored().pages.map((p) => p.projectId)).toEqual(["A"]);
    expect(la.pages[0].projectId).toBe("A");
    expect(lb.pages[0].projectId).toBe("A");
  });

  it("keeps this tab's newer change that is not stored yet", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "A stack is last in, first out.")] });
    const a = w.tab();
    await a.load();
    a.sync.update((l) => logEvent(l, "paywall_view"));
    const out = await a.sync.commitChange(file("A"), a.sync.resetEpoch);
    expect(out.events.map((e) => e.name)).toEqual(["paywall_view"]);
    await a.sync.settle();
    expect(w.stored().pages[0].projectId).toBe("A");
    expect(w.stored().events.map((e) => e.name)).toEqual(["paywall_view"]);
  });

  it("stops after a Reset in another tab, and writes nothing", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "A queue is first in, first out.")] });
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    const since = a.sync.resetEpoch;
    await b.sync.replace(emptyLibrary());
    await expect(a.sync.commitChange(file("A"), since)).rejects.toThrow(CHANGE_STOPPED);
    expect(w.stored().pages).toEqual([]);
  });

  it("an edit whose put fails in the same tick as a filing is written first, and the filing stays", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "A deque adds and removes at both ends.")] });
    const a = w.tab();
    await a.load();
    w.failJournalOnce();
    a.sync.update((l) => ({ ...l, pages: l.pages.map((p) => ({ ...p, heading: "Deques" })) }));
    await a.sync.commitChange(file("A"), a.sync.resetEpoch);
    await a.sync.settle();
    expect(w.stored().pages[0]).toMatchObject({ heading: "Deques", projectId: "A" });
    expect(a.sync.latest.pages[0]).toMatchObject({ heading: "Deques", projectId: "A" });
  });

  it("a filing queued in the same tick as a discard whose put fails sees the discard first", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "A graph is nodes joined by edges.")] });
    const a = w.tab();
    await a.load();
    w.failJournalOnce();
    a.sync.update((l) => ({ ...l, pages: [] }));
    const fileAndLog = (l: Library) => (l.pages.some((p) => p.projectId === null) ? logEvent(file("A")(l), "filed") : l);
    await a.sync.commitChange(fileAndLog, a.sync.resetEpoch);
    await a.sync.settle();
    expect(w.stored().pages).toEqual([]);
    expect(w.stored().events.map((e) => e.name)).toEqual([]);
  });

  it("a stale tab's edit of a page does not unfile it", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "A trie stores strings by their prefixes.")] });
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    await a.sync.commitChange(file("A"), a.sync.resetEpoch);
    // Tab B renames the page before it has re-read.
    b.sync.update((l) => ({ ...l, pages: l.pages.map((p) => ({ ...p, heading: "Tries" })) }));
    await b.sync.settle();
    await tick();
    expect(w.stored().pages[0]).toMatchObject({ heading: "Tries", projectId: "A" });
  });

  it("stops after a Reset in the same tab", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p1", "A heap keeps the smallest item on top.")] });
    const a = w.tab();
    await a.load();
    const since = a.sync.resetEpoch;
    void a.sync.replace(emptyLibrary());
    await expect(a.sync.commitChange(file("A"), since)).rejects.toThrow(CHANGE_STOPPED);
    await a.sync.settle();
    expect(w.stored().pages).toEqual([]);
  });
});

describe("bringing in the account's copy (spec 29)", () => {
  const copy = { ...emptyLibrary(), pages: [page("p1", "Old words from the account."), page("p2", "From another device.")] };

  it("never replaces another tab's newer edit of a page the account's copy also has", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    const since = b.sync.resetEpoch;
    // Tab A brings the copy in and edits a page; tab B has not heard of either yet.
    await a.sync.commitChange((s) => bringInto(s, copy, "first").lib, a.sync.resetEpoch);
    a.sync.update((l) => ({ ...l, pages: l.pages.map((p) => (p.id === "p1" ? { ...p, text: "Edited in tab A." } : p)) }));
    await a.sync.settle();
    let added = null as null | ReturnType<typeof bringInto>["added"];
    await b.sync.commitChange((s) => {
      const r = bringInto(s, copy, "first");
      added = r.added;
      return r.lib;
    }, since);
    await b.sync.settle();
    expect(added).toEqual({ projects: 0, pages: 0, lessons: 0, cards: 0 });
    expect(w.stored().pages.find((p) => p.id === "p1")?.text).toBe("Edited in tab A.");
    expect(b.sync.latest.pages.find((p) => p.id === "p1")?.text).toBe("Edited in tab A.");
  });

  it("reads what every tab stored for a save without writing or showing a change", async () => {
    const w = world();
    let shown = 0;
    const a = w.tab(() => shown++);
    const b = w.tab();
    await a.load();
    await b.load();
    b.sync.update((l) => ({ ...l, pages: [page("p5", "Saved in tab B.")] }));
    await b.sync.settle();
    a.sync.update((l) => ({ ...l, pages: [...l.pages, page("p6", "Typed in tab A.")] }));
    await tick();
    await tick();
    const before = shown;
    const writes = w.log.length;
    const read = await a.sync.readStored(a.sync.resetEpoch);
    await tick();
    expect(read.pages.map((p) => p.id).sort()).toEqual(["p5", "p6"]);
    expect(shown).toBe(before);
    expect(w.log.slice(writes).filter((l) => l === "fold" || l === "reset")).toEqual([]);
  });

  it("stops a save's read after another tab's Reset, before this tab has heard of it", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p9", "Not saved to the account yet.")] });
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    const since = a.sync.resetEpoch;
    await b.sync.replace(emptyLibrary());
    await expect(a.sync.readStored(since)).rejects.toThrow(CHANGE_STOPPED);
    await tick();
    await tick();
    expect(a.sync.latest.pages).toEqual([]);
  });

  it("brings in nothing after a Reset made while the copy was being read", async () => {
    const w = world({ ...emptyLibrary(), pages: [page("p9", "Kept until the Reset.")] });
    const a = w.tab();
    const b = w.tab();
    await a.load();
    await b.load();
    const since = a.sync.resetEpoch;
    await b.sync.replace(emptyLibrary());
    await expect(a.sync.commitChange((s) => bringInto(s, copy, "again").lib, since)).rejects.toThrow(CHANGE_STOPPED);
    expect(w.stored().pages).toEqual([]);
  });
});
