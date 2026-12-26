import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { addedExercise, askable, askedAgain, blankThemes, bringBack, flagQuestion, isWrittenQuestion, linkCard, openGrade, questionsIn, reviewExercise, testable, writtenExercise } from "./drill-written";
import { checkAnswer, type Exercise } from "./exercises";
import { normalizeLibrary, openTopics, projectLessons, type RawLibrary } from "./library";
import { buildPlan, onlyOpenQuestions } from "./plan";
import { answerCurrent, answeredAny, buildConnection, buildFromCards, buildPractice, buildPracticeTest, buildSession, current, dropCard, isFinished, nextDueDate, passTeach, progress, startSession, type SessionState } from "./session";
import { applyStudyRows, type StudyRow } from "./study";
import type { Card, Library } from "./types";
import { seeded } from "./util";
import { writerInput } from "./written";

// The library both platforms pin (study.test.ts): two books and a class, with an assistant's rows applied.
const fx = JSON.parse(readFileSync(resolve(__dirname, "../../../shared/fixtures/study-cases.json"), "utf8")) as { now: string; before: RawLibrary; rows: StudyRow[]; blank: { projectId: string; text: string }[] };
const now = new Date(fx.now);
const lib = applyStudyRows(normalizeLibrary(fx.before, now), fx.rows, now);
const SILENCE = "st111111112222-0";
const OTHER_SIDE = "st111111112222-1";
const RESENTMENT = "st222222222222-0";
const BUYERS = "stbbbbbbbb2222-0";

const lesson = (id: string, l: Library = lib) => l.lessons.find((x) => x.id === id)!;
const card = (id: string, l: Library = lib) => l.cards.find((c) => c.id === id)!;
const studied = (id: string, l: Library = lib): Library => ({ ...l, lessons: l.lessons.map((x) => (x.id === id ? { ...x, sessions: 1, level: 1 } : x)) });
const patch = (l: Library, id: string, p: Partial<Card>): Library => ({ ...l, cards: l.cards.map((c) => (c.id === id ? { ...c, ...p } : c)) });
const allDue = (cards: Card[]): Card[] => cards.map((c) => ({ ...c, srs: { ...c.srs, state: "review", reps: 1, interval: 3, due: "2026-12-10T05:00:00.000Z" } }));
const shape = (ex: Exercise) => (ex.type === "mc" ? `mc:${ex.form ?? "plain"}` : ex.type);
const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);

/** Every string a written question holds: none of them may turn up in an exercise the app's own rules made. */
const writtenWords = lib.cards.filter((c) => c.by).flatMap((c) => [c.question!, c.answer!, ...(c.distractors ?? [])]);
function expectUntouched(exercises: Exercise[]) {
  for (const ex of exercises) {
    const own = lib.cards.filter((c) => ex.cardIds.includes(c.id));
    if (own.some((c) => c.by)) {
      expect(own).toHaveLength(1);
      expect(isWrittenQuestion(ex)).toBe(true);
      continue;
    }
    const text = JSON.stringify(ex);
    for (const w of writtenWords) expect(text.includes(JSON.stringify(w).slice(1, -1))).toBe(false);
  }
}

