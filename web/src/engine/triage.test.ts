import { describe, expect, it } from "vitest";
import { applyDelta, diffLibrary } from "./delta";
import { groupPages } from "./grouping";
import { emptyLibrary, exportLibrary, normalizeLibrary } from "./library";
import { pickShortlist, STAR_BONUS, type RankedGroup, type StudyIdea } from "./salience";
import {
  decideIdea,
  ideaPage,
  markBuilt,
  markUnbuilt,
  restoreToInbox,
  saveForLater,
  savedPages,
  sortablePages,
  starterPageIds,
  triageGroups,
} from "./triage";
import type { Library, Page } from "./types";

const page = (id: string, extra: Partial<Page> = {}, text = `Page ${id} explains merge sort and how it splits a list in half.`): Page => ({
  id,
  projectId: null,
  kind: "screenshot",
  text,
  createdAt: "2026-12-04T10:00:00.000Z",
  ...extra,
});
const libWith = (...pages: Page[]): Library => ({ ...emptyLibrary(), pages });
const triageOf = (pages: Page[], projects: { title: string; author?: string }[] = []) => {
  const groups = groupPages(pages);
  const t = triageGroups(groups, new Map(pages.map((p) => [p.id, p])), projects);
  return groups.map((g) => ({ title: g.title, pages: g.pageIds.length, ...t.get(g.key)! }));
};

describe("triageGroups (spec 23)", () => {
  it("files sets named by their source: a PDF, an Apple Notes note, a Books excerpt, a course code", () => {
    const pages = [
      page("a1", { kind: "pdf", sourceName: "Grokking Algorithms.pdf", sourceIndex: 1 }),
      page("a2", { kind: "pdf", sourceName: "Grokking Algorithms.pdf", sourceIndex: 2 }),
      page("n1", { kind: "note", noteId: "note-1", sourceName: "R Basics" }, "The assignment operator in R is <-."),
      page("b1", { kind: "note", suggestedTitle: "Atomic Habits", suggestedAuthor: "James Clear", verbatim: true }, "You do not rise to the level of your goals."),
      page("c1", { kind: "slides", sourceName: "MIT 6.006 Lecture 3.pptx", sourceIndex: 1 }, "6.006 Lecture 3: sorting. Insertion sort and merge sort."),
    ];
    const r = triageOf(pages);
    expect(r.filter((g) => g.title !== "Loose notes").map((g) => [g.title, g.strength])).toEqual([
      ["Grokking Algorithms", "strong"],
      ["Atomic Habits", "strong"],
      ["MIT 6.006", "strong"],
    ]);
    // One short note on its own goes to Loose notes (spec 9.5), which needs a look.
    expect(r.find((g) => g.title === "Loose notes")).toMatchObject({ strength: "uncertain", reason: "unsorted" });
  });

  it("screenshots that share a running header are named; a lone screenshot is not", () => {
    const pages = [
      page("s1", { header: "Chapter 4: Quicksort" }),
      page("s2", { header: "Chapter 4: Quicksort" }),
      page("s3", { header: "Chapter 4: Quicksort" }),
    ];
    expect(triageOf(pages)[0]).toMatchObject({ strength: "strong", pages: 3 });
  });

  it("a page joined to a set only by its wording needs a look", () => {
    const pages = [
      page("a1", { kind: "pdf", sourceName: "Merge Sort Notes.pdf", sourceIndex: 1 }, "Merge sort splits a list in half, sorts each half, and merges them. Merge sort runs in n log n."),
      page("a2", { kind: "pdf", sourceName: "Merge Sort Notes.pdf", sourceIndex: 2 }, "Merging two sorted halves takes linear time. Merge sort is stable."),
      // A screenshot with no name: grouping attaches it by cosine similarity.
      page("x1", {}, "Merge sort splits the list in half and merges the sorted halves in linear time."),
    ];
    const groups = groupPages(pages);
    const merged = groups.find((g) => g.pageIds.includes("x1") && g.pageIds.includes("a1"));
    expect(merged).toBeTruthy();
    const t = triageGroups(groups, new Map(pages.map((p) => [p.id, p])), []);
    expect(t.get(merged!.key)).toEqual({ strength: "uncertain", reason: "guess" });
  });

  it("photo piles and Unsorted need a look", () => {
    const pages = [
      page("p1", { kind: "photo", createdAt: "2026-12-04T10:00:00.000Z" }, "Lecture board photo one about entropy and heat."),
      page("p2", { kind: "photo", createdAt: "2026-12-04T10:05:00.000Z" }, "Lecture board photo two about entropy and heat."),
    ];
    const r = triageOf(pages);
    expect(r.map((g) => g.strength)).toEqual(["uncertain"]);
    const lone = triageOf([page("u1", {}, "Completely unrelated sentence about a bicycle.")]);
    expect(lone[0]).toMatchObject({ strength: "uncertain", reason: "unsorted" });
  });

  it("does not silently merge into an existing set by another author, or pick between two sets", () => {
    const pages = [page("b1", { kind: "note", suggestedTitle: "Atomic Habits", suggestedAuthor: "James Clear" }, "Habits compound over time.")];
    expect(triageOf(pages, [{ title: "Atomic Habits", author: "Someone Else" }])[0]).toMatchObject({ strength: "uncertain", reason: "author" });
    expect(triageOf(pages, [{ title: "Atomic Habits" }, { title: "Atomic Habits: Tiny Changes" }])[0]).toMatchObject({ strength: "uncertain", reason: "several" });
    expect(triageOf(pages, [{ title: "Atomic Habits", author: "James Clear" }])[0]).toMatchObject({ strength: "strong" });
  });

  it("similar course codes stay apart", () => {
    const pages = [
      page("c1", { kind: "pdf", sourceName: "BIO 101 Week 1.pdf", sourceIndex: 1 }, "BIO 101: cells and membranes."),
      page("c2", { kind: "pdf", sourceName: "BIO 102 Week 1.pdf", sourceIndex: 1 }, "BIO 102: genetics and inheritance."),
    ];
    const r = triageOf(pages);
    expect(r).toHaveLength(2);
    expect(r.every((g) => g.strength === "strong")).toBe(true);
  });
});

