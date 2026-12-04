import { describe, expect, it } from "vitest";
import { applyDelta, diffLibrary } from "./delta";
import { groupPages } from "./grouping";
import type { BuildResult, FactDraft } from "./builder";
import { buildProject } from "./classbuilder";
import { emptyLibrary, exportLibrary, extendProject, mergeLibrary, normalizeLibrary } from "./library";
import { pickShortlist, STAR_BONUS, withoutSkipped, type RankedGroup, type StudyIdea } from "./salience";
import {
  buildStarter,
  decideIdea,
  fillDefinitions,
  freeToFile,
  ideaPage,
  markBuilt,
  markUnbuilt,
  nameGroupPages,
  nextBite,
  pagesGained,
  pagesUsed,
  restoreToInbox,
  restrictBuild,
  saveForLater,
  savedPages,
  sortablePages,
  starterPageIds,
  triageGroups,
  unbuiltPageIds,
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

  const notes =
    "Photosynthesis turns light energy into chemical energy stored in glucose. It takes place in the chloroplasts of plant cells. " +
    "Chlorophyll absorbs red and blue light and reflects green light. The light reactions split water and release oxygen as a by-product. " +
    "The Calvin cycle uses carbon dioxide, ATP and NADPH to build sugars. Plants grow faster when light, water and carbon dioxide are plentiful.";

  it("grows a starter bite that gives no topic until one does, so a set never opens empty", async () => {
    const pages = [
      ...Array.from({ length: 12 }, (_, i) => page(`p${i + 1}`, { heading: `Unit ${i + 1}`, sourceName: "notes.md", sourceIndex: i }, `Read unit ${i + 1}.`)),
      page("p13", { heading: "Unit 13", sourceName: "notes.md", sourceIndex: 12 }, notes),
    ];
    const byId = new Map(pages.map((p) => [p.id, p]));
    const build = (ids: string[]) => buildProject({ title: "Biology" }, ids.map((id) => byId.get(id)!));
    expect(build(pages.slice(0, 12).map((p) => p.id)).lessons).toHaveLength(0);
    const asked: number[] = [];
    const r = await buildStarter(pages.map((p) => p.id), new Set(), async (ids) => (asked.push(ids.length), { result: build(ids) }));
    expect(asked).toEqual([12, 13]);
    expect(r.ids).toHaveLength(13);
    expect(r.result.lessons.length).toBeGreaterThan(0);
    expect(pagesUsed(r.result).has("p13")).toBe(true);
  });

  it("doubles the bite, starred pages still first, and stops at the whole set", async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `p${i + 1}`);
    const draft = (pageId: string) => ({ title: "T", summary: "", cards: [{ pageId, statement: "s", cloze: "c", question: "q", answer: "a", distractors: [], falseStatement: "f" }] });
    const bites: string[][] = [];
    const late = await buildStarter(ids, new Set(["p40"]), async (b) => (bites.push(b), { result: { lessons: b.includes("p23") ? [draft("p23")] : [], quotes: [] } }));
    expect(bites.map((b) => b.length)).toEqual([12, 24]);
    expect(bites.every((b) => b.includes("p40"))).toBe(true);
    expect(late.ids).toEqual(bites[1]);
    bites.length = 0;
    // A lesson with no cards (Smart Organize can return one) is not a topic: the bite keeps growing.
    const empty = await buildStarter(ids, new Set(), async (b) => (bites.push(b), { result: { lessons: b.includes("p13") ? [draft("p13")] : [{ title: "Empty", summary: "", cards: [] }], quotes: [] } }));
    expect(bites.map((b) => b.length)).toEqual([12, 24]);
    expect(empty.result.lessons).toHaveLength(1);
    expect(restrictBuild({ lessons: [{ title: "Empty", summary: "", cards: [] }, draft("p1")], quotes: [] }, new Set(ids), true).lessons.map((l) => l.title)).toEqual(["T"]);
    bites.length = 0;
    const none = await buildStarter(ids, new Set(), async (b) => (bites.push(b), { result: { lessons: [], quotes: [] } }));
    expect(bites.map((b) => b.length)).toEqual([12, 24, 40]);
    expect(none.ids).toEqual(ids);
    expect((await buildStarter([], new Set(), async () => ({ result: { lessons: [], quotes: [] } }))).ids).toEqual([]);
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

describe("sure sets stay apart when their sources disagree (spec 23)", () => {
  it("two Books excerpts with one title and different authors need a look", () => {
    const pages = [
      page("b1", { kind: "note", suggestedTitle: "Habits", suggestedAuthor: "James Clear", verbatim: true }, "Habits compound over time like interest."),
      page("b2", { kind: "note", suggestedTitle: "Habits", suggestedAuthor: "Charles Duhigg", verbatim: true }, "Every habit has a cue, a routine and a reward."),
    ];
    const r = triageOf(pages);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ strength: "uncertain", reason: "mixed" });
  });

  it("screenshots headed BIO 101 and BIO 102 are not filed as one sure set", () => {
    const pages = [
      page("s1", { header: "BIO 101 Cells" }, "Cells have membranes that control what enters."),
      page("s2", { header: "BIO 101 Cells" }, "The nucleus holds the DNA of the cell."),
      page("s3", { header: "BIO 102 Cells" }, "Mitosis makes two identical daughter cells."),
      page("s4", { header: "BIO 102 Cells" }, "Meiosis makes four cells with half the chromosomes."),
    ];
    // Header keys drop digits, so grouping joins them; triage must not call that sure.
    const r = triageOf(pages);
    expect(r.map((g) => g.pages)).toEqual([4]);
    expect(r[0]).toMatchObject({ strength: "uncertain", reason: "mixed" });
  });

  it("Apple Notes named for one title by different authors need a look; by one author they are sure", () => {
    const note = (id: string, title: string, text: string) => page(id, { kind: "note", noteId: `N${id}`, sourceName: title }, text);
    const two = triageOf([
      note("1", "The Study Guide by Alice Smith", "Cells have membranes that control what enters."),
      note("2", "The Study Guide by Bob Jones", "The nucleus holds the DNA of the cell."),
    ]);
    expect(two).toHaveLength(1);
    expect(two[0]).toMatchObject({ strength: "uncertain", reason: "mixed" });
    const one = triageOf([
      note("1", "The Study Guide by Alice Smith", "Cells have membranes that control what enters."),
      note("2", "The Study Guide by Alice Smith", "The nucleus holds the DNA of the cell."),
    ]);
    expect(one).toMatchObject([{ strength: "strong" }]);
    // Same surname, different people.
    const smiths = triageOf([
      note("1", "The Study Guide by Alice Smith", "Cells have membranes that control what enters."),
      note("2", "The Study Guide by Mary Smith", "The nucleus holds the DNA of the cell."),
    ]);
    expect(smiths).toMatchObject([{ strength: "uncertain", reason: "mixed" }]);
  });

  it("a renamed Apple Note keeps the author its title named, so it never joins another author's set", () => {
    const alice = page("1", { kind: "note", noteId: "N1", sourceName: "Reference Notes by Alice Smith", suggestedTitle: "The Study Guide" }, "Cells have membranes that control what enters.");
    const [g] = groupPages([alice]);
    expect(g.author).toBe("Alice Smith");
    expect(triageOf([alice], [{ title: "The Study Guide", author: "Bob Jones" }])).toMatchObject([{ strength: "uncertain", reason: "author" }]);
  });

  it("a photo pile the learner named on Sort is judged by that name at once, not after a reload", () => {
    const shots = [page("s1", { kind: "photo" }, "Entropy measures disorder in a system."), page("s2", { kind: "photo" }, "Heat flows from hot to cold bodies.")];
    const [pile] = groupPages(shots);
    expect(pile.key.startsWith("p:")).toBe(true);
    const byId = (ps: Page[]) => new Map(ps.map((p) => [p.id, p]));
    expect(triageGroups([pile], byId(shots), []).get(pile.key)).toMatchObject({ reason: "photos" });
    const named = shots.map((p) => ({ ...p, suggestedTitle: "Thermodynamics" }));
    expect(triageGroups([{ ...pile, title: "Thermodynamics" }], byId(named), []).get(pile.key)).toMatchObject({ strength: "strong" });
  });

  it("renaming the set keeps each page's own author, so it still needs a look until the author is set", () => {
    const pages = [
      page("b1", { kind: "note", suggestedTitle: "Habits", suggestedAuthor: "James Clear", verbatim: true }, "Habits compound over time like interest."),
      page("b2", { kind: "note", suggestedTitle: "Habits", suggestedAuthor: "Charles Duhigg", verbatim: true }, "Every habit has a cue, a routine and a reward."),
    ];
    const set = { title: "Habit books", author: "James Clear", pageIds: ["b1", "b2"] };
    const renamed = nameGroupPages(libWith(...pages), [set], { title: true });
    expect(renamed.pages.map((p) => [p.suggestedTitle, p.suggestedAuthor])).toEqual([
      ["Habit books", "James Clear"],
      ["Habit books", "Charles Duhigg"],
    ]);
    const judge = (l: Library) => triageGroups([{ key: "g", ...set }], new Map(l.pages.map((p) => [p.id, p])), []).get("g");
    expect(judge(renamed)).toMatchObject({ strength: "uncertain", reason: "mixed" });
    // Setting the author is the learner's answer: the set is sure.
    const settled = nameGroupPages(renamed, [set], { author: true });
    expect(settled.pages.map((p) => p.suggestedAuthor)).toEqual(["James Clear", "James Clear"]);
    expect(judge(settled)).toEqual({ strength: "strong" });
    // A page moved into a set takes that set's author; the others keep theirs.
    const moved = nameGroupPages(libWith(...pages), [set], { title: true }, new Set(["b2"]));
    expect(moved.pages.map((p) => p.suggestedAuthor)).toEqual(["James Clear", "James Clear"]);
  });

  it("a set renamed on Sort is judged by its pages, not by its first suggestion", () => {
    const pages = [page("u1", { suggestedTitle: "Errands" }, "Pick up the dry cleaning and call the dentist.")];
    const t = triageGroups([{ key: "unsorted", title: "Errands", pageIds: ["u1"] }], new Map(pages.map((p) => [p.id, p])), []);
    expect(t.get("unsorted")).toEqual({ strength: "strong" });
  });
});