describe("the drill of a written theme (spec 54.6)", () => {
  it("teaches once, asks with choices, then its connection, and last asks without looking", () => {
    const ex = buildSession(lesson(SILENCE), lib.cards, lib.profile, now, seeded(1));
    expect(ex.map(shape)).toEqual(["teach", "mc:written", "mc:written", "mc:written", "mc:written", "ask"]);
    expect(ex[0]).toMatchObject({ title: "Silencing an Opinion", idea: lesson(SILENCE).idea, teach: lesson(SILENCE).teach, quote: { pageId: "lp1" }, cardIds: [] });
    expect(ex[4].cardIds).toEqual(["st333333332222-l1-q"]);
    expect(ex[5]).toMatchObject({ type: "ask", points: card(`${SILENCE}-3`).points, hint: card(`${SILENCE}-3`).hint });
    // An open question has no choices to offer.
    expect(ex[5]).not.toHaveProperty("options");
  });

  it("shuffles the choices, keeps all four, and carries the reason why", () => {
    const orders = new Set<string>();
    for (const seed of SEEDS) {
      const ex = writtenExercise(card(`${SILENCE}-0`), "choice", seeded(seed));
      if (ex.type !== "mc") throw new Error("not a choice");
      expect([...ex.options].sort()).toEqual([card(`${SILENCE}-0`).answer!, ...card(`${SILENCE}-0`).distractors!].sort());
      expect(ex.why).toBe(card(`${SILENCE}-0`).why);
      orders.add(ex.options.join("|"));
    }
    expect(orders.size).toBeGreaterThan(10);
  });

  it("shows nothing first from the second time on: the open question, then every question alone", () => {
    const l = studied(SILENCE);
    const ex = buildSession(lesson(SILENCE, l), l.cards, l.profile, now, seeded(1));
    expect(ex[0]).toMatchObject({ type: "ask", cardIds: [`${SILENCE}-3`] });
    expect(new Set(ex.map((e) => e.type))).toEqual(new Set(["ask"]));
    // Its choices are there to ask for.
    expect(ex.filter((e) => e.type === "ask" && e.options?.length === 4)).toHaveLength(4);
  });

  it("asks a question that is being relearned with its choices", () => {
    const l = patch(studied(SILENCE), `${SILENCE}-1`, { srs: { ...card(`${SILENCE}-1`).srs, state: "learning" } });
    const ex = buildSession(lesson(SILENCE, l), l.cards, l.profile, now, seeded(1));
    expect(shape(ex.find((e) => e.cardIds[0] === `${SILENCE}-1`)!)).toBe("mc:written");
  });

  it("never asks a question that was turned down", () => {
    const l = patch(lib, `${SILENCE}-3`, { bad: true });
    for (const x of [l, studied(SILENCE, l)]) expect(buildSession(lesson(SILENCE, x), x.cards, x.profile, now, seeded(2)).some((e) => e.cardIds.includes(`${SILENCE}-3`))).toBe(false);
  });
});

describe("a written theme keeps its pictures, and ends when nothing is left to ask (spec 54.6)", () => {
  const picture = (id: string): Card => ({ ...card(`${SILENCE}-0`), id, by: undefined, form: undefined, kind: "picture", question: undefined, term: "Mitochondrion", pageId: "lp1", crop: { x: 0, y: 0, w: 1, h: 1 } }) as unknown as Card;
  const drawn = { ...lib, cards: [...lib.cards, ...["p1", "p2", "p3", "p4"].map(picture)] };

  it("shows at most three of the pictures that moved to it, before the open question the first time and last after that", () => {
    const first = buildSession(lesson(SILENCE), drawn.cards, lib.profile, now, seeded(1)).map(shape);
    expect(first.filter((t) => t === "picture").length).toBe(3);
    expect(first[0]).toBe("teach");
    expect(first.at(-1)).toBe("ask");
    expect(first.slice(-4, -1)).toEqual(["picture", "picture", "picture"]);
    const again = buildSession(lesson(SILENCE, studied(SILENCE)), drawn.cards, lib.profile, now, seeded(1)).map(shape);
    expect(again.slice(-3)).toEqual(["picture", "picture", "picture"]);
  });

  it("is never next, nor in the plan, once its every question was turned down", () => {
    const own = lib.cards.filter((c) => c.lessonId === OTHER_SIDE);
    const silent = own.reduce((l, c) => flagQuestion(l, c.id, now), lib);
    const topics = projectLessons(silent, lesson(OTHER_SIDE).projectId);
    expect(openTopics(silent, topics).map((l) => l.id)).not.toContain(OTHER_SIDE);
    expect(openTopics(lib, topics).length).toBe(topics.length);
    expect(buildPlan(silent, now).days.flatMap((d) => d.items).some((i) => i.kind === "lesson" && i.lessonId === OTHER_SIDE)).toBe(false);
    expect(buildPlan(lib, now).days.flatMap((d) => d.items).some((i) => i.kind === "lesson" && i.lessonId === OTHER_SIDE)).toBe(true);
  });
});

