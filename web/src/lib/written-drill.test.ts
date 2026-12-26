import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { teachExercise, writtenExercise } from "@/engine/drill-written";
import { cleanProps } from "@/engine/events";
import { normalizeLibrary, type RawLibrary } from "@/engine/library";
import { applyStudyRows, type StudyRow } from "@/engine/study";
import { applyGrades, finishLesson, finishPractice } from "./actions";
import { memoryPoint } from "./drill-log";
import { sourceOf } from "./written-drill";

const fx = JSON.parse(readFileSync(resolve(__dirname, "../../../shared/fixtures/study-cases.json"), "utf8")) as { now: string; before: RawLibrary; rows: StudyRow[] };
const now = new Date(fx.now);
const lib = applyStudyRows(normalizeLibrary(fx.before, now), fx.rows, now);
const card = (id: string) => lib.cards.find((c) => c.id === id)!;
const SILENCE = "st111111112222-0";

describe("a written question's source (spec 54.6)", () => {
  it("is its page, never its question and answer run together", () => {
    const ask = writtenExercise(card(`${SILENCE}-3`), "recall");
    expect(sourceOf(lib, ask)).toMatchObject({ book: "On Liberty", pageNumber: 33, text: lib.pages.find((p) => p.id === "lp1")!.text });
    // A connection's question comes from no page.
    expect(sourceOf(lib, writtenExercise(card("st333333332222-l1-q"), "choice"))).toBeNull();
    // Its page was deleted here.
    expect(sourceOf({ ...lib, pages: [] }, ask)).toBeNull();
  });

  it("is the quote's page while a theme teaches", () => {
    const lesson = lib.lessons.find((l) => l.id === SILENCE)!;
    expect(sourceOf(lib, teachExercise(lesson))).toMatchObject({ book: "On Liberty", pageNumber: 33 });
    expect(sourceOf(lib, teachExercise({ ...lesson, quote: undefined }))).toBeNull();
  });
});

describe("what a written drill counts (spec 54.6, 54.11)", () => {
  const done = { total: 5, correctFirst: 4, applyCorrect: 0, mistakes: 1, accuracy: 0.8, seconds: 90, maxCombo: 3 };
  const props = (s: object) => finishLesson(lib, SILENCE, { ...done, ...s }, 0, now).events.at(-1)!;

  it("says how many questions were asked alone, and how many came from memory", () => {
    expect(props({ asked: 3, fromMemory: 2 })).toMatchObject({ name: "session_done", props: { asked: 3, fromMemory: 2, accuracy: 0.8 } });
    // None right is a count too.
    expect(props({ asked: 3, fromMemory: 0 }).props).toMatchObject({ asked: 3, fromMemory: 0 });
    expect(props({ asked: 0, fromMemory: 0 }).props).not.toHaveProperty("asked");
    expect(cleanProps(props({ asked: 3, fromMemory: 2 }).props)).toEqual({ accuracy: 0.8, seconds: 90, xp: 0, asked: 3, fromMemory: 2 });
  });

  it("counts them in a review too", () => {
    const review = (s: object) => finishPractice(lib, { ...done, ...s }, 5, 0, now).events.at(-1)!;
    expect(review({ asked: 5, fromMemory: 4 })).toMatchObject({ name: "review_done", props: { count: 5, asked: 5, fromMemory: 4 } });
    expect(review({}).props).not.toHaveProperty("asked");
  });

  it("an older answer given in a chat never counts on top of one given here", () => {
    const id = `${SILENCE}-0`;
    const here = applyGrades(lib, { [id]: "good" }, now);
    const row = (at: string): StudyRow => ({ id: "99999999-0000-4000-8000-000000000000", kind: "answer", created_at: at, body: { cardId: id, grade: "again" } });
    const srs = (l: typeof lib) => l.cards.find((c) => c.id === id)!.srs;
    expect(srs(applyStudyRows(here, [row(new Date(now.getTime() - 60_000).toISOString())], now))).toEqual(srs(here));
    expect(srs(applyStudyRows(here, [row(new Date(now.getTime() + 60_000).toISOString())], now))).not.toEqual(srs(here));
    // A card the app built is never asked in a chat, so it keeps nothing extra.
    const own = lib.cards.find((c) => !c.by)!;
    expect(applyGrades(lib, { [own.id]: "good" }, now).cards.find((c) => c.id === own.id)).not.toHaveProperty("answered");
  });

  it("gives no XP: those are for typed answers the app checks", () => {
    for (const ex of [writtenExercise(card(`${SILENCE}-0`), "choice"), writtenExercise(card(`${SILENCE}-0`), "recall")]) expect(memoryPoint({ ex, verdict: "correct", first: true }, new Set())).toBe(0);
  });
});
