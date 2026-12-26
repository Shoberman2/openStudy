import { describe, expect, it } from "vitest";
import { emptyLibrary } from "./library";
import { LOOKED_UP_ID, rememberFact } from "./lookup";
import { cleanQuestion, inboxCardId, takeRemembered } from "./remember";
import { deleteSet, dropForgotten, orphanImages, takeInbox } from "./remove";
import { newSrs } from "./srs";
import type { Card, Lesson, Library, Page, Project } from "./types";

const NOW = new Date("2026-12-06T12:00:00Z");
const project = (id: string, type: Project["type"] = "book"): Project => ({ id, title: `Set ${id}`, color: "blue", createdAt: NOW.toISOString(), focus: "ideas", quotesAsked: true, type });
const lesson = (id: string, projectId: string): Lesson => ({ id, projectId, title: id, summary: "", kind: "theme", order: 0, level: 0, sessions: 0 });
const page = (id: string, projectId: string | null, image?: string): Page => ({ id, projectId, kind: "photo", text: id, createdAt: NOW.toISOString(), ...(image ? { image } : {}) });
const card = (id: string, projectId: string, lessonId: string, pageId?: string): Card => ({ id, projectId, lessonId, ...(pageId ? { pageId } : {}), kind: "fact", statement: id, srs: newSrs(NOW) });

function twoSets(): Library {
  return {
    ...emptyLibrary(),
    projects: [project("a", "class"), project("b")],
    lessons: [lesson("la", "a"), lesson("lb", "b")],
    pages: [page("pa1", "a", "img-a1"), page("pa2", "a", "img-shared"), page("pb1", "b", "img-shared"), page("inbox", null, "img-inbox")],
    // c-stray belongs to a's topic though its projectId says b: it goes with a's topics, as on the iPhone.
    cards: [card("ca1", "a", "la", "pa1"), card("ca2", "a", "la"), card("cb1", "b", "lb", "pb1"), card("c-stray", "b", "la")],
    webStudy: { schema: 1, unbuilt: { pa2: { projectId: "a", at: NOW.toISOString() }, pb1: { projectId: "b", at: NOW.toISOString() } } },
  };
}

describe("Delete this set (spec 51)", () => {
  it("removes the set with its pages, topics and cards, and leaves every other set and the inbox", () => {
    const before = twoSets();
    const after = deleteSet(before, "a", NOW);
    expect(after.projects.map((p) => p.id)).toEqual(["b"]);
    expect(after.lessons.map((l) => l.id)).toEqual(["lb"]);
    expect(after.pages.map((p) => p.id)).toEqual(["pb1", "inbox"]);
    expect(after.cards.map((c) => c.id)).toEqual(["cb1"]);
    expect(after.webStudy?.unbuilt).toEqual({ pb1: { projectId: "b", at: NOW.toISOString() } });
    expect(after.events.at(-1)).toEqual({ t: NOW.toISOString(), name: "set_deleted", props: { type: "class", pages: 2, cards: 3 } });
  });

  it("takes a connection to the deleted set along, with the question it asks on the other one (spec 54)", () => {
    const before = twoSets();
    const link = (id: string, lessonId: string) => ({ id, lessonId, how: "They meet." });
    const linked: Library = {
      ...before,
      projects: [...before.projects, project("c")],
      lessons: [before.lessons[0], { ...lesson("lb", "b"), links: [link("k1", "la"), link("k2", "lc")] }, lesson("lc", "c")],
      cards: [...before.cards, { ...card("ask1", "b", "lb"), linkId: "k1" }, { ...card("ask2", "b", "lb"), linkId: "k2" }],
    };
    const after = deleteSet(linked, "a", NOW);
    expect(after.lessons.find((l) => l.id === "lb")!.links).toEqual([link("k2", "lc")]);
    expect(after.cards.map((c) => c.id)).toEqual(["cb1", "ask2"]);
  });

  it("lists only the images no page uses any more", () => {
    const before = twoSets();
    expect(orphanImages(before, deleteSet(before, "a", NOW))).toEqual(["img-a1"]);
    expect(orphanImages(before, before)).toEqual([]);
  });

  it("never deletes Looked Up, and changes nothing for a set that is gone", () => {
    const withFacts = rememberFact(twoSets(), { question: "What is the capital of Peru?", answer: "Lima" }, NOW);
    expect(withFacts.projects.some((p) => p.id === LOOKED_UP_ID)).toBe(true);
    expect(deleteSet(withFacts, LOOKED_UP_ID, NOW)).toBe(withFacts);
    expect(deleteSet(withFacts, "missing", NOW)).toBe(withFacts);
  });
});

describe("Facts removed after they were added (spec 51)", () => {
  const rows = [
    { id: "r1", question: "How far is the Moon?", answer: "About 238,900 miles", source: null, created_at: "2026-12-06T10:00:00.000000+00:00" },
    { id: "r2", question: "What is the capital of Peru?", answer: "Lima", source: null, created_at: "2026-12-06T10:01:00.000000+00:00" },
  ];

  it("takes out only the removed facts, and returns the same library when none are here", () => {
    const lib = rememberFact(takeRemembered(emptyLibrary(), rows).lib, { question: "Who wrote Dune?", answer: "Frank Herbert" }, NOW, "mine");
    const after = dropForgotten(lib, ["r1", "not-here"]);
    expect(after.cards.map((c) => c.id).sort()).toEqual([inboxCardId("r2"), "mine"].sort());
    expect(after.events).toEqual(lib.events);
    expect(dropForgotten(after, ["r1"])).toBe(after);
    expect(dropForgotten(after, [])).toBe(after);
  });

  it("tidies the question an assistant asks to remove, as saved questions are tidied", () => {
    expect(cleanQuestion("  How far is   the Moon? ")).toBe("How far is the Moon?");
    expect(cleanQuestion("   ")).toBeNull();
    expect(cleanQuestion("Q".repeat(301))).toBeNull();
    // A saved 300-character question can be given back with its question mark.
    expect(cleanQuestion(`${"Q".repeat(300)}?`)).toBe(`${"Q".repeat(300)}?`);
    // Whatever remember saved can be given back, even only question marks.
    expect(cleanQuestion(" ??? ")).toBe("???");
  });

  it("never adds a fact removed before this device read it: no Looked Up, no fact_remembered", () => {
    const lib0 = emptyLibrary();
    expect(takeInbox(lib0, rows, ["r1", "r2"])).toBe(lib0);
    const one = takeInbox(lib0, rows, ["r1"]);
    expect(one.cards.map((c) => c.id)).toEqual([inboxCardId("r2")]);
    expect(one.events.filter((e) => e.name === "fact_remembered")).toHaveLength(1);
    // A later read with the other removal takes it out; reading the same again changes nothing.
    const later = takeInbox(one, [], ["r1", "r2"]);
    expect(later.cards).toHaveLength(0);
    expect(takeInbox(later, [], ["r1", "r2"])).toBe(later);
  });
});
