import { describe, expect, it } from "vitest";
import { celebrationFor, celebrationWords, drillCelebration, rememberedCards, streakMilestone } from "./celebrate";
import { cleanEvent } from "./pilot";
import { recordStreakDay } from "./streak";
import { withCelebration } from "../lib/actions";
import { emptyLibrary } from "./library";
import { newSrs } from "./srs";
import type { Streak } from "./streak";
import type { Card, Library, ProofAttempt } from "./types";

const streak = (current: number, studiedToday: boolean): Streak => ({ current, longest: current, studiedToday, repairReady: false, repairedYesterday: false });
const card: Card = { id: "c1", projectId: "p", lessonId: "l", kind: "fact", statement: "A person's name is to that person the sweetest sound.", srs: newSrs() } as unknown as Card;
const recall = (day: string, session: string): ProofAttempt => ({ card: "c1", mode: "recall", session, at: `${day}T12:00:00.000Z`, day, dueAt: `${day}T08:00:00.000Z`, began: `${day}T11:59:00.000Z`, assisted: false, verdict: "correct" });
const withProofs = (attempts: ProofAttempt[]): Library => ({
  ...emptyLibrary(),
  cards: [card],
  webStudy: { schema: 1, exposures: { c1: { at: "2026-10-01T12:00:00.000Z", day: "2026-10-01" } }, proofs: Object.fromEntries(attempts.map((a) => [`${a.session}|c1|recall|`, a])) },
});
const now = new Date("2026-10-12T12:00:00.000Z");

describe("celebrations (spec 28)", () => {
  it("streak milestones count once, with the day's first drill", () => {
    expect(streakMilestone(streak(6, false), streak(7, true))).toBe(7);
    expect(streakMilestone(streak(7, true), streak(7, true))).toBeUndefined();
    expect(streakMilestone(streak(5, false), streak(6, true))).toBeUndefined();
    // A free repair can jump past a milestone; it still counts.
    expect(streakMilestone(streak(29, false), streak(31, true))).toBe(30);
  });

  it("ideas newly remembered come first, then a milestone, then the topic's level", () => {
    const before = withProofs([recall("2026-10-02", "s1")]);
    const after = withProofs([recall("2026-10-02", "s1"), recall("2026-10-09", "s2")]);
    const rememberedBefore = rememberedCards(before, ["c1"], now);
    expect(rememberedBefore.size).toBe(0);
    const base = { rememberedBefore, cardIds: ["c1"], streakBefore: streak(6, false), streakAfter: streak(7, true), level: 2, now };
    expect(celebrationFor({ ...base, after })).toMatchObject({ kind: "remembered", cards: [{ id: "c1" }] });
    expect(celebrationFor({ ...base, after: before })).toEqual({ kind: "streak", days: 7 });
    expect(celebrationFor({ ...base, after: before, streakBefore: streak(3, false), streakAfter: streak(4, true) })).toEqual({ kind: "topic", level: 2 });
    // A review that only kept the streak going has nothing to celebrate.
    expect(celebrationFor({ ...base, after: before, level: undefined, streakBefore: streak(3, false), streakAfter: streak(4, true) })).toBeNull();
    // An idea remembered before this drill is not celebrated again.
    expect(celebrationFor({ ...base, after, rememberedBefore: new Set(["c1"]), level: undefined, streakBefore: streak(3, true), streakAfter: streak(3, true) })).toBeNull();
  });
});

describe("celebration words and the finished drill (spec 28)", () => {
  it("says one short line for each moment, and fills the ring from where it was", () => {
    expect(celebrationWords({ kind: "remembered", cards: [card] })).toEqual({ title: "1 Idea Remembered", line: "Typed from memory on two days, a week or more after you first saw it.", from: 0, to: 1 });
    expect(celebrationWords({ kind: "remembered", cards: [card, { ...card, id: "c2" }] }).title).toBe("2 Ideas Remembered");
    expect(celebrationWords({ kind: "streak", days: 30 })).toEqual({ title: "30-Day Streak", line: "A month of study in a row.", from: 0, to: 1 });
    expect(celebrationWords({ kind: "topic", level: 2 })).toEqual({ line: "Level 2 of 5. Finish it again to reach level 3.", from: 0.2, to: 0.4 });
    expect(celebrationWords({ kind: "topic", level: 5 })).toMatchObject({ line: "Level 5 of 5, the highest.", from: 0.8, to: 1 });
  });

  it("a lesson's level counts only when it went up", () => {
    const at = new Date(2026, 9, 12, 12);
    const lesson = { id: "l", projectId: "p", title: "Being Liked", summary: "", kind: "theme" as const, order: 0, level: 1, sessions: 1 };
    const before: Library = { ...emptyLibrary(), lessons: [lesson] };
    const up = recordStreakDay({ ...before, lessons: [{ ...lesson, level: 2, sessions: 2 }] }, at);
    const o = { rememberedBefore: new Set<string>(), cardIds: [], lessonId: "l", now: at };
    expect(drillCelebration(before, up, o)).toEqual({ kind: "topic", level: 2 });
    const top = { ...before, lessons: [{ ...lesson, level: 5 }] };
    expect(drillCelebration(top, recordStreakDay(top, at), o)).toBeNull();
    // Outside a pilot run nothing is logged, and the library is the one finished.
    const out = withCelebration(before, up, o);
    expect(out.lib).toBe(up);
    expect(out.celebration).toEqual({ kind: "topic", level: 2 });
  });

  it("the pilot log keeps the moment's kind and number, nothing else", () => {
    const e = cleanEvent({ run: "r1", seq: 1, t: "2026-10-12T12:00:00.000Z", day: "2026-10-12", name: "celebration_shown", props: { celebration: "streak", streak: 7, title: "7-Day Streak" } });
    expect(e?.props).toEqual({ celebration: "streak", streak: 7 });
    expect(cleanEvent({ run: "r1", seq: 2, t: "2026-10-12T12:00:00.000Z", day: "2026-10-12", name: "celebration_shown", props: { celebration: "confetti" } })?.props).toBeUndefined();
  });
});
