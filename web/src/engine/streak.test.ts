import { describe, expect, it } from "vitest";
import { memoryPoint } from "../lib/drill-log";
import { finishLesson, finishPractice } from "../lib/actions";
import type { Exercise } from "./exercises";
import { emptyLibrary, normalizeLibrary, weekStats } from "./library";
import { profileStats } from "./profile";
import { recordStreakDay, shiftDay, streakDays, streakOf } from "./streak";
import type { Library } from "./types";

// Local noon on a day of October 2026, so time zones never move the date.
const at = (day: number) => new Date(2026, 9, day, 12);
const iso = (day: number) => `2026-10-${String(day).padStart(2, "0")}`;
const studied = (...days: number[]): Library => days.reduce((l, d) => recordStreakDay(l, at(d)), emptyLibrary());

describe("kind streak (spec 27)", () => {
  it("counts days in a row and is alive until the end of the next day", () => {
    expect(streakOf(emptyLibrary(), at(10))).toMatchObject({ current: 0, longest: 0, studiedToday: false, repairReady: false });
    const lib = studied(8, 9, 10);
    expect(streakOf(lib, at(10))).toMatchObject({ current: 3, studiedToday: true });
    expect(streakOf(lib, at(11))).toMatchObject({ current: 3, studiedToday: false, repairReady: false });
  });

  it("repairs one missed day for free, at most once in 7 days", () => {
    const lib = studied(8, 9, 10);
    // Yesterday (the 11th) was missed: the streak waits, and studying today repairs it.
    expect(streakOf(lib, at(12))).toMatchObject({ current: 3, repairReady: true });
    const repaired = recordStreakDay(lib, at(12));
    expect(streakOf(repaired, at(12))).toMatchObject({ current: 5, studiedToday: true, repairedYesterday: true, nextRepair: iso(18) });
    // A second miss three days later is not repaired, so a new streak starts.
    const again = recordStreakDay(repaired, at(15));
    expect(streakOf(repaired, at(14))).toMatchObject({ current: 0, repairReady: false });
    expect(streakOf(again, at(15))).toMatchObject({ current: 1, longest: 5 });
    // Seven days after the last repair, the next one is free again.
    const later = studied(1, 3, 4, 5, 6, 7, 8, 9, 11);
    expect(streakOf(later, at(11))).toMatchObject({ current: 11, repairedYesterday: true });
  });

  it("two missed days start a new streak; the longest one is kept", () => {
    const lib = studied(1, 2, 3, 4, 7);
    expect(streakOf(lib, at(7))).toMatchObject({ current: 1, longest: 4 });
    expect(streakOf(studied(1, 2), at(5))).toMatchObject({ current: 0, repairReady: false });
    const old = { ...emptyLibrary(), stats: { ...emptyLibrary().stats, longestStreak: 40 } };
    expect(streakOf(recordStreakDay(old, at(3)), at(3)).longest).toBe(40);
  });

  it("reads days with XP from before the kind streak, a backup or the iPhone app; never future days", () => {
    const base = emptyLibrary();
    const lib = { ...base, stats: { ...base.stats, dayXP: { [iso(8)]: 12, [iso(9)]: 5, [iso(30)]: 3 } } };
    expect(streakDays(lib, at(10))).toEqual([iso(8), iso(9)]);
    expect(streakOf(recordStreakDay(lib, at(10)), at(10)).current).toBe(3);
  });

  it("recording a day twice changes nothing, and the days survive normalizing", () => {
    const lib = studied(10);
    expect(recordStreakDay(lib, at(10))).toBe(lib);
    expect(lib.webStudy?.streakDays).toEqual({ [iso(10)]: 1 });
    expect(lib.stats.dayXP[iso(10)]).toBe(0);
    const round = normalizeLibrary(JSON.parse(JSON.stringify({ ...lib, webStudy: { ...lib.webStudy, streakDays: { [iso(10)]: 1, bad: 1, [iso(9)]: 2 } } })));
    expect(round.webStudy?.streakDays).toEqual({ [iso(10)]: 1 });
  });

  it("moves across a month end", () => {
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("Profile and Your week read the streak days", () => {
    const lib = studied(8, 9, 10);
    expect(profileStats(lib, at(10))).toMatchObject({ streak: 3, longestStreak: 3 });
    expect(weekStats(lib, at(10)).daysActive).toBe(3);
    expect(weekStats(lib, at(16)).daysActive).toBe(1);
  });
});

describe("XP from memory (spec 27)", () => {
  const typed = (prompt: string, answer: string, card = "c1"): Exercise => ({ id: "x", cardIds: [card], projectId: "p", type: "type", prompt, accepted: [answer], answer });
  const choice: Exercise = { id: "m", cardIds: ["c1"], projectId: "p", type: "mc", prompt: "Which structure is first in, first out?", options: ["queue", "stack"], answer: "queue" };
  const none = new Set<string>();

  it("gives 1 for a first answer typed right from memory, and nothing otherwise", () => {
    const ex = typed("A ____ serves items first in, first out.", "queue");
    expect(memoryPoint({ ex, verdict: "correct", first: true }, none)).toBe(1);
    expect(memoryPoint({ ex, verdict: "close", first: true }, none)).toBe(0);
    expect(memoryPoint({ ex, verdict: "wrong", first: true }, none)).toBe(0);
    expect(memoryPoint({ ex, verdict: "correct", first: false }, none)).toBe(0);
    expect(memoryPoint({ ex: choice, verdict: "correct", first: true }, none)).toBe(0);
  });

  it("gives nothing when the card was already seen or the answer is in the question", () => {
    expect(memoryPoint({ ex: typed("A ____ serves items first in, first out.", "queue"), verdict: "correct", first: true }, new Set(["c1"]))).toBe(0);
    expect(memoryPoint({ ex: typed("A queue serves items first in, first ____ .", "queue"), verdict: "correct", first: true }, none)).toBe(0);
  });

  it("the rest of a quote typed from its opening words is from memory", () => {
    const quote: Exercise = { id: "q", cardIds: ["c2"], projectId: "p", type: "q-recall", target: "Be one.", starts: "Waste no more time" };
    expect(memoryPoint({ ex: quote, verdict: "correct", first: true }, none)).toBe(1);
  });

  it("finishing a lesson or a review adds only that XP and records the day", () => {
    const summary = { total: 5, correctFirst: 5, applyCorrect: 1, mistakes: 0, accuracy: 1, seconds: 60, maxCombo: 5 };
    const base = emptyLibrary();
    const lesson = { id: "l1", projectId: "p", title: "Queues", order: 0, level: 0, sessions: 0, cardIds: [] } as unknown as Library["lessons"][number];
    const lib = { ...base, lessons: [lesson] };
    const one = finishLesson(lib, "l1", summary, 2, at(9));
    expect(one.stats.xp).toBe(2);
    expect(one.lessons[0]).toMatchObject({ sessions: 1, level: 1 });
    // A drill with no answers from memory still keeps the streak.
    const two = finishPractice(one, summary, 5, 0, at(10));
    expect(two.stats.xp).toBe(2);
    expect(streakOf(two, at(10)).current).toBe(2);
    expect(two.events.map((e) => [e.name, e.props?.xp])).toEqual([
      ["session_done", 2],
      ["review_done", 0],
    ]);
  });
});
