import { describe, expect, it } from "vitest";
import { checkTyped, quantity } from "./check";
import { emptyLibrary, exportLibrary, normalizeLibrary } from "./library";
import { forgetFact, freeCards, freeToStudy, LOOKED_UP_ID, LOOKED_UP_LESSON_ID, lookedUpFacts, lookupExercise, pageSets, rememberFact } from "./lookup";
import { buildPlan } from "./plan";
import { buildPractice, buildSession } from "./session";

const NOW = new Date(2026, 10, 28, 20, 0);
const TOMORROW = new Date(2026, 10, 29, 9, 0);

describe("Remember a Fact (spec 19)", () => {
  const lib0 = { ...emptyLibrary(), profile: { ...emptyLibrary().profile, onboarded: true } };
  let lib = rememberFact(lib0, { question: "How far away is the Moon?", answer: "About 238,900 miles", source: "https://example.com/moon" }, NOW, "f1");
  lib = rememberFact(lib, { question: "Who wrote Grokking Algorithms?", answer: "Aditya Bhargava" }, NOW, "f2");
  lib = rememberFact(lib, { question: "Why is the sky blue?", answer: "Air scatters short blue wavelengths of sunlight more than long red ones" }, NOW, "f3");

  it("files facts in one Looked Up set, newest first, once", () => {
    expect(lib.projects.filter((p) => p.id === LOOKED_UP_ID)).toHaveLength(1);
    expect(lookedUpFacts(lib).map((c) => c.id)).toEqual(["f3", "f2", "f1"]);
    expect(lookedUpFacts(lib)[2].attribution).toBe("https://example.com/moon");
    expect(rememberFact(lib, { question: " ", answer: "x" }, NOW)).toBe(lib);
  });

  it("first quizzes a fact tomorrow, in practice and on Today, never as a topic to learn", () => {
    expect(buildPractice(lib.cards, NOW)).toHaveLength(0);
    const ex = buildPractice(lib.cards, TOMORROW, () => 0.5);
    expect(new Set(ex.flatMap((e) => e.cardIds))).toEqual(new Set(["f1", "f2", "f3"]));
    const today = buildPlan(lib, TOMORROW).days[0];
    expect(today.items.some((it) => it.kind === "review")).toBe(true);
    expect(today.items.some((it) => it.kind !== "review" && "lessonId" in it)).toBe(false);
  });

  it("types short answers and quantities, reveals long ones", () => {
    const [f3, f2, f1] = lookedUpFacts(lib);
    expect(lookupExercise(f1).type).toBe("type");
    expect(lookupExercise(f2).type).toBe("type");
    expect(lookupExercise(f3).type).toBe("flash");
    const lesson = lib.lessons.find((l) => l.projectId === LOOKED_UP_ID)!;
    expect(buildSession(lesson, lib.cards, lib.profile, NOW, () => 0.5).map((e) => e.type).sort()).toEqual(["flash", "type", "type"]);
  });

  it("gives typed quantities leeway, keeps years exact", () => {
    expect(quantity("About 238,900 miles")).toEqual({ n: 238900, unit: "miles" });
    expect(quantity("1969")).toBeNull();
    expect(checkTyped("239,000", "About 238,900 miles")).toBe("correct");
    expect(checkTyped("240000 miles", "About 238,900 miles")).toBe("correct");
    expect(checkTyped("250,000", "About 238,900 miles")).toBe("close");
    expect(checkTyped("300,000", "About 238,900 miles")).toBe("wrong");
    expect(checkTyped("238,900 km", "About 238,900 miles")).toBe("wrong");
    expect(checkTyped("8 billion", "8 billion people")).toBe("correct");
    expect(checkTyped("1968", "1969")).not.toBe("correct");
    expect(checkTyped("Aditya Bhargava", "Aditya Bhargava")).toBe("correct");
  });

  it("survives the v1 backup round trip", () => {
    const back = normalizeLibrary(JSON.parse(JSON.stringify(exportLibrary(lib))));
    expect(lookedUpFacts(back).map((c) => c.question)).toEqual(lookedUpFacts(lib).map((c) => c.question));
  });

  it("deletes one fact, keeps the set, and counts an assistant's fact as from the assistant (spec 43)", () => {
    let l = rememberFact(lib0, { question: "Capital of Peru?", answer: "Lima" }, NOW, "own-1");
    l = rememberFact(l, { question: "Speed of light?", answer: "299,792 km/s", from: "assistant" }, NOW, "rmb-row-1");
    const gone = forgetFact(l, "own-1", NOW);
    expect(lookedUpFacts(gone).map((c) => c.id)).toEqual(["rmb-row-1"]);
    expect(gone.events.at(-1)).toMatchObject({ name: "fact_deleted", props: { reps: 1 } });
    expect(gone.events.at(-1)!.props).not.toHaveProperty("from");
    const both = forgetFact(gone, "rmb-row-1", NOW);
    expect(lookedUpFacts(both)).toHaveLength(0);
    expect(both.projects.some((p) => p.id === LOOKED_UP_ID)).toBe(true);
    expect(both.events.at(-1)).toMatchObject({ name: "fact_deleted", props: { from: "assistant" } });
    // Not a Looked Up card, or already gone: nothing changes.
    expect(forgetFact(both, "rmb-row-1", NOW)).toBe(both);
  });

  it("studies notes already in Looked Up (from before, or an old backup) as ordinary cards, not as facts with no answer", () => {
    const notes = { id: "lu-notes", projectId: LOOKED_UP_ID, title: "Cells", summary: "", kind: "theme" as const, order: 1, level: 0, sessions: 0 };
    const ideas = ["Mitochondria make most of the cell's energy as ATP.", "Ribosomes build proteins from amino acids.", "The nucleus holds the cell's DNA."].map((statement, i) => ({
      ...lib.cards[0],
      id: `n${i}`,
      lessonId: notes.id,
      kind: "fact" as const,
      statement,
      question: undefined,
      answer: undefined,
      attribution: undefined,
    }));
    const l = { ...lib, lessons: [...lib.lessons, notes], cards: [...lib.cards, ...ideas] };
    expect(lookedUpFacts(l).map((c) => c.id)).toEqual(["f3", "f2", "f1"]);
    const noAnswer = (e: object) => JSON.stringify(e).includes('"accepted":[""]') || JSON.stringify(e).includes('"answer":""');
    const lesson = buildSession(notes, l.cards, l.profile, TOMORROW, () => 0.5);
    expect(lesson.length).toBeGreaterThan(0);
    expect(lesson.filter(noAnswer)).toEqual([]);
    const practice = buildPractice(l.cards, TOMORROW, () => 0.5);
    expect(practice.flatMap((e) => e.cardIds)).toEqual(expect.arrayContaining(["n0", "f1"]));
    expect(practice.filter(noAnswer)).toEqual([]);
    // Saved facts still play as their own questions.
    const facts = buildSession(l.lessons.find((x) => x.id === LOOKED_UP_LESSON_ID)!, l.cards, l.profile, TOMORROW, () => 0.5);
    expect(facts.every((e) => e.cardIds.every((id) => id.startsWith("f")))).toBe(true);
    expect(facts.some((e) => "prompt" in e && e.prompt === "Who wrote Grokking Algorithms?")).toBe(true);
  });

  it("is never a set to file or move imported pages into, even next to a set titled Looked Up", () => {
    const sets = [{ id: LOOKED_UP_ID, title: "Looked Up" }, { id: "a1", title: "Biology" }, { id: "b2", title: "Looked Up" }];
    expect(pageSets(sets).map((p) => p.id)).toEqual(["a1", "b2"]);
    expect(pageSets([{ id: LOOKED_UP_ID }])).toEqual([]);
  });
});