describe("filing against what is stored (spec 23)", () => {
  const draft = (pageId: string | undefined, statement: string): FactDraft => ({ pageId, statement, cloze: "x", question: "q", answer: "a", distractors: [], falseStatement: "f" });
  const result: BuildResult = {
    lessons: [
      { title: "One", summary: "", cards: [draft("a", "A is first."), draft("b", "B is second.")] },
      { title: "Two", summary: "", cards: [draft("c", "C is third."), draft(undefined, "No page.")] },
    ],
    quotes: [{ pageId: "c", text: "C said it." }],
  };

  it("files only pages still in the inbox, and keeps cards only from those pages", () => {
    let lib = libWith(page("a"), page("b"), page("c"), page("d"));
    // Another tab filed c and saved d for later meanwhile.
    lib = saveForLater({ ...lib, pages: lib.pages.map((p) => (p.id === "c" ? { ...p, projectId: "other" } : p)) }, ["d"]);
    const free = freeToFile(lib, ["a", "b", "c", "d"], ["a", "c"])!;
    expect(free).toMatchObject({ ids: ["a", "b"], rest: ["b"], whole: false });
    expect([...free.bite]).toEqual(["a"]);
    const kept = restrictBuild(result, free.bite, free.whole);
    expect(kept.lessons.map((l) => [l.title, l.cards.map((c) => c.statement)])).toEqual([["One", ["A is first."]]]);
    expect(kept.quotes).toEqual([]);
    expect(freeToFile(lib, ["c", "d"], ["c"])).toBeNull();
    // Every page it was built from is gone: nothing is filed, not even the pages that were to wait.
    expect(freeToFile(lib, ["c", "a", "b"], ["c"])).toBeNull();
  });

  it("a slow definition answer fills words without putting back an older copy of the page", () => {
    const word = page("w", { kind: "note", words: [{ term: "osmosis" }, { term: "diffusion", definition: "Spreading out." }] }, "osmosis, diffusion");
    const asked = { ...word, words: [{ term: "osmosis", definition: "Water crossing a membrane." }, { term: "diffusion", definition: "Spreading out." }] };
    // Another tab filed the page while the answer was on its way.
    const stored = libWith({ ...word, projectId: "set-1" });
    const r = fillDefinitions(stored, [asked]);
    expect(r.count).toBe(1);
    expect(r.lib.pages[0]).toMatchObject({ projectId: "set-1", words: asked.words });
    expect(fillDefinitions(r.lib, [asked])).toEqual({ lib: r.lib, count: 0 });
    // A definition the learner wrote meanwhile is kept.
    const mine = libWith({ ...word, words: [{ term: "osmosis", definition: "My own words." }, word.words![1]] });
    expect(fillDefinitions(mine, [asked])).toEqual({ lib: mine, count: 0 });
  });

  it("an untouched build is passed through as is", () => {
    expect(restrictBuild(result, new Set(["a", "b", "c"]), true)).toBe(result);
  });
});

