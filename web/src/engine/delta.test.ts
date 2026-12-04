import { describe, expect, it } from "vitest";
import { applyDelta, diffLibrary } from "./delta";
import { alreadyImported, commitPages } from "./imports";
import { emptyLibrary, exportLibrary, logEvent, mergeLibrary, normalizeLibrary } from "./library";
import type { Library, Page } from "./types";

const page = (id: string, text = `Page ${id} explains one idea about binary search on a sorted list.`, extra: Partial<Page> = {}): Page => ({
  id,
  projectId: null,
  kind: "note",
  text,
  createdAt: "2026-12-02T10:00:00.000Z",
  ...extra,
});

const withPages = (lib: Library, ...pages: Page[]): Library => ({ ...lib, pages: [...lib.pages, ...pages] });

describe("diffLibrary / applyDelta (spec 21)", () => {
  it("returns null when nothing changed, including identical copies", () => {
    const a = withPages(emptyLibrary(), page("p1"));
    expect(diffLibrary(a, a)).toBeNull();
    const copy = { ...a, pages: a.pages.map((p) => ({ ...p })), stats: { ...a.stats, dayXP: { ...a.stats.dayXP } } };
    expect(diffLibrary(a, copy)).toBeNull();
  });

  it("carries added, changed and removed records only", () => {
    const a = withPages(emptyLibrary(), page("p1"), page("p2"));
    const b = { ...a, pages: [{ ...a.pages[0], heading: "New" }, page("p3")] };
    const d = diffLibrary(a, b)!;
    expect(d.pages!.change.map((p) => p.id)).toEqual(["p1"]);
    expect(d.pages!.add.map((p) => p.id)).toEqual(["p3"]);
    expect(d.pages!.remove).toEqual(["p2"]);
    expect(d.projects).toBeUndefined();
    expect(d.profile).toBeUndefined();
  });

  it("applies on top of a newer stored copy without dropping the other writer's records", () => {
    const base = withPages(emptyLibrary(), page("p1"));
    // Tab A adds p2; tab B (stale, never saw p2) renames p1 and adds p3.
    const storedAfterA = withPages(base, page("p2"));
    const tabB = { ...base, pages: [{ ...base.pages[0], heading: "Renamed" }, page("p3")] };
    const merged = applyDelta(storedAfterA, diffLibrary(base, tabB)!);
    expect(merged.pages.map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
    expect(merged.pages[0].heading).toBe("Renamed");
  });

  it("an edit carries only the fields it changed, so another writer's newer fields stay", () => {
    const base = withPages(emptyLibrary(), page("p1", undefined, { heading: "Old", suggestedAuthor: "Ann Lee" }));
    // Tab A filed p1; tab B (stale) renamed it and cleared its author.
    const stored = { ...base, pages: [{ ...base.pages[0], projectId: "set-1" }] };
    const { suggestedAuthor: _gone, ...rest } = base.pages[0];
    void _gone;
    const tabB = { ...base, pages: [{ ...rest, heading: "New" }] };
    const d = diffLibrary(base, tabB)!;
    expect(d.pages!.change).toEqual([{ id: "p1", heading: "New" }]);
    expect(d.pages!.unset).toEqual({ p1: ["suggestedAuthor"] });
    const out = applyDelta(stored, d).pages[0];
    expect(out).toMatchObject({ projectId: "set-1", heading: "New" });
    expect("suggestedAuthor" in out).toBe(false);
  });

  it("still applies a whole record left in the journal before edits were field-level, as a whole record", () => {
    const base = withPages(emptyLibrary(), page("p1", undefined, { heading: "Old", suggestedAuthor: "Ann Lee" }));
    const { suggestedAuthor: _gone, ...rest } = base.pages[0];
    void _gone;
    const old = { pages: { add: [], change: [{ ...rest, heading: "Whole" }], remove: [] } };
    const out = applyDelta(base, old).pages[0];
    expect(out).toMatchObject({ id: "p1", heading: "Whole", text: base.pages[0].text });
    expect("suggestedAuthor" in out).toBe(false);
  });

  it("a record whose id is a built-in name ('constructor') is a record like any other", () => {
    const a = withPages(emptyLibrary(), page("constructor"), page("p2"));
    const b = { ...a, pages: [a.pages[0], { ...a.pages[1], heading: "Edited" }] };
    const out = applyDelta(a, diffLibrary(a, b)!);
    expect(out.pages.map((p) => [p.id, p.heading])).toEqual([
      ["constructor", undefined],
      ["p2", "Edited"],
    ]);
    const c = { ...a, pages: [{ ...a.pages[0], heading: "Mine" }, a.pages[1]] };
    expect(applyDelta(a, diffLibrary(a, c)!).pages[0].heading).toBe("Mine");
    // Clearing a field on a record called "__proto__", through a stored (cloned) entry.
    const p = withPages(emptyLibrary(), page("__proto__", undefined, { heading: "Old" }));
    const { heading: _h, ...bare } = p.pages[0];
    void _h;
    const d = structuredClone(diffLibrary(p, { ...p, pages: [bare] })!);
    expect("heading" in applyDelta(p, d).pages[0]).toBe(false);
    // A web map entry keyed "__proto__" is an entry.
    const m = { ...p, webStudy: { schema: 1 as const, later: Object.defineProperty({}, "__proto__", { value: { at: "t" }, enumerable: true, writable: true, configurable: true }) } };
    expect(Object.keys(applyDelta(p, diffLibrary(p, m)!).webStudy!.later!)).toEqual(["__proto__"]);
  });

  it("appends new events and keeps another writer's events after a restore re-sorts them", () => {
    const a = logEvent(emptyLibrary(), "app_open", undefined, new Date("2026-12-01T00:00:00Z"));
    const b = logEvent(a, "import", { count: 2 }, new Date("2026-12-02T00:00:00Z"));
    expect(diffLibrary(a, b)!.events).toEqual({ append: [b.events[1]] });
    const stored = logEvent(a, "other_tab", undefined, new Date("2026-12-03T00:00:00Z"));
    const restored = mergeLibrary(a, logEvent(emptyLibrary(), "old", undefined, new Date("2026-11-01T00:00:00Z")));
    const out = applyDelta(stored, diffLibrary(a, restored)!);
    expect(out.events.map((e) => e.name)).toEqual(["old", "app_open", "other_tab"]);
  });

  it("carries a reorder of shared records", () => {
    const a = withPages(emptyLibrary(), page("p1"), page("p2"));
    const b = { ...a, pages: [a.pages[1], a.pages[0]] };
    const stored = withPages(a, page("p9"));
    expect(applyDelta(stored, diffLibrary(a, b)!).pages.map((p) => p.id)).toEqual(["p2", "p1", "p9"]);
  });

  it("an edit made on a stale copy does not bring back a record another tab deleted", () => {
    const base = withPages(emptyLibrary(), page("p1"), page("p2"));
    const stored = { ...base, pages: [base.pages[1]] };
    const stale = { ...base, pages: [{ ...base.pages[0], heading: "Renamed" }, base.pages[1]] };
    expect(applyDelta(stored, diffLibrary(base, stale)!).pages.map((p) => p.id)).toEqual(["p2"]);
  });

  it("keeps a record inserted ahead of existing ones in its place", () => {
    const a = withPages(emptyLibrary(), page("p1"));
    const b = { ...a, pages: [page("p0"), ...a.pages] };
    expect(applyDelta(a, diffLibrary(a, b)!).pages.map((p) => p.id)).toEqual(["p0", "p1"]);
  });

  it("the same added record applied twice is kept once", () => {
    const a = emptyLibrary();
    const d = diffLibrary(a, withPages(a, page("p1")))!;
    expect(applyDelta(applyDelta(a, d), d).pages.map((p) => p.id)).toEqual(["p1"]);
  });

  it("merges device-only import records by key", () => {
    const a = emptyLibrary();
    const b: Library = { ...a, webStudy: { schema: 1, imports: { h1: { pageIds: ["p1"], at: "t" } } } };
    const stored: Library = { ...a, webStudy: { schema: 1, imports: { h0: { pageIds: ["p0"], at: "t" } } } };
    expect(Object.keys(applyDelta(stored, diffLibrary(a, b)!).webStudy!.imports!)).toEqual(["h0", "h1"]);
  });
});

describe("commitPages (spec 21)", () => {
  it("a later chunk of a PDF another tab finished in the meantime adds nothing", () => {
    const stored: Library = { ...withPages(emptyLibrary(), page("x1")), webStudy: { schema: 1, imports: { h: { pageIds: ["x1"], at: "t" } } } };
    const r = commitPages(stored, [page("n1")], { hash: "h", chunk: 1, final: false });
    expect(r.already).toBe(true);
    expect(r.added).toHaveLength(0);
    expect(r.lib).toBe(stored);
  });

  it("drops duplicates of what is stored and records the file hash with its pages", () => {
    const stored = withPages(emptyLibrary(), page("old", "Binary search halves the search range at each step of the loop."));
    const r = commitPages(stored, [page("n1", "Binary search halves the search range at each step of the loop."), page("n2")], { hash: "h" });
    expect(r.added.map((p) => p.id)).toEqual(["n2"]);
    expect(r.duplicates).toBe(1);
    expect(r.lib.webStudy!.imports!.h.pageIds).toEqual(["n2"]);
    expect(alreadyImported(r.lib, "h")).toBe(true);
  });

  it("skips a whole file another tab already finished, and keeps adding chunks of a file still being read", () => {
    const whole = commitPages(emptyLibrary(), [page("a1")], { hash: "h", chunk: 0 });
    const again = commitPages(whole.lib, [page("b1", "Different words entirely, saved again from the same bytes in another tab.")], { hash: "h", chunk: 0 });
    expect(again.already).toBe(true);
    expect(again.lib).toBe(whole.lib);
    const first = commitPages(emptyLibrary(), [page("a1")], { hash: "p", chunk: 0, final: false });
    expect(first.lib.webStudy!.imports!.p.partial).toBe(true);
    const last = commitPages(first.lib, [page("a2", "A second chunk of the same long PDF with new material on graphs.")], { hash: "p", chunk: 1, final: true });
    expect(last.added).toHaveLength(1);
    expect(last.lib.webStudy!.imports!.p.pageIds).toEqual(["a1", "a2"]);
    expect(last.lib.webStudy!.imports!.p.partial).toBeUndefined();
  });

  it("forgets a file once all its pages are deleted", () => {
    const r = commitPages(emptyLibrary(), [page("a1")], { hash: "h" });
    expect(alreadyImported({ ...r.lib, pages: [] }, "h")).toBe(false);
  });
});

describe("webStudy stays on the device", () => {
  it("survives normalize, is dropped by export, and malformed records are removed", () => {
    const raw = {
      ...withPages(emptyLibrary(), page("p1")),
      webStudy: { schema: 1, imports: { good: { pageIds: ["p1"], at: "t" }, bad: { pageIds: "p1" } } },
    };
    const lib = normalizeLibrary(raw as never);
    expect(Object.keys(lib.webStudy!.imports!)).toEqual(["good"]);
    expect("webStudy" in exportLibrary(lib)).toBe(false);
    expect("webStudy" in normalizeLibrary(emptyLibrary())).toBe(false);
  });
});