describe("written and rule-built questions stay apart (spec 54)", () => {
  // Questions an assistant added (`add_more`) to a topic the app's rules built.
  const added: Library = { ...lib, cards: [...lib.cards, ...[0, 1, 2, 3, 4].map((i): Card => ({ ...card(`${OTHER_SIDE}-0`), id: `add-${i}`, lessonId: "lDone", question: `Added question ${i}?` }))] };

  it("adds them to the end of the topic, at most three, in ten questions at most", () => {
    for (const seed of SEEDS) {
      const ex = buildSession(lesson("lDone", added), added.cards, added.profile, now, seeded(seed));
      expect(ex.length).toBeLessThanOrEqual(10);
      expect(ex.slice(-3).map(shape)).toEqual(["mc:written", "mc:written", "mc:written"]);
      expect(ex.slice(0, -3).every((e) => e.cardIds.every((id) => !card(id, added).by))).toBe(true);
      expectUntouched(ex.slice(0, -3));
    }
  });

  it("a review asks a written question once, as it was written, and never lends its words", () => {
    const cards = allDue(lib.cards);
    for (const seed of SEEDS) {
      const ex = buildPractice(cards, now, seeded(seed), 30);
      expectUntouched(ex);
      const ids = ex.filter(isWrittenQuestion).flatMap((e) => e.cardIds);
      expect(new Set(ids).size).toBe(ids.length);
    }
    const all = buildPractice(cards, now, seeded(1), 60).filter(isWrittenQuestion);
    expect(all).toHaveLength(lib.cards.filter((c) => c.by).length);
    // Nothing to look at first: each one is asked alone.
    expect(all.every((e) => e.type === "ask")).toBe(true);
  });

  it("a review of written questions alone ends when each was asked", () => {
    const cards = allDue(lib.cards.filter((c) => c.lessonId === BUYERS && c.by));
    expect(buildPractice(cards, now, seeded(1))).toHaveLength(cards.length);
  });

  it("a practice test asks only written questions that have choices", () => {
    for (const seed of SEEDS) {
      const l = patch(lib, `${SILENCE}-0`, { bad: true });
      const ex = buildPracticeTest(l.lessons, l.cards, seeded(seed), 40);
      expectUntouched(ex);
      const ids = ex.flatMap((e) => e.cardIds);
      expect(ex.filter(isWrittenQuestion).every((e) => shape(e) === "mc:written")).toBe(true);
      expect(ids).toContain(`${SILENCE}-1`);
      expect(ids).not.toContain(`${SILENCE}-0`);
      expect(ids).not.toContain(`${SILENCE}-3`);
    }
    expect(testable(card(`${SILENCE}-3`))).toBe(false);
  });

  it("a review of misses and Practice both keep a written question whole", () => {
    const flagged = patch(lib, `${SILENCE}-1`, { bad: true });
    for (const seed of SEEDS) {
      const misses = buildFromCards(flagged.cards, flagged.cards, seeded(seed));
      expectUntouched(misses);
      expect(misses.some((e) => e.cardIds.includes(`${SILENCE}-1`))).toBe(false);
      const both = buildConnection(SILENCE, RESENTMENT, flagged.cards, now, seeded(seed));
      expectUntouched(both);
      expect(both.length).toBe(new Set(both.flatMap((e) => e.cardIds)).size);
      expect(both.every((e) => e.type === "ask")).toBe(true);
    }
  });

  it("leaves a written question to its writer", () => {
    expect(writerInput(added, "lDone").map((c) => c.id)).toEqual(["c3"]);
  });
});