describe("free to study while Plus is for sale (spec 49)", () => {
  it("is the samples and Looked Up, never your own sets", () => {
    expect(freeToStudy({ id: "s1", sample: true })).toBe(true);
    expect(freeToStudy({ id: LOOKED_UP_ID })).toBe(true);
    expect(freeToStudy({ id: "p1" })).toBe(false);
    expect(freeToStudy({ id: "p2", sample: false })).toBe(false);
  });
});

describe("Practice without Plus (spec 49)", () => {
  const lib = rememberFact(emptyLibrary(), { question: "What is the capital of Australia?", answer: "Canberra", from: "assistant" }, new Date("2026-12-06T10:00:00Z"));
  const own = { id: "bio", title: "Biology", author: "", type: "class" as const, color: "blue", createdAt: "2026-12-01T00:00:00Z" };
  const sample = { ...own, id: "s1", title: "Sample", sample: true };
  const ownLesson = { id: "cells", projectId: "bio", title: "Cells", summary: "", kind: "theme" as const, order: 0, level: 0, sessions: 0 };
  const sampleLesson = { ...ownLesson, id: "s-l", projectId: "s1" };
  const card = (id: string, projectId: string, lessonId: string) => ({ ...lib.cards[0], id, projectId, lessonId });
  const mixed = {
    ...lib,
    projects: [...lib.projects, own as never, sample as never],
    lessons: [...lib.lessons, ownLesson, sampleLesson],
    cards: [...lib.cards, card("c-own", "bio", "cells"), card("c-sample", "s1", "s-l")],
  };
  it("reviews the assistant's facts and the samples, never your own sets", () => {
    expect(freeCards(mixed).map((c) => c.id).sort()).toEqual([lib.cards[0].id, "c-sample"].sort());
  });
  it("needs both sets free for Practice both", () => {
    expect(freeCards(mixed, [LOOKED_UP_LESSON_ID, "s-l"]).length).toBe(2);
    expect(freeCards(mixed, [LOOKED_UP_LESSON_ID, "cells"])).toEqual([]);
    expect(freeCards(mixed, ["s-l", "missing"])).toEqual([]);
  });
});
