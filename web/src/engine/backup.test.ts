import { describe, expect, it } from "vitest";
import { accountCopy, bringIn, broughtInLine, saveCopy, savedLine, type AccountStore } from "./backup";
import { emptyLibrary, exportLibrary, logEvent } from "./library";
import type { Card, Lesson, Library, Page, Project } from "./types";

const project = (id: string, title = id): Project => ({ id, title, color: "blue", createdAt: "2026-12-01T00:00:00.000Z", focus: "ideas", quotesAsked: false }) as Project;
const page = (id: string, text = id, extra: Partial<Page> = {}): Page => ({ id, projectId: "p1", kind: "text", text, ...extra }) as Page;
const lesson = (id: string, level = 1): Lesson => ({ id, projectId: "p1", title: id, summary: "", kind: "theme", order: 0, level, sessions: 0 });
const card = (id: string): Card => ({ id, lessonId: "l1", projectId: "p1", kind: "fact", statement: id }) as Card;
const lib = (o: Partial<Library>): Library => ({ ...emptyLibrary(), ...o });

/** The account's copy in memory, with a hook to let another device save just before this one writes. */
function memoryStore(start: { library: Library; version: number } | null = null) {
  const m = {
    row: start,
    reads: 0,
    writes: 0,
    beforeWrite: undefined as (() => void) | undefined,
  };
  const store: AccountStore = {
    async version() {
      return m.row?.version ?? null;
    },
    async read() {
      m.reads++;
      return m.row ? { library: structuredClone(m.row.library), version: m.row.version } : null;
    },
    async write(copy, prev) {
      m.writes++;
      m.beforeWrite?.();
      if ((m.row?.version ?? null) !== prev) return false;
      m.row = { library: structuredClone(copy), version: (prev ?? 0) + 1 };
      return true;
    },
  };
  return { m, store };
}

describe("bringIn (spec 29)", () => {
  it("adds only the records this device does not have, and never the copy's events", () => {
    const here = lib({ projects: [project("p1", "Mine")], pages: [page("a", "mine")], lessons: [lesson("l1", 3)], cards: [card("c1")] });
    const copy = logEvent(
      lib({ projects: [project("p1", "Theirs"), project("p2")], pages: [page("a", "theirs"), page("b")], lessons: [lesson("l1", 1), lesson("l2")], cards: [card("c1"), card("c2"), card("c3")] }),
      "app_open",
    );
    const { lib: out, added } = bringIn(here, copy);
    expect(added).toEqual({ projects: 1, pages: 1, lessons: 1, cards: 2 });
    expect(out.projects.find((p) => p.id === "p1")!.title).toBe("Mine");
    expect(out.pages.find((p) => p.id === "a")!.text).toBe("mine");
    expect(out.lessons.find((l) => l.id === "l1")!.level).toBe(3);
    expect(out.pages.map((p) => p.id).sort()).toEqual(["a", "b"]);
    expect(out.events).toEqual([]);
  });

  it("keeps XP and the days studied as a backup merge does", () => {
    const here = lib({ stats: { ...emptyLibrary().stats, xp: 5, dayXP: { "2026-12-01": 5 } } });
    const copy = lib({ stats: { ...emptyLibrary().stats, xp: 9, dayXP: { "2026-12-02": 4 } } });
    const out = bringIn(here, copy).lib;
    expect(out.stats.xp).toBe(9);
    expect(out.stats.dayXP).toEqual({ "2026-12-01": 5, "2026-12-02": 4 });
  });

  it("brings a page still waiting to be built only with the page itself", () => {
    const here = lib({ pages: [page("a")] });
    const copy = lib({
      pages: [page("a"), page("b")],
      webStudy: { schema: 1, unbuilt: { a: { projectId: "p1", at: "2026-12-01T00:00:00.000Z" }, b: { projectId: "p1", at: "2026-12-01T00:00:00.000Z" } } },
    });
    expect(Object.keys(bringIn(here, copy).lib.webStudy?.unbuilt ?? {})).toEqual(["b"]);
  });

  it("brings in nothing twice", () => {
    const copy = lib({ pages: [page("a"), page("b")] });
    const once = bringIn(emptyLibrary(), copy).lib;
    expect(bringIn(once, copy).added).toEqual({ projects: 0, pages: 0, lessons: 0, cards: 0 });
  });
});