describe("starter bite (spec 23)", () => {
  it("keeps a small set whole and starts a big one with starred pages, then reading order", () => {
    const ids = Array.from({ length: 30 }, (_, i) => `p${i + 1}`);
    expect(starterPageIds(ids.slice(0, 5))).toEqual(ids.slice(0, 5));
    const bite = starterPageIds(ids, new Set(["p20", "p25"]), 4);
    expect(bite).toEqual(["p1", "p2", "p20", "p25"]);
  });
});

describe("Star, Skip and Undo (spec 23)", () => {
  const idea = (key: string, score: number, typed = true): StudyIdea => ({ key, title: key.split(":")[1], source: "s", pageId: key.split(":")[0], score, typed });
  const groups: RankedGroup[] = [{ groupKey: "g", ranked: [idea("p1:a", 9), idea("p1:b", 8), idea("p2:c", 7), idea("p3:d", 1.5)] }];

  it("skip drops an idea and the next fills in; star lifts one by 8; undo restores", () => {
    let lib = emptyLibrary();
    expect(pickShortlist(groups, lib.webStudy?.choices)!.ideas.map((i) => i.key)).toEqual(["p1:a", "p1:b", "p2:c"]);
    lib = decideIdea(lib, "p1:b", "skip");
    expect(pickShortlist(groups, lib.webStudy!.choices)!.ideas.map((i) => i.key)).toEqual(["p1:a", "p2:c", "p3:d"]);
    lib = decideIdea(lib, "p3:d", "star");
    const starred = pickShortlist(groups, lib.webStudy!.choices)!.ideas;
    expect(starred[0]).toMatchObject({ key: "p3:d", starred: true, score: 1.5 + STAR_BONUS });
    lib = decideIdea(decideIdea(lib, "p1:b", null), "p3:d", null);
    expect(pickShortlist(groups, lib.webStudy!.choices)!.ideas.map((i) => i.key)).toEqual(["p1:a", "p1:b", "p2:c"]);
    expect(decideIdea(lib, "never-chosen", null)).toBe(lib);
  });

  it("never changes a card or its schedule", () => {
    const lib = emptyLibrary();
    const after = decideIdea(lib, "p1:a", "skip");
    expect(after.cards).toBe(lib.cards);
    expect(after.pages).toBe(lib.pages);
  });

  it("the idea key names its page", () => {
    expect(ideaPage("abc123:head(df)")).toBe("abc123");
  });
});

describe("Save for later and Restore (spec 23)", () => {
  it("moves inbox pages out of the inbox and back, keeping every page", () => {
    let lib = libWith(page("a"), page("b"), page("c"), page("d", { projectId: "set1" }));
    lib = saveForLater(lib, ["a", "b", "d"]);
    expect(sortablePages(lib).map((p) => p.id)).toEqual(["c"]);
    expect(savedPages(lib).map((p) => p.id)).toEqual(["a", "b"]);
    // A filed page is never put aside.
    expect(lib.webStudy!.later!.d).toBeUndefined();
    expect(saveForLater(lib, ["a"])).toBe(lib);
    lib = restoreToInbox(lib);
    expect(sortablePages(lib).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(lib.pages).toHaveLength(4);
    expect(restoreToInbox(lib)).toBe(lib);
  });

  it("stays on the device: a backup has the pages as ordinary inbox pages", () => {
    const lib = saveForLater(libWith(page("a")), ["a"]);
    const backup = exportLibrary(lib);
    expect("webStudy" in backup).toBe(false);
    expect(normalizeLibrary(JSON.parse(JSON.stringify(backup))).pages.map((p) => [p.id, p.projectId])).toEqual([["a", null]]);
  });

  it("a restore in one tab and a save in another keep both", () => {
    const base = saveForLater(libWith(page("a"), page("b")), ["a"]);
    const restored = restoreToInbox(base, ["a"]);
    const savedB = saveForLater(base, ["b"]);
    let stored = applyDelta(base, diffLibrary(base, restored)!);
    stored = applyDelta(stored, diffLibrary(base, savedB)!);
    expect(Object.keys(stored.webStudy!.later!)).toEqual(["b"]);
  });
});

describe("pages waiting for Find more ideas (spec 23)", () => {
  it("are tracked per set until built", () => {
    let lib = libWith(page("a", { projectId: "s1" }), page("b", { projectId: "s1" }), page("c", { projectId: "s2" }));
    lib = markUnbuilt(lib, "s1", ["a", "b"]);
    lib = markUnbuilt(lib, "s2", ["c"]);
    expect(normalizeLibrary(JSON.parse(JSON.stringify(lib))).webStudy!.unbuilt).toEqual(lib.webStudy!.unbuilt);
    lib = markBuilt(lib, ["a"]);
    expect(Object.keys(lib.webStudy!.unbuilt!).sort()).toEqual(["b", "c"]);
    expect(markBuilt(lib, ["zzz"])).toBe(lib);
  });
});