describe("Find more ideas reads front to back (spec 23)", () => {
  it("takes the next pages in printed page order, whatever order they were imported in", () => {
    const shots = Array.from({ length: 40 }, (_, i) => page(`p${40 - i}`, { projectId: "s1", pageNumber: 40 - i, createdAt: `2026-12-04T10:${String(i).padStart(2, "0")}:00.000Z` }));
    let lib = libWith(...shots);
    lib = markUnbuilt(lib, "s1", shots.filter((p) => p.pageNumber! > 12).map((p) => p.id));
    expect(nextBite(lib, "s1")).toEqual(Array.from({ length: 12 }, (_, i) => `p${13 + i}`));
  });
});

describe("skipped ideas stay out of later builds (spec 23)", () => {
  const card = (pageId: string, statement: string, extra: Partial<FactDraft> = {}): FactDraft => ({ pageId, statement, cloze: "x", question: "q", answer: "a", distractors: [], falseStatement: "f", ...extra });
  it("leaves out a Smart Organize card about the skipped idea on the same page, and nothing else", () => {
    const result: BuildResult = {
      lessons: [
        {
          title: "Structures",
          summary: "",
          cards: [
            card("p13", "A stack is a last in, first out structure.", { cloze: "last in, first out", answer: "last in, first out" }),
            card("p13", "A queue is first in, first out.", { cloze: "first in, first out" }),
            card("p14", "A stack frame holds a function's local variables."),
          ],
        },
      ],
      quotes: [],
    };
    const kept = withoutSkipped(result, { "p13:stack": { d: "skip", at: "2026-12-04T10:00:00.000Z" } });
    expect(kept.lessons[0].cards.map((c) => c.statement)).toEqual(["A queue is first in, first out.", "A stack frame holds a function's local variables."]);
    expect(withoutSkipped(result, {})).toBe(result);
  });

  it("leaves out a card whose concept is a skipped piece of code, however it is worded", () => {
    const result: BuildResult = {
      lessons: [{ title: "R", summary: "", cards: [card("p1", "Shows the first rows of a data frame.", { concept: "head(df)", cloze: "first rows", answer: "the first six rows" }), card("p1", "Shows the last rows.", { concept: "tail(df)" })] }],
      quotes: [],
    };
    const kept = withoutSkipped(result, { "p1:head(df)": { d: "skip", at: "2026-12-04T10:00:00.000Z" } });
    expect(kept.lessons[0].cards.map((c) => c.concept)).toEqual(["tail(df)"]);
  });
});