describe("accountCopy (spec 29)", () => {
  it("is the backup form when the account has no copy yet", () => {
    const here = lib({ pages: [page("a", "x", { image: "img-1" })] });
    expect(accountCopy(here, null)).toEqual({ ...exportLibrary(here), events: [] });
    expect(accountCopy(here, null).pages[0].image).toBeUndefined();
  });

  it("keeps what only the account's copy has, with this device's version where both have one", () => {
    const here = logEvent(lib({ pages: [page("a", "new words")] }), "app_open", undefined, new Date("2026-12-04T10:00:00Z"));
    const copy = logEvent(lib({ pages: [page("a", "old words"), page("b", "from my laptop")] }), "sign_in", undefined, new Date("2026-12-03T10:00:00Z"));
    const out = accountCopy(here, copy);
    expect(out.pages.map((p) => [p.id, p.text])).toEqual([
      ["a", "new words"],
      ["b", "from my laptop"],
    ]);
  });

  it("never holds the usage history, this device's or the copy's", () => {
    const here = logEvent(lib({ pages: [page("a")] }), "app_open");
    const copy = logEvent(lib({ pages: [page("b")] }), "sign_in");
    expect(accountCopy(here, null).events).toEqual([]);
    expect(accountCopy(here, copy).events).toEqual([]);
  });

  it("keeps a page this device deleted (deleting from the account's copy is not in this step)", () => {
    expect(accountCopy(emptyLibrary(), lib({ pages: [page("gone")] })).pages.map((p) => p.id)).toEqual(["gone"]);
  });
});