describe("answers and grades (spec 54.6)", () => {
  const withChoices = reviewExercise(card(`${SILENCE}-0`), seeded(1));
  const open = reviewExercise(card(`${SILENCE}-3`), seeded(1));

  it("picking from the choices is hard when right and comes back when wrong", () => {
    expect(checkAnswer(withChoices, { kind: "choice", value: card(`${SILENCE}-0`).answer! })).toMatchObject({ verdict: "correct", grade: "hard", why: card(`${SILENCE}-0`).why });
    expect(checkAnswer(withChoices, { kind: "choice", value: card(`${SILENCE}-0`).distractors![0] })).toMatchObject({ verdict: "wrong", grade: "again", solution: card(`${SILENCE}-0`).answer });
  });

  it("an answer in the learner's own words keeps the grade they marked", () => {
    expect((["again", "hard", "good"] as const).map((grade) => checkAnswer(open, { kind: "recall", grade, helped: false }).verdict)).toEqual(["wrong", "close", "correct"]);
  });

  it("grades by the points ticked, else by the learner's word, and known with help is hard", () => {
    const g = (ticked: boolean[], mark: "forgot" | "almost" | "knew" | null, helped: boolean) => openGrade({ ticked, mark, helped });
    expect([g([true, true, true], null, false), g([true, true, true], null, true), g([true, true, false], null, false), g([true, false, false], null, false)]).toEqual(["good", "hard", "hard", "again"]);
    expect([g([], "knew", false), g([], "knew", true), g([], "almost", false), g([], "forgot", false), g([], null, false)]).toEqual(["good", "hard", "hard", "again", "again"]);
  });

  it("a missed question asked alone comes back with its choices, when it has them", () => {
    expect(askedAgain(withChoices)).toMatchObject({ id: withChoices.id, type: "mc", form: "written", why: card(`${SILENCE}-0`).why });
    expect(askedAgain(open)).toBe(open);
  });
});

describe("what a drill counts (spec 54.6)", () => {
  const first = () => startSession(buildSession(lesson(SILENCE), lib.cards, lib.profile, now, seeded(1)), 0);
  const step = (s: SessionState, ok: boolean, helped = false) => answerCurrent(s, ok ? "correct" : "wrong", ok ? "good" : "again", helped);

  it("the teaching step only moves the bar", () => {
    const s = first();
    expect([s.total, progress(s)]).toEqual([5, 0]);
    const t = passTeach(s);
    expect(current(t)!.type).toBe("mc");
    expect([t.total, t.combo, t.mistakes, t.correctFirst, t.graded]).toEqual([5, 0, 0, 0, {}]);
    expect(progress(t)).toBeCloseTo(1 / 6);
    // Only a teaching step can be passed.
    expect(passTeach(t)).toBe(t);
    expect(questionsIn(s.queue)).toHaveLength(5);
  });

  it("from memory counts each question asked alone once, right without help", () => {
    const l = studied(SILENCE);
    let s = startSession(buildSession(lesson(SILENCE, l), l.cards, l.profile, now, seeded(1)), 0);
    expect(s.queue.map(shape)).toEqual(["ask", "ask", "ask", "ask", "ask"]);
    // Missed; half right (hard); right with a hint; right alone; right alone.
    s = step(s, false).state;
    s = answerCurrent(s, "close", "hard").state;
    s = step(s, true, true).state;
    s = step(s, true).state;
    s = step(s, true).state;
    expect([s.asked, s.fromMemory, s.queue.length]).toEqual([5, 3, 1]);
    // The one missed comes back; getting it right then is not from memory, and is no second grade.
    const again = step(s, true);
    expect([again.state.asked, again.state.fromMemory, isFinished(again.state)]).toEqual([5, 3, true]);
    expect(again.newlyGraded).toEqual({});
    expect(progress(again.state)).toBe(1);
  });

  it("a drill that asked nothing alone has nothing to say about memory", () => {
    let s = passTeach(first());
    while (current(s)!.type === "mc") s = step(s, true).state;
    expect([s.asked, s.fromMemory]).toEqual([0, 0]);
    expect(step(s, true).state).toMatchObject({ asked: 1, fromMemory: 1 });
  });

  it("a question turned down leaves the drill, and one already answered still counts", () => {
    let s = passTeach(first());
    const id = current(s)!.cardIds[0];
    s = step(s, false).state;
    expect(s.queue.filter((e) => e.cardIds.includes(id))).toHaveLength(1);
    s = dropCard(s, id);
    expect(s.queue.some((e) => e.cardIds.includes(id))).toBe(false);
    expect(s.total).toBe(5);
    while (!isFinished(s)) s = step(s, true).state;
    expect([progress(s), s.correctFirst, s.mistakes]).toEqual([1, 4, 1]);
    // Turned down before it was ever asked: it is no question of this drill.
    const fresh = dropCard(first(), `${SILENCE}-3`);
    expect([fresh.total, fresh.queue.length]).toEqual([4, 5]);
    expect(dropCard(fresh, "nobody")).toBe(fresh);
  });

  it("a question turned down with its answer in view but not marked is passed: no miss, no grade, nothing to remember", () => {
    const l = studied(SILENCE);
    const s = startSession(buildSession(lesson(SILENCE, l), l.cards, l.profile, now, seeded(1)), 0);
    const t = dropCard(s, current(s)!.cardIds[0]);
    expect([t.mistakes, t.asked, t.fromMemory, t.graded, t.attempts, t.total]).toEqual([0, 0, 0, {}, {}, s.total - 1]);
    expect(current(t)!.cardIds).toEqual(s.queue[1].cardIds);
    expect(answeredAny(t)).toBe(false);
    expect(answeredAny(step(t, false).state)).toBe(true);
  });
});