describe("page ids are only ids (spec 23)", () => {
  it("a page called 'constructor' or '__proto__' is sorted, saved, restored and waits like any other", () => {
    let lib = libWith(page("constructor"), page("__proto__"));
    expect(sortablePages(lib).map((p) => p.id)).toEqual(["constructor", "__proto__"]);
    lib = saveForLater(lib, ["constructor", "__proto__"]);
    expect(savedPages(lib).map((p) => p.id)).toEqual(["constructor", "__proto__"]);
    expect(Object.keys(lib.webStudy!.later!)).toEqual(["constructor", "__proto__"]);
    lib = restoreToInbox(lib);
    expect(sortablePages(lib)).toHaveLength(2);
    let filed = libWith(page("constructor", { projectId: "s" }), page("__proto__", { projectId: "s" }));
    expect(unbuiltPageIds(filed, "s")).toEqual([]);
    filed = markUnbuilt(filed, "s", ["__proto__"]);
    expect(unbuiltPageIds(filed, "s")).toEqual(["__proto__"]);
    expect(unbuiltPageIds(markBuilt(filed, ["__proto__"]), "s")).toEqual([]);
  });
});

describe("what a build came from (spec 23)", () => {
  it("lists the pages with cards, pictures or quotes in it", () => {
    const r: BuildResult = {
      lessons: [{ title: "T", summary: "", cards: [{ pageId: "a", statement: "s", cloze: "c", question: "q", answer: "a", distractors: [], falseStatement: "f" }], pictures: [{ pageId: "b" } as never] }],
      quotes: [{ pageId: "c", text: "q" }],
    };
    expect([...pagesUsed(r)].sort()).toEqual(["a", "b", "c"]);
  });

  it("counts only pages that gained a card once duplicates of existing cards are dropped", () => {
    const card = (pageId: string, statement: string): FactDraft => ({ pageId, statement, cloze: "c", question: "q", answer: "a", distractors: [], falseStatement: "f" });
    const base = libWith(page("a", { projectId: "s" }), page("b", { projectId: "s" }));
    const first = extendProject(base, "s", [], { lessons: [{ title: "T", summary: "", cards: [card("a", "Merge sort splits a list in half.")] }], quotes: [] }, []);
    const again: BuildResult = { lessons: [{ title: "U", summary: "", cards: [card("b", "Merge sort splits a list in half."), card("a", "Quick sort picks a pivot.")] }], quotes: [] };
    expect([...pagesUsed(again)].sort()).toEqual(["a", "b"]);
    expect([...pagesGained(first, extendProject(first, "s", [], again, []))]).toEqual(["a"]);
  });
});

describe("a backup keeps the pages a set is waiting to build (spec 23)", () => {
  it("restoring it into an empty library leaves them waiting for Find more ideas", () => {
    let lib = libWith(...Array.from({ length: 13 }, (_, i) => page(`p${i + 1}`, { projectId: "s1" })));
    lib = markUnbuilt(lib, "s1", ["p13"]);
    const backup = JSON.parse(JSON.stringify(exportLibrary(lib)));
    expect(Object.keys(backup.webStudy)).toEqual(["schema", "unbuilt"]);
    const restored = mergeLibrary(emptyLibrary(), normalizeLibrary(backup));
    expect(unbuiltPageIds(restored, "s1")).toEqual(["p13"]);
  });
});