describe("saveCopy (spec 29)", () => {
  it("saves the first copy, then nothing while the library is unchanged", async () => {
    const { m, store } = memoryStore();
    const here = lib({ pages: [page("a")] });
    const first = await saveCopy(store, here, null);
    expect(first.kind).toBe("saved");
    if (first.kind !== "saved") return;
    expect(m.row?.version).toBe(1);
    expect(await saveCopy(store, here, first.save, { version: 1, copy: first.copy })).toEqual({ kind: "same" });
    expect(m.writes).toBe(1);
  });

  it("does not read the copy again when it is still the one this tab saved", async () => {
    const { m, store } = memoryStore();
    const first = await saveCopy(store, lib({ pages: [page("a")] }), null);
    if (first.kind !== "saved") throw new Error(first.kind);
    const next = await saveCopy(store, lib({ pages: [page("a"), page("b")] }), first.save, { version: first.save.version, copy: first.copy });
    expect(next.kind).toBe("saved");
    expect(m.reads).toBe(0);
    expect(m.row?.version).toBe(2);
  });

  it("keeps another device's pages saved since this device's last save", async () => {
    const { m, store } = memoryStore();
    const first = await saveCopy(store, lib({ pages: [page("a")] }), null);
    if (first.kind !== "saved") throw new Error(first.kind);
    m.row = { library: lib({ pages: [page("a"), page("laptop")] }), version: 2 };
    const r = await saveCopy(store, lib({ pages: [page("a"), page("phone")] }), first.save, { version: 1, copy: first.copy });
    expect(r.kind).toBe("saved");
    expect(m.row?.library.pages.map((p) => p.id).sort()).toEqual(["a", "laptop", "phone"]);
    expect(m.row?.version).toBe(3);
  });

  it("never replaces a copy another device saved while this one was saving", async () => {
    const { m, store } = memoryStore({ library: lib({ pages: [page("a")] }), version: 1 });
    let once = true;
    m.beforeWrite = () => {
      if (!once) return;
      once = false;
      m.row = { library: lib({ pages: [page("a"), page("laptop")] }), version: 2 };
    };
    const r = await saveCopy(store, lib({ pages: [page("a"), page("phone")] }), null);
    expect(r.kind).toBe("saved");
    expect(m.writes).toBe(2);
    expect(m.row?.library.pages.map((p) => p.id).sort()).toEqual(["a", "laptop", "phone"]);
  });

  it("a save that lost to another tab's newer edit sends the library as it is now, not as it was", async () => {
    const { m, store } = memoryStore({ library: lib({ pages: [page("a", "first words")] }), version: 1 });
    // This tab began with the old words; another tab edits the page and saves before this tab writes.
    let now = lib({ pages: [page("a", "first words")] });
    let once = true;
    m.beforeWrite = () => {
      if (!once) return;
      once = false;
      now = lib({ pages: [page("a", "edited in another tab")] });
      m.row = { library: now, version: 2 };
    };
    const r = await saveCopy(store, async () => now, null);
    expect(r.kind).toBe("saved");
    expect(m.row?.library.pages[0].text).toBe("edited in another tab");
    expect(m.row?.version).toBe(3);
  });

  it("never sends a library read before another tab's save, even when that save went first", async () => {
    const { m, store } = memoryStore({ library: lib({ pages: [page("a", "first words")] }), version: 1 });
    // This device's storage, which its tabs share.
    let stored = lib({ pages: [page("a", "first words"), page("b")] });
    let reads = 0;
    const library = async () => {
      const now = stored;
      if (++reads === 1) {
        // Just after this tab read the library, another tab edits the page and saves it to the account.
        stored = lib({ pages: [page("a", "edited in another tab"), page("b")] });
        m.row = { library: stored, version: 2 };
      }
      return now;
    };
    const r = await saveCopy(store, library, { version: 1, mine: "an older library" });
    expect(r.kind).toBe("saved");
    expect(m.row?.library.pages.find((p) => p.id === "a")?.text).toBe("edited in another tab");
    expect(m.row?.library.pages.map((p) => p.id).sort()).toEqual(["a", "b"]);
    expect(m.row?.version).toBe(3);
  });

  it("sends nothing when only another device saved since, so it never puts back this device's older pages", async () => {
    const { m, store } = memoryStore();
    const here = lib({ pages: [page("a", "old words")] });
    const first = await saveCopy(store, here, null);
    if (first.kind !== "saved") throw new Error(first.kind);
    m.row = { library: lib({ pages: [page("a", "edited on the laptop")] }), version: 2 };
    expect(await saveCopy(store, here, first.save, { version: 1, copy: first.copy })).toEqual({ kind: "same" });
    expect(m.writes).toBe(1);
    expect(m.row.library.pages[0].text).toBe("edited on the laptop");
  });

  it("sends nothing when an edit was undone while the copy was read", async () => {
    const { m, store } = memoryStore();
    const saved = lib({ pages: [page("a", "old words")] });
    const first = await saveCopy(store, saved, null);
    if (first.kind !== "saved") throw new Error(first.kind);
    m.row = { library: lib({ pages: [page("a", "edited on the laptop")] }), version: 2 };
    // An edit here starts the save; it is undone before the library is read for the copy.
    let reads = 0;
    const library = async () => (++reads === 1 ? lib({ pages: [page("a", "a passing edit")] }) : saved);
    expect(await saveCopy(store, library, first.save, { version: 1, copy: first.copy })).toEqual({ kind: "same" });
    expect(m.writes).toBe(1);
    expect(m.row.library.pages[0].text).toBe("edited on the laptop");
  });

  it("sees a save another tab made while this one waited, and sends nothing over a newer copy", async () => {
    const { m, store } = memoryStore({ library: lib({ pages: [page("a", "first words")] }), version: 1 });
    const edited = lib({ pages: [page("a", "edited here")] });
    // This tab began with the last save from before the edit; another tab then saved the edit as
    // version 2, and a laptop saved its own edit as version 3.
    let last: { version: number; mine: string } = { version: 1, mine: "before the edit" };
    let reads = 0;
    const library = async () => {
      if (++reads === 1) {
        const other = await saveCopy(memoryStore({ library: m.row!.library, version: 1 }).store, edited, null);
        if (other.kind !== "saved") throw new Error(other.kind);
        last = { version: 2, mine: other.save.mine };
        m.row = { library: lib({ pages: [page("a", "edited on the laptop")] }), version: 3 };
      }
      return edited;
    };
    expect(await saveCopy(store, library, () => last)).toEqual({ kind: "same" });
    expect(m.writes).toBe(0);
    expect(m.row?.library.pages[0].text).toBe("edited on the laptop");
  });

  it("gives up after three saves that each lost to another device", async () => {
    const { m, store } = memoryStore({ library: emptyLibrary(), version: 1 });
    m.beforeWrite = () => {
      m.row = { library: m.row!.library, version: m.row!.version + 1 };
    };
    expect(await saveCopy(store, lib({ pages: [page("a")] }), null)).toEqual({ kind: "busy" });
    expect(m.writes).toBe(3);
  });

  it("does not save a copy over 8 MB", async () => {
    const { m, store } = memoryStore();
    const big = lib({ pages: [page("a", "x".repeat(8_100_000))] });
    expect(await saveCopy(store, big, null)).toEqual({ kind: "too_large" });
    expect(m.writes).toBe(0);
  });

  it("counts bytes, not characters", async () => {
    const { store } = memoryStore();
    // 3 bytes each in UTF-8: about 8.1 MB in 2.7 million characters.
    const big = lib({ pages: [page("a", "€".repeat(2_700_000))] });
    expect((await saveCopy(store, big, null)).kind).toBe("too_large");
  });
});