describe("not a good question (spec 54.6)", () => {
  it("takes it out for good, and says once who wrote it and what it asked for", () => {
    const l = flagQuestion(lib, `${SILENCE}-0`, now);
    expect(card(`${SILENCE}-0`, l).bad).toBe(true);
    expect(askable(card(`${SILENCE}-0`, l))).toBe(false);
    expect(l.events.at(-1)).toMatchObject({ name: "question_flagged", props: { by: "assistant", form: "why" } });
    expect(flagQuestion(l, `${SILENCE}-0`, now)).toBe(l);
    // Only written questions can be turned down.
    expect(flagQuestion(lib, "c3", now)).toBe(lib);
  });

  it("is never due again, in the plan, in Practice or as the next review", () => {
    const cards = lib.cards.filter((c) => c.lessonId === BUYERS && c.by);
    const l: Library = { ...lib, cards: allDue(cards).map((c) => ({ ...c, bad: true })) };
    expect(buildPlan(l, now).days[0].items.some((i) => i.kind === "review")).toBe(false);
    expect(buildPractice(l.cards, now, seeded(1))).toEqual([]);
    expect(nextDueDate(l.cards)).toBeNull();
    expect(buildPlan({ ...l, cards: allDue(cards) }, now).days[0].items.some((i) => i.kind === "review")).toBe(true);
  });
});

describe("connections, added questions and the blank page (spec 54.6)", () => {
  it("a connection asks its own question, with its choices the first time and alone after", () => {
    const c = linkCard(lib.cards, "st333333332222-l1")!;
    expect(c.id).toBe("st333333332222-l1-q");
    expect(addedExercise(c, seeded(1)).type).toBe("mc");
    expect(addedExercise(allDue([c])[0], seeded(1)).type).toBe("ask");
    expect(linkCard(flagQuestion(lib, c.id, now).cards, "st333333332222-l1")).toBeUndefined();
  });

  it("marks the studied themes, and one never studied only when the answer brings it back", () => {
    const l = studied(OTHER_SIDE);
    const list = (text: string) => blankThemes(l, "liberty", text).map((t) => [t.lesson.id, t.recalled]);
    expect(list("nothing at all")).toEqual([[OTHER_SIDE, false]]);
    expect(list("Silencing an opinion robs everyone of the truth")).toEqual([
      [SILENCE, true],
      [OTHER_SIDE, false],
    ]);
  });

  it("brings missed themes back with their open questions, or their first question asked alone", () => {
    expect(bringBack(lib.cards, [OTHER_SIDE, SILENCE], seeded(1)).map((e) => [e.type, e.cardIds[0]])).toEqual([
      ["ask", `${OTHER_SIDE}-3`],
      ["ask", `${SILENCE}-3`],
    ]);
    const flagged = patch(lib, `${SILENCE}-3`, { bad: true });
    expect(bringBack(flagged.cards, [SILENCE], seeded(1)).map((e) => [e.type, e.cardIds[0]])).toEqual([["ask", `${SILENCE}-0`]]);
  });

  it("offers no practice test on a set whose questions are all open", () => {
    expect(onlyOpenQuestions(lib.cards, "liberty")).toBe(false);
    const open = lib.cards.filter((c) => c.projectId === "econ" && c.by);
    expect(onlyOpenQuestions(open, "econ")).toBe(true);
    // A set the app's rules built is not one.
    expect(onlyOpenQuestions([], "econ")).toBe(false);
  });
});
