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
    expect(d.pages!.upsert.map((p) => p.id)).toEqual(["p1", "p3"]);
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

  it("merges device-only import records by key", () => {
    const a = emptyLibrary();
    const b: Library = { ...a, webStudy: { schema: 1, imports: { h1: { pageIds: ["p1"], at: "t" } } } };
    const stored: Library = { ...a, webStudy: { schema: 1, imports: { h0: { pageIds: ["p0"], at: "t" } } } };
    expect(Object.keys(applyDelta(stored, diffLibrary(a, b)!).webStudy!.imports!)).toEqual(["h0", "h1"]);
  });
});

describe("commitPages (spec 21)", () => {
  it("drops duplicates of what is stored and records the file hash with its pages", () => {
    const stored = withPages(emptyLibrary(), page("old", "Binary search halves the search range at each step of the loop."));
    const r = commitPages(stored, [page("n1", "Binary search halves the search range at each step of the loop."), page("n2")], { hash: "h" });
    expect(r.added.map((p) => p.id)).toEqual(["n2"]);
    expect(r.duplicates).toBe(1);
    expect(r.lib.webStudy!.imports!.h.pageIds).toEqual(["n2"]);
    expect(alreadyImported(r.lib, "h")).toBe(true);
  });

  it("skips a whole file another tab already saved, but keeps adding later chunks of the same file", () => {
    const first = commitPages(emptyLibrary(), [page("a1")], { hash: "h", chunk: 0 });
    const again = commitPages(first.lib, [page("b1", "Different words entirely, saved again from the same bytes in another tab.")], { hash: "h", chunk: 0 });
    expect(again.already).toBe(true);
    expect(again.lib).toBe(first.lib);
    const chunk2 = commitPages(first.lib, [page("a2", "A second chunk of the same long PDF with new material on graphs.")], { hash: "h", chunk: 1 });
    expect(chunk2.added).toHaveLength(1);
    expect(chunk2.lib.webStudy!.imports!.h.pageIds).toEqual(["a1", "a2"]);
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
