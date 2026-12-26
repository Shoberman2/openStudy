import { describe, expect, it } from "vitest";
import cases from "../../../shared/fixtures/study-cases.json";
import { normalizeLibrary, type RawLibrary } from "./library";
import { rememberFact } from "./lookup";
import { comesBack, pickQuiz, QUIZ_MAX } from "./quiz";
import { newSrs, review } from "./srs";
import { applyStudyRow, applyStudyRows, type StudyRow } from "./study";
import type { Card, Library } from "./types";

const NOW = new Date("2026-12-22T12:00:00Z");
/** The fixture's library with everything its assistant sent. */
const written = applyStudyRows(normalizeLibrary(cases.before as unknown as RawLibrary, NOW), cases.rows as StudyRow[], NOW);
const change = (lib: Library, id: string, patch: Partial<Card>): Library => ({ ...lib, cards: lib.cards.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
const at = (due: string) => ({ state: "review" as const, ease: 2.5, interval: 3, due, reps: 2, lapses: 0 });
const ids = (lib: Library, opts: Parameters<typeof pickQuiz>[1] = {}) => pickQuiz(lib, { now: NOW, ...opts }).questions.map((q) => q.cardId);
/** The same, with nothing asked yet. */
const allNew: Library = { ...written, cards: written.cards.map((c) => ({ ...c, srs: newSrs(NOW) })) };
const setOf = (id: string) => written.cards.find((c) => c.id === id)!.projectId;

describe("the questions an assistant asks (spec 54.4)", () => {
  it("asks written questions and Looked Up facts, never what the app made from a page by itself", () => {
    const lib = rememberFact(written, { question: "How far is the Moon?", answer: "About 238,900 miles" }, new Date("2026-12-20T12:00:00Z"));
    const asked = new Set(ids(lib, { count: QUIZ_MAX }).map((id) => lib.cards.find((c) => c.id === id)!));
    expect([...asked].some((c) => c.question === "How far is the Moon?")).toBe(true);
    for (const c of asked) expect(!!c.by || c.question === "How far is the Moon?", c.id).toBe(true);
    // The set has such cards of the app's own.
    expect(lib.cards.some((c) => c.kind === "fact" && !c.by && c.cloze)).toBe(true);
  });

  it("gives all an assistant needs to ask, and the answer among the choices", () => {
    const { questions } = pickQuiz(written, { now: NOW, count: QUIZ_MAX });
    const choice = questions.find((q) => q.choices)!;
    const card = written.cards.find((c) => c.id === choice.cardId)!;
    expect(choice).toEqual({ cardId: card.id, set: expect.any(String), theme: expect.any(String), question: card.question, answer: card.answer, ...(card.hint ? { hint: card.hint } : {}), why: card.why, choices: expect.any(Array) });
    expect([...choice.choices!].sort()).toEqual([card.answer, ...card.distractors!].sort());
    const open = questions.find((q) => q.points)!;
    expect(open.choices).toBeUndefined();
    expect(open.points!.length).toBeGreaterThan(1);
  });

  it("puts the choices in a new order each time", () => {
    const orders = [0, 0.3, 0.6, 0.99].map((r) => pickQuiz(written, { now: NOW, random: () => r }).questions.find((q) => q.choices)!);
    expect(new Set(orders.map((q) => q.choices!.indexOf(q.answer))).size).toBeGreaterThan(1);
  });

  it("asks what is due first, the longest overdue before the rest, then what is new", () => {
    const [a, , c] = ids(allNew, { setId: "liberty", count: 3 });
    const lib = change(change(allNew, a, { srs: at("2026-12-22T05:00:00Z") }), c, { srs: at("2026-12-10T05:00:00Z") });
    expect(ids(lib, { setId: "liberty" }).slice(0, 2)).toEqual([c, a]);
    // Also when every set has something new to ask.
    expect(ids(lib).slice(0, 2)).toEqual([c, a]);
  });

  it("never asks before the day a question is due, and says when that is when there is nothing to ask", () => {
    const later = written.cards.reduce((lib, c, i) => change(lib, c.id, { srs: at(`2026-12-${23 + (i % 3)}T05:00:00Z`) }), written);
    expect(pickQuiz(later, { now: NOW })).toEqual({ questions: [], left: 0, nextDue: "within a day" });
    expect(pickQuiz(later, { now: new Date("2026-12-20T12:00:00Z") }).nextDue).toBe("in 3 days");
    expect(pickQuiz({ ...written, cards: [] }, { now: NOW })).toEqual({ questions: [], left: 0 });
  });

  it("takes turns between the sets, and between the themes of a set", () => {
    expect(ids(allNew, { count: 6 }).map(setOf)).toEqual(["liberty", "morals", "econ", "liberty", "morals", "econ"]);
    const themeOf = (id: string) => written.cards.find((c) => c.id === id)!.lessonId;
    const [first, second] = [0, 1].map((i) => `st111111112222-${i}`);
    expect(ids(allNew, { setId: "liberty", count: 4 }).map(themeOf)).toEqual([first, second, first, second]);
  });

  it("keeps to one set when asked, and to 1 to 20 questions", () => {
    expect(new Set(ids(written, { setId: "morals", count: QUIZ_MAX }).map(setOf))).toEqual(new Set(["morals"]));
    expect(ids(written, { setId: "nowhere" })).toEqual([]);
    const all = pickQuiz(written, { now: NOW, count: QUIZ_MAX });
    for (const [count, n] of [[undefined, 5], [1, 1], [0, 5], [-3, 1], [2.9, 2], [Number.NaN, 5]] as const) {
      const quiz = pickQuiz(written, { now: NOW, count });
      expect(quiz.questions, String(count)).toHaveLength(n);
      expect(quiz.left).toBe(all.questions.length + all.left - n);
    }
  });

  it("leaves out what the learner turned down, sample sets, and a theme that is gone", () => {
    const [one] = ids(written, { setId: "liberty" });
    expect(ids(change(written, one, { bad: true }), { count: QUIZ_MAX })).not.toContain(one);
    const sample = { ...written, projects: written.projects.map((p) => (p.id === "liberty" ? { ...p, sample: true } : p)) };
    expect(ids(sample, { count: QUIZ_MAX }).some((id) => setOf(id) === "liberty")).toBe(false);
    const lesson = written.cards.find((c) => c.id === one)!.lessonId;
    expect(ids({ ...written, lessons: written.lessons.filter((l) => l.id !== lesson) }, { count: QUIZ_MAX })).not.toContain(one);
  });

  it("an answer saved in the chat takes the question out until it is due again", () => {
    const [one] = ids(written);
    const after = applyStudyRow(written, { id: "cccccccc-2222-4333-8444-555555555555", created_at: NOW.toISOString(), kind: "answer", body: { cardId: one, grade: "good" } }, NOW);
    expect(ids(after, { count: QUIZ_MAX })).not.toContain(one);
  });

  it("rests a question for 12 hours after an answer, wherever its midnight fell, unless it was wrong", () => {
    const [one] = ids(allNew, { setId: "liberty", count: 1 });
    const only: Library = { ...allNew, cards: allNew.cards.filter((c) => c.id === one) };
    // Answered a minute before midnight on a server in UTC, where the next day begins a minute later.
    const answered = new Date("2026-12-22T23:59:00Z");
    const after = (grade: "good" | "hard" | "again", due: string) => change(only, one, { answered: answered.toISOString(), srs: { ...review(newSrs(NOW), grade, answered), due } });
    const inHours = (h: number) => new Date(answered.getTime() + h * 3_600_000);
    for (const grade of ["good", "hard"] as const) {
      const lib = after(grade, "2026-12-23T00:00:00Z");
      for (const [h, nextDue] of [[0.1, "within a day"], [5, "within a day"], [11.9, "in a few minutes"]] as const) expect(pickQuiz(lib, { now: inHours(h) }), `${grade} ${h}`).toEqual({ questions: [], left: 0, nextDue });
      expect(ids(lib, { now: inHours(12) }), grade).toEqual([one]);
    }
    const wrong = after("again", "2026-12-23T00:09:00Z");
    expect(pickQuiz(wrong, { now: inHours(0.1) }).nextDue).toBe("in a few minutes");
    expect(ids(wrong, { now: inHours(0.2) })).toEqual([one]);
    // A card without the time of its last answer goes by its due day alone.
    expect(ids(change(only, one, { srs: at("2026-12-22T00:00:00Z") }), { now: answered })).toEqual([one]);
  });

  it("says in days when a card comes back, never a time of day", () => {
    const first = review(newSrs(NOW), "good", NOW), second = review(first, "good", NOW), third = review(second, "good", NOW);
    expect([first, second, third].map(comesBack)).toEqual(["tomorrow", "in 3 days", "in 8 days"]);
    expect(comesBack(review(second, "again", NOW))).toBe("in a few minutes");
  });

  it("stays quick with a large library, and never gives more than 20 at a time", () => {
    const many: Library = { ...written, cards: Array.from({ length: 20_000 }, (_, i) => ({ ...written.cards.find((c) => c.by === "assistant")!, id: `c${i}` })) };
    const started = performance.now();
    expect(pickQuiz(many, { now: NOW }).left).toBe(19_995);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(pickQuiz(many, { now: NOW, count: 1000 }).questions).toHaveLength(QUIZ_MAX);
  });
});
