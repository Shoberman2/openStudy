import { describe, expect, it } from "vitest";
import { mergeCopy, syncLibrary, syncPrint, takeCopy, type AccountStore, type LastSave, type SyncIO } from "./backup";
import { emptyLibrary } from "./library";
import { newSrs } from "./srs";
import type { Card, Lesson, Library, Page, Project } from "./types";

const AT = "2026-12-06T12:00:00.000Z";
const project = (id: string, title = id): Project => ({ id, title, color: "blue", createdAt: AT, focus: "ideas", quotesAsked: false });
const page = (id: string, projectId = "p1", extra: Partial<Page> = {}): Page => ({ id, projectId, kind: "note", text: id, createdAt: AT, ...extra });
const lesson = (id: string, projectId = "p1", level = 1, sessions = 0): Lesson => ({ id, projectId, title: id, summary: "", kind: "theme", order: 0, level, sessions });
const card = (id: string, projectId = "p1", lessonId = "l1", reps = 0): Card => ({ id, lessonId, projectId, kind: "fact", statement: id, srs: { ...newSrs(new Date(AT)), reps } });
const onboardedProfile = (dailyGoalXP: 10 | 20 | 30 | 50 = 30): Library["profile"] => ({ ...emptyLibrary().profile, onboarded: true, bringing: ["books"], dailyGoalXP });

/** The account's copy in memory. */
function account() {
  const m = { row: null as { library: Library; version: number } | null, writes: 0 };
  const store: AccountStore = {
    async version() {
      return m.row?.version ?? null;
    },
    async read() {
      return m.row ? { library: structuredClone(m.row.library), version: m.row.version } : null;
    },
    async write(copy, prev) {
      if ((m.row?.version ?? null) !== prev) return false;
      m.writes++;
      m.row = { library: structuredClone(copy), version: (prev ?? 0) + 1 };
      return true;
    },
  };
  return { m, store };
}

/** One device: its stored library and its last step with the account. */
function device(start: Library) {
  const d = { lib: start, step: null as LastSave | null, resetPending: false };
  const io: SyncIO = {
    read: async () => d.lib,
    apply: async (fn) => (d.lib = fn(d.lib)),
    last: () => d.step,
    record: (s) => (d.step = s),
    resetPending: () => d.resetPending,
  };
  return { d, io };
}