describe("Profile lines (spec 29)", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  it("says when this device last saved", () => {
    expect(savedLine("saved", "2026-12-04T11:59:30Z", now)).toBe("Your library is saved to your account. Saved just now.");
    expect(savedLine("saved", "2026-12-04T11:59:00Z", now)).toBe("Your library is saved to your account. Saved 1 minute ago.");
    expect(savedLine("saved", "2026-12-04T11:55:00Z", now)).toBe("Your library is saved to your account. Saved 5 minutes ago.");
    expect(savedLine("saved", "2026-12-04T09:00:00Z", now)).toBe("Your library is saved to your account. Saved 3 hours ago.");
    expect(savedLine("saved", "2026-11-30T09:00:00Z", now)).toBe("Your library is saved to your account. Saved on November 30.");
    // A save stamped after the screen's last look at the clock.
    expect(savedLine("saved", "2026-12-04T12:00:20Z", now)).toBe("Your library is saved to your account. Saved just now.");
  });
  it("says why it was not saved", () => {
    expect(savedLine("too_large", undefined, now)).toBe("Your library is too large to save to your account (over 8 MB).");
    expect(savedLine("failed", "2026-12-04T11:00:00Z", now)).toBe("Your library is not saved to your account yet. It tries again after the next change.");
    expect(savedLine(undefined, undefined, now)).toBe("Your library is saved to your account soon after each change.");
  });
  it("says what a bring in added", () => {
    expect(broughtInLine({ projects: 0, pages: 0, lessons: 0, cards: 0 })).toBe("Nothing new in your account.");
    expect(broughtInLine({ projects: 0, pages: 1, lessons: 0, cards: 0 })).toBe("Brought in 1 page.");
    expect(broughtInLine({ projects: 1, pages: 12, lessons: 0, cards: 30 })).toBe("Brought in 12 pages, 1 study set and 30 cards.");
  });
});
