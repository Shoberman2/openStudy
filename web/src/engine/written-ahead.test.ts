import { describe, expect, it } from "vitest";
import { emptyLibrary } from "./library";
import { newSrs } from "./srs";
import type { Card, Lesson, Library, Project } from "./types";
import { aheadLessons, stillCurrent, WRITE_AHEAD } from "./written";

// Spec 13.6: lessons are written ahead in the background, so none waits for a writer when it opens.
const NOW = new Date("2026-12-05T12:00:00Z");
const project = (id: string, createdAt: string): Project =>
  ({ id, title: id, color: "blue", createdAt, focus: "ideas", quotesAsked: true, type: "book" }) as Project;
const lesson = (id: string, projectId: string, order: number, extra: Partial<Lesson> = {}): Lesson => ({ id, projectId, title: id, summary: "", kind: "theme", order, level: 0, sessions: 0, ...extra });
const cards = (lessonId: string, projectId: string, n = 4): Card[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${lessonId}-c${i}`,
    lessonId,
    projectId,
    kind: "fact",
    statement: `Statement ${i} of ${lessonId} says something worth remembering here.`,
    cloze: "remembering",
    question: "",
    answer: "",
    distractors: ["a", "b", "c"],
    falseStatement: "",
    srs: newSrs(NOW),
  }));
const lib = (lessons: Lesson[], projects: Project[]): Library => ({
  ...emptyLibrary(),
  projects,
  lessons,
  cards: lessons.flatMap((l) => cards(l.id, l.projectId)),
});

describe("writing questions ahead (13.6)", () => {
  it("starts with the Continue lesson and only lists lessons that still need writing", () => {
    const l = lib(
      [lesson("a1", "a", 0), lesson("a2", "a", 1), lesson("b1", "b", 0, { conceptsWritten: true }), lesson("q", "b", 1, { kind: "quotes" })],
      [project("a", "2026-12-05T10:00:00Z"), project("b", "2026-12-04T10:00:00Z")],
    );
    const ids = aheadLessons(l, NOW);
    expect(ids[0]).toBe("a1");
    expect(ids).not.toContain("b1");
    expect(ids).not.toContain("q");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("lists at most a few lessons at a time", () => {
    const lessons = Array.from({ length: 12 }, (_, i) => lesson(`l${i}`, `p${i}`, 0));
    const projects = lessons.map((x, i) => project(x.projectId, `2026-12-0${(i % 5) + 1}T10:00:00Z`));
    expect(aheadLessons(lib(lessons, projects), NOW).length).toBeLessThanOrEqual(WRITE_AHEAD);
  });

  it("leaves out lessons already tried before the cap, so they never hold the next ones back", () => {
    const lessons = Array.from({ length: 12 }, (_, i) => lesson(`l${i}`, `p${i}`, 0));
    const projects = lessons.map((x, i) => project(x.projectId, `2026-12-0${(i % 5) + 1}T10:00:00Z`));
    const l = lib(lessons, projects);
    const first = aheadLessons(l, NOW);
    expect(first).toHaveLength(WRITE_AHEAD);
    const next = aheadLessons(l, NOW, new Set(first));
    expect(next.length).toBeGreaterThan(0);
    expect(next.some((id) => first.includes(id))).toBe(false);
  });

  it("lists nothing when every lesson is written", () => {
    expect(aheadLessons(lib([lesson("a1", "a", 0, { conceptsWritten: true })], [project("a", "2026-12-05T10:00:00Z")]), NOW)).toEqual([]);
  });

  it("keeps only answers for cards that still say what the writer was sent", () => {
    const l = lib([lesson("a1", "a", 0)], [project("a", "2026-12-05T10:00:00Z")]);
    const sent = l.cards.map((c) => ({ id: c.id, text: c.statement }));
    const changed = { ...l, cards: l.cards.map((c, i) => (i === 1 ? { ...c, statement: "Edited while the writer worked." } : c)).filter((_, i) => i !== 2) };
    const w = (id: string) => ({ id, concept: "x", question: "Why?", answer: "Because", distractors: ["a", "b", "c"], falseStatement: "" });
    const kept = stillCurrent(changed, "a1", sent, sent.map((c) => w(c.id)));
    expect(kept.map((k) => k.id)).toEqual(["a1-c0", "a1-c3"]);
  });
});