describe("One library on the iPhone and the web (spec 52)", () => {
  it("another device's copy waits while a drill is on, also one that began during the read; this device's own change is still saved", async () => {
    const { m, store } = account();
    const start = { ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1")] };
    m.row = { version: 1, library: structuredClone(start) };
    const b = device(structuredClone(start));
    b.d.step = { version: 1, mine: syncPrint(b.d.lib) };
    let drilling = true;
    b.io.hold = () => drilling;
    // Nothing newer: what changed here is written.
    b.d.lib = { ...b.d.lib, projects: [project("p1", "Renamed")] };
    expect((await syncLibrary(store, b.io)).kind).toBe("saved");
    m.row = { version: 3, library: { ...m.row!.library, projects: [project("p1", "Renamed"), project("p2")] } };
    const before = b.d.lib;
    expect((await syncLibrary(store, b.io)).kind).toBe("held");
    // The drill begins after the copy was read.
    drilling = false;
    const read = store.read;
    store.read = async () => { const r = await read(); drilling = true; return r; };
    expect((await syncLibrary(store, b.io)).kind).toBe("held");
    expect([b.d.lib, m.row.version, b.d.step!.version]).toEqual([before, 3, 2]);
    store.read = read;
    drilling = false;
    expect((await syncLibrary(store, b.io)).kind).toBe("took");
    expect(b.d.lib.projects.map((p) => p.id)).toEqual(["p1", "p2"]);
  });

  it("a take that read an older copy than another tab has since taken starts again, and never rolls the library back", async () => {
    const { m, store } = account();
    const v1 = { ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1")] };
    m.row = { version: 1, library: structuredClone(v1) };
    const b = device(structuredClone(v1));
    b.d.step = { version: 1, mine: syncPrint(b.d.lib) };
    m.row = { version: 2, library: { ...v1, projects: [project("p1"), project("p2")] } };
    const v3 = { ...v1, projects: [project("p1"), project("p2"), project("p3")] };
    let first = true;
    b.io.apply = async (fn) => {
      if (first) {
        // While this tab's read of v2 was on its way, another tab took v3.
        first = false;
        m.row = { version: 3, library: structuredClone(v3) };
        b.d.lib = takeCopy(b.d.lib, v3);
        b.d.step = { version: 3, mine: syncPrint(b.d.lib) };
      }
      return (b.d.lib = fn(b.d.lib));
    };
    expect((await syncLibrary(store, b.io)).kind).toBe("same");
    expect(b.d.lib.projects.map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
    expect(b.d.step!.version).toBe(3);
    expect(m.writes).toBe(0);
  });

  it("an edit made in this tab while a take is stored is still written, not taken as in step", async () => {
    const { m, store } = account();
    const a = device({ ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1")], pages: [page("x1")] });
    expect((await syncLibrary(store, a.io)).kind).toBe("saved");
    const b = device(structuredClone(m.row!.library));
    b.d.step = { ...a.d.step! };
    // A adds a page; B, unchanged since, takes it while its own tab adds page "late" (the store replays it on top).
    a.d.lib = { ...a.d.lib, pages: [...a.d.lib.pages, page("x2")] };
    expect((await syncLibrary(store, a.io)).kind).toBe("saved");
    b.io.apply = async (fn) => {
      const stored = fn(b.d.lib);
      b.d.lib = { ...stored, pages: [...stored.pages, page("late")] };
      return b.d.lib;
    };
    expect((await syncLibrary(store, b.io)).kind).toBe("took");
    const next = await syncLibrary(store, b.io);
    expect(next.kind).toBe("saved");
    expect(m.row!.library.pages.map((p) => p.id)).toEqual(["x1", "x2", "late"]);
  });

  it("a device that saved before live sync merges first, keeping what only the account's copy had, and is not counted as a first bring-in", async () => {
    const { m, store } = account();
    // A save from before live sync (spec 29) kept the iPhone's set p2 in the account's copy, which this browser never had.
    m.row = { version: 3, library: { ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1"), project("p2")], pages: [page("x1"), page("x2", "p2")] } };
    const web = device({ ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1"), project("p3")], pages: [page("x1"), page("x3", "p3")] });
    // Its old step is no common ground: the app gives none (`live` unset), and it has brought the copy in before.
    web.io.broughtIn = () => true;
    const r = await syncLibrary(store, web.io);
    expect(r).toMatchObject({ kind: "saved", merged: true, first: false });
    expect(m.row!.library.projects.map((p) => p.id).sort()).toEqual(["p1", "p2", "p3"]);
    expect(web.d.lib.events.map((e) => e.name)).toEqual(["library_synced"]);
  });

  it("a device unchanged since its last step takes another device's newer copy, deletions included, and writes nothing", async () => {
    const { m, store } = account();
    const a = device({ ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1"), project("p2")], pages: [page("x1"), page("x2", "p2")], lessons: [lesson("l1")], cards: [card("c1")] });
    expect((await syncLibrary(store, a.io)).kind).toBe("saved");
    const b = device(emptyLibrary());
    const first = await syncLibrary(store, b.io);
    expect(first).toMatchObject({ kind: "saved", merged: true, first: true });
    expect(b.d.lib.profile.onboarded).toBe(true);
    expect(b.d.lib.events.map((e) => e.name)).toEqual(["library_synced", "library_brought_in"]);
    // B deletes set p2 with its page and writes it as it is.
    b.d.lib = { ...b.d.lib, projects: b.d.lib.projects.filter((p) => p.id !== "p2"), pages: b.d.lib.pages.filter((p) => p.projectId !== "p2") };
    expect((await syncLibrary(store, b.io)).kind).toBe("saved");
    expect(m.row!.library.projects.map((p) => p.id)).toEqual(["p1"]);
    // A, unchanged, takes it.
    const writes = m.writes;
    const took = await syncLibrary(store, a.io);
    expect(took.kind).toBe("took");
    expect(a.d.lib.projects.map((p) => p.id)).toEqual(["p1"]);
    expect(a.d.lib.pages.map((p) => p.id)).toEqual(["x1"]);
    expect(m.writes).toBe(writes);
    expect(a.d.lib.events.at(-1)?.name).toBe("library_synced");
    // Then nothing to do on either.
    expect((await syncLibrary(store, a.io)).kind).toBe("same");
    expect((await syncLibrary(store, b.io)).kind).toBe("same");
  });

  it("takes the profile and progress too, keeping only what never leaves the device", () => {
    const local: Library = {
      ...emptyLibrary(),
      pages: [page("x1", "p1", { image: "img-1" }), page("gone", "p1", { image: "img-2" })],
      events: [{ t: AT, name: "mine" }],
      stats: { ...emptyLibrary().stats, recentXP: [{ id: "g1", day: "2026-12-06", xp: 5 }] },
      webStudy: { schema: 1, proofs: {}, resetId: "r1", unbuilt: { gone: { projectId: "p1", at: AT } } },
    };
    const copy: Library = {
      ...emptyLibrary(),
      profile: onboardedProfile(50),
      stats: { ...emptyLibrary().stats, xp: 120 },
      projects: [project("p1", "Renamed")],
      pages: [page("x1")],
      cards: [card("c1", "p1", "l1", 4)],
      events: [{ t: AT, name: "theirs" }],
      webStudy: { schema: 1, unbuilt: { x1: { projectId: "p1", at: AT } } },
    };
    const took = takeCopy(local, copy);
    expect(took.profile.dailyGoalXP).toBe(50);
    expect(took.stats.xp).toBe(120);
    expect(took.stats.recentXP).toEqual(local.stats.recentXP);
    expect(took.projects[0].title).toBe("Renamed");
    expect(took.pages).toEqual([{ ...page("x1"), image: "img-1" }]);
    expect(took.cards[0].srs.reps).toBe(4);
    expect(took.events).toEqual(local.events);
    expect(took.webStudy).toEqual({ schema: 1, proofs: {}, resetId: "r1", unbuilt: { x1: { projectId: "p1", at: AT } } });
  });

  it("when both changed, merges: both sides' new records, the card with more reviews, the higher topic level, the onboarded profile", async () => {
    const local: Library = { ...emptyLibrary(), projects: [project("p1")], lessons: [lesson("l1", "p1", 3, 2)], cards: [card("c1", "p1", "l1", 2), card("c2", "p1", "l1", 5), card("mine")] };
    const copy: Library = { ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1"), project("p9")], lessons: [lesson("l1", "p1", 2, 4)], cards: [card("c1", "p1", "l1", 6), card("c2", "p1", "l1", 1), card("theirs", "p9")] };
    const { lib, added } = mergeCopy(local, copy);
    expect(lib.projects.map((p) => p.id)).toEqual(["p1", "p9"]);
    expect(lib.cards.map((c) => [c.id, c.srs.reps])).toEqual([["c1", 6], ["c2", 5], ["mine", 0], ["theirs", 0]]);
    expect(lib.lessons[0]).toMatchObject({ level: 3, sessions: 4 });
    expect(lib.profile.onboarded).toBe(true);
    expect(added).toEqual({ projects: 1, pages: 0, lessons: 0, cards: 1 });
    // A device that finished onboarding keeps its own answers.
    expect(mergeCopy({ ...local, profile: onboardedProfile(10) }, copy).lib.profile.dailyGoalXP).toBe(10);
  });

  it("when both changed, keeps what each did to an assistant's lessons (spec 54)", () => {
    const more = (n: number) => ({ id: `lk-${n}`, title: `Item ${n}`, text: "Looked up.", url: `https://example.org/${n}`, source: "Wikipedia", at: `2026-12-05T10:${String(n).padStart(2, "0")}:00Z` });
    const link = (id: string) => ({ id, lessonId: "other", how: "They meet." });
    const local: Library = {
      ...emptyLibrary(),
      lessons: [{ ...lesson("l1"), more: [more(1), more(2)], links: [link("a")] }, lesson("l2")],
      cards: [card("flagged-there"), { ...card("flagged-here", "p1", "l1", 1), bad: true }, { ...card("counted", "p1", "l1", 1), answered: "2026-12-05T10:00:00Z" }, { ...card("theirs", "p1", "l1", 3), answered: "2026-12-05T10:00:00Z" }],
    };
    const copy: Library = {
      ...emptyLibrary(),
      lessons: [{ ...lesson("l1"), more: [more(2), more(3)], links: [link("a"), link("b")] }, lesson("l2")],
      cards: [{ ...card("flagged-there"), bad: true }, card("flagged-here", "p1", "l1", 4), card("counted", "p1", "l1", 2), { ...card("theirs", "p1", "l1", 1), answered: "2026-12-06T10:00:00Z" }],
    };
    const { lib } = mergeCopy(local, copy);
    const c = (id: string) => lib.cards.find((x) => x.id === id)!;
    // Turned down on either device, whichever has more reviews.
    expect([c("flagged-there").bad, c("flagged-here").bad, c("flagged-here").srs.reps]).toEqual([true, true, 4]);
    // The newest answer stays with the schedule it is in, also when the other device counts more reviews.
    expect([c("counted").srs.reps, c("counted").answered]).toEqual([1, "2026-12-05T10:00:00Z"]);
    expect([c("theirs").srs.reps, c("theirs").answered]).toEqual([1, "2026-12-06T10:00:00Z"]);
    // One item per address, each connection once.
    expect(lib.lessons[0].more!.map((m) => m.url.slice(-1))).toEqual(["1", "2", "3"]);
    expect(lib.lessons[0].links!.map((k) => k.id)).toEqual(["a", "b"]);
    expect(lib.lessons[1]).toBe(local.lessons[1]);
    // At most eight: the ones added last, on either device.
    const full = mergeCopy({ ...local, lessons: [{ ...lesson("l1"), more: [1, 2, 3, 4, 5, 6, 7].map(more) }] }, { ...copy, lessons: [{ ...lesson("l1"), more: [8, 9, 10].map(more) }] });
    expect(full.lib.lessons[0].more!.map((m) => m.id)).toEqual(["lk-3", "lk-4", "lk-5", "lk-6", "lk-7", "lk-8", "lk-9", "lk-10"]);
  });

  it("both devices changed before syncing: the merge keeps each side's additions and writes once", async () => {
    const { m, store } = account();
    const a = device({ ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1")] });
    await syncLibrary(store, a.io);
    const b = device(emptyLibrary());
    await syncLibrary(store, b.io);
    a.d.lib = { ...a.d.lib, projects: [...a.d.lib.projects, project("fromA")] };
    b.d.lib = { ...b.d.lib, projects: [...b.d.lib.projects, project("fromB")] };
    expect((await syncLibrary(store, a.io)).kind).toBe("saved");
    expect(await syncLibrary(store, b.io)).toMatchObject({ kind: "saved", merged: true, first: false });
    expect(m.row!.library.projects.map((p) => p.id).sort()).toEqual(["fromA", "fromB", "p1"]);
    expect((await syncLibrary(store, a.io)).kind).toBe("took");
    expect(a.d.lib.projects.map((p) => p.id).sort()).toEqual(["fromA", "fromB", "p1"]);
  });

  it("a write that loses to another device's save starts again from the newer copy", async () => {
    const { m, store } = account();
    const a = device({ ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1")] });
    await syncLibrary(store, a.io);
    a.d.lib = { ...a.d.lib, projects: [...a.d.lib.projects, project("late")] };
    // Another device saves just before A writes.
    const realWrite = store.write;
    let once = true;
    store.write = async (copy, prev) => {
      if (once) {
        once = false;
        m.row = { library: { ...m.row!.library, projects: [...m.row!.library.projects, project("other")] }, version: m.row!.version + 1 };
      }
      return realWrite(copy, prev);
    };
    const r = await syncLibrary(store, a.io);
    expect(r).toMatchObject({ kind: "saved", merged: true });
    expect(m.row!.library.projects.map((p) => p.id).sort()).toEqual(["late", "other", "p1"]);
  });

  it("Reset everything is written over the account's copy, even a newer one, never merged with it", async () => {
    const { m, store } = account();
    const a = device({ ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1")] });
    await syncLibrary(store, a.io);
    m.row = { library: { ...m.row!.library, projects: [project("p1"), project("newer")] }, version: m.row!.version + 1 };
    a.d.lib = emptyLibrary();
    a.d.resetPending = true;
    expect((await syncLibrary(store, a.io)).kind).toBe("saved");
    expect(m.row!.library.projects).toEqual([]);
    expect(m.row!.library.profile.onboarded).toBe(false);
  });

  it("an unchanged device with an unchanged copy does nothing, and the usage history never makes it look changed", async () => {
    const { m, store } = account();
    const a = device({ ...emptyLibrary(), profile: onboardedProfile(), projects: [project("p1")] });
    await syncLibrary(store, a.io);
    a.d.lib = { ...a.d.lib, events: [...a.d.lib.events, { t: AT, name: "drill_done" }] };
    expect((await syncLibrary(store, a.io)).kind).toBe("same");
    expect(m.writes).toBe(1);
    expect(syncPrint(a.d.lib)).toBe(a.d.step!.mine);
  });
});
