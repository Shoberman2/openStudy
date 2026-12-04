import { describe, expect, it } from "vitest";
import { memoryPoint } from "../lib/drill-log";
import { applyDelta, diffLibrary, restrictDelta, touchedBy } from "./delta";
import { finishLesson, finishPractice, finishTest } from "../lib/actions";
import type { Exercise } from "./exercises";
import { emptyLibrary, exportLibrary, mergeLibrary, normalizeLibrary, weekStats } from "./library";
import { untilNextCheck } from "../lib/use-local-day";
import { profileStats } from "./profile";
import { keepLongest, recordStreakDay, shiftDay, streakDays, streakOf } from "./streak";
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

  it("a Practice Test finished at midnight makes one streak day, with its XP on that day", () => {
    const end = new Date(2026, 9, 4, 23, 59, 59, 999);
    const lib = finishTest(emptyLibrary(), {}, 1, { projectId: "p", questions: 1 }, end);
    expect(Object.keys(lib.stats.dayXP)).toEqual([iso(4)]);
    expect(lib.stats.dayXP[iso(4)]).toBe(1);
    expect(Object.keys(lib.webStudy?.streakDays ?? {})).toEqual([iso(4)]);
    expect(streakOf(lib, at(5))).toMatchObject({ current: 1, longest: 1 });
    expect(lib.events.at(-1)).toMatchObject({ name: "test_done", t: end.toISOString() });
  });

  it("the longest streak counts a day recorded ahead of the local date, so a time zone never lowers it", () => {
    // Days on the 2nd and 4th (the 3rd repaired) from before the longest was kept, with a stored longest of 1.
    const base = emptyLibrary();
    const lib: Library = { ...base, stats: { ...base.stats, xp: 10, dayXP: { [iso(2)]: 5, [iso(4)]: 5 }, longestStreak: 1 } };
    expect(streakOf(lib, at(4))).toMatchObject({ current: 3, longest: 3 });
    // Read where it is still the 3rd: the 4th is not today yet, but it was studied.
    expect(streakOf(lib, at(3))).toMatchObject({ current: 1, longest: 3, studiedToday: false });
    expect(profileStats(lib, at(3)).longestStreak).toBe(3);
    expect(keepLongest(lib, at(3)).stats.longestStreak).toBe(3);
    // The current streak and its repair still go by the local date.
    expect(streakDays(lib, at(3))).toEqual([iso(2)]);
    expect(streakOf(lib, at(3)).nextRepair).toBeUndefined();
  });

  it("the legacy freeze counter never raises the longest streak", () => {
    const base = emptyLibrary();
    let lib: Library = { ...base, stats: { ...base.stats, freezes: 2 } };
    const summary = { total: 1, correctFirst: 1, applyCorrect: 0, mistakes: 0, accuracy: 1, seconds: 30, maxCombo: 1 };
    for (const d of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 18, 19]) lib = finishPractice(lib, summary, 1, 1, at(d));
    // The 15th is repaired; the 17th is within 7 days of it, so a new streak starts on the 18th.
    expect(streakOf(lib, at(19))).toMatchObject({ current: 2, longest: 16 });
    expect(profileStats(lib, at(19)).longestStreak).toBe(16);
  });

  it("XP gains are kept for 30 dates; an older one a stale tab still holds is not counted again", () => {
    const summary = { total: 1, correctFirst: 1, applyCorrect: 0, mistakes: 0, accuracy: 1, seconds: 30, maxCombo: 1 };
    const old = finishPractice(emptyLibrary(), summary, 1, 2, new Date(2026, 8, 1, 12));
    const now = finishPractice(old, summary, 1, 3, at(10));
    expect(now.stats.recentXP?.map((g) => g.day)).toEqual([iso(10)]);
    // A tab still on the September library finishes a drill today: only its new gain is added.
    const stale = diffLibrary(old, finishPractice(old, summary, 1, 1, at(10)))!;
    expect(applyDelta(now, stale).stats.xp).toBe(6);
  });

  it("a backup merged in keeps the longest streak the merged days make", () => {
    const merged = mergeLibrary(studied(1, 2), normalizeLibrary(JSON.parse(JSON.stringify(exportLibrary(studied(3, 4))))));
    expect(merged.stats.longestStreak).toBe(4);
    // Seen from the 3rd (a time zone where the 4th has not come yet), the longest stays 4.
    expect(streakOf(merged, at(3))).toMatchObject({ longest: 4 });
  });

  it("a day added later that moves a free repair never lowers the longest streak", () => {
    const lib = studied(1, 5, 7, 8, 9, 10);
    expect(streakOf(lib, at(10))).toMatchObject({ current: 6, longest: 6 });
    // A second device's backup with the 3rd: the repair now falls on the 2nd, so the 6th is not repaired.
    const merged = mergeLibrary(lib, normalizeLibrary(JSON.parse(JSON.stringify(exportLibrary(studied(3))))));
    expect(streakOf(merged, at(10))).toMatchObject({ current: 4, longest: 6 });
    expect(profileStats(merged, at(10)).longestStreak).toBe(6);
  });

  it("looks at the date again at local midnight, and at least once a minute", () => {
    expect(untilNextCheck(new Date(2026, 9, 10, 23, 59, 30))).toBe(31_000);
    expect(untilNextCheck(new Date(2026, 9, 10, 12))).toBe(60_000);
    expect(untilNextCheck(new Date(2026, 9, 10, 23, 59, 59, 999))).toBe(1001);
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
    const quote: Exercise = { id: "q", cardIds: ["c2"], projectId: "p", type: "q-recall", target: "Waste no more time arguing about what a good man should be. Be one.", starts: "Waste no more" };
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

describe("XP and streak days between two tabs (spec 27)", () => {
  const summary = { total: 5, correctFirst: 5, applyCorrect: 0, mistakes: 0, accuracy: 1, seconds: 60, maxCombo: 5 };
  it("two drills finished at once both keep their XP and their study day", () => {
    const stored = finishPractice(emptyLibrary(), summary, 5, 10, at(9));
    // Both tabs read the same library, then finish: one with 2 XP, one with none.
    const a = diffLibrary(stored, finishPractice(stored, summary, 5, 2, at(10)))!;
    const b = diffLibrary(stored, finishPractice(stored, summary, 5, 0, at(10)))!;
    for (const order of [[a, b], [b, a]]) {
      const out = order.reduce(applyDelta, stored);
      expect(out.stats.xp).toBe(12);
      expect(out.stats.dayXP).toEqual({ [iso(9)]: 10, [iso(10)]: 2 });
    }
  });

  it("XP earned in two tabs at once adds up, and a change applied again counts once", () => {
    const stored = finishPractice(emptyLibrary(), summary, 5, 10, at(9));
    const a = diffLibrary(stored, finishPractice(stored, summary, 5, 2, at(10)))!;
    const b = diffLibrary(stored, finishPractice(stored, summary, 5, 3, at(10)))!;
    for (const order of [[a, b], [b, a]]) {
      const out = order.reduce(applyDelta, stored);
      expect(out.stats.xp).toBe(15);
      expect(out.stats.dayXP).toEqual({ [iso(9)]: 10, [iso(10)]: 5 });
      // Written again after a failed write, whole or limited to what a later change touched.
      const again = applyDelta(applyDelta(out, order[0]), restrictDelta(order[1], touchedBy([order[0]]))!);
      expect(again.stats.xp).toBe(15);
      expect(again.stats.dayXP[iso(10)]).toBe(5);
      // A backup has the total, without the gain ids.
      const backup = normalizeLibrary(JSON.parse(JSON.stringify(exportLibrary(out))));
      expect(backup.stats.xp).toBe(15);
      expect(backup.stats.recentXP).toBeUndefined();
      expect(mergeLibrary(emptyLibrary(), backup).stats.xp).toBe(15);
    }
    // A later change that overtakes one whose write failed carries both gains; the failed one, written
    // after it, counts nothing again.
    const a1 = finishPractice(stored, summary, 5, 2, at(10));
    const failed = diffLibrary(stored, a1)!;
    const later = diffLibrary(a1, finishPractice(a1, summary, 5, 3, at(10)))!;
    const overtaken = applyDelta(applyDelta(stored, later), failed);
    expect(overtaken.stats.xp).toBe(15);
    expect(overtaken.stats.dayXP[iso(10)]).toBe(5);
    // With another tab's 4 XP stored first, everything adds up once.
    const other = applyDelta(stored, diffLibrary(stored, finishPractice(stored, summary, 5, 4, at(10)))!);
    const mixed = applyDelta(applyDelta(other, later), failed);
    expect(mixed.stats.xp).toBe(19);
    expect(mixed.stats.dayXP[iso(10)]).toBe(9);
    // Either side of midnight, the total and both days add up too.
    const late = diffLibrary(stored, finishPractice(stored, summary, 5, 2, new Date(2026, 9, 9, 23, 59)))!;
    const early = diffLibrary(stored, finishPractice(stored, summary, 5, 3, new Date(2026, 9, 10, 0, 1)))!;
    const out = [early, late].reduce(applyDelta, stored);
    expect(out.stats.xp).toBe(15);
    expect(out.stats.dayXP).toEqual({ [iso(9)]: 12, [iso(10)]: 3 });
  });

  it("a backup merged in one tab while another finishes a drill gives the two one after the other, in the order written", () => {
    const stored = finishPractice(emptyLibrary(), summary, 5, 10, at(9));
    const withDrill = finishPractice(stored, summary, 5, 3, at(10));
    const drill = diffLibrary(stored, withDrill)!;
    // A 20 XP backup from before the drill, restored in a tab that has not heard of the drill yet.
    const older = normalizeLibrary(JSON.parse(JSON.stringify(exportLibrary(finishPractice(emptyLibrary(), summary, 5, 20, at(8))))));
    const restore = diffLibrary(stored, mergeLibrary(stored, older))!;
    // Restore written first, then the drill: 20 + 3.
    expect([restore, drill].reduce(applyDelta, stored).stats.xp).toBe(23);
    // Drill written first, then the restore: what merging that backup after the drill in one tab gives
    // (the larger total, as merging a backup always has).
    const afterDrill = applyDelta(stored, drill);
    expect(applyDelta(afterDrill, restore).stats.xp).toBe(mergeLibrary(afterDrill, older).stats.xp);
    // A backup exported after the drill, restored in a tab that has not heard of it, counts the drill once.
    const newer = normalizeLibrary(JSON.parse(JSON.stringify(exportLibrary(withDrill))));
    const late = applyDelta(afterDrill, diffLibrary(stored, mergeLibrary(stored, newer))!);
    expect(late.stats.xp).toBe(13);
    expect(late.stats.dayXP[iso(10)]).toBe(3);
  });

  it("two tabs' days either side of midnight keep the longer streak they make together", () => {
    // The 2nd is repaired; one tab finishes on the 6th just before midnight, the other on the 7th just after.
    const stored = studied(1, 3, 4, 5);
    const late = diffLibrary(stored, finishPractice(stored, summary, 5, 0, new Date(2026, 9, 6, 23, 59)))!;
    const early = diffLibrary(stored, finishPractice(stored, summary, 5, 0, new Date(2026, 9, 7, 0, 1)))!;
    for (const order of [[late, early], [early, late]]) {
      const out = order.reduce(applyDelta, stored);
      expect(out.stats.longestStreak).toBe(7);
      // Seen from the 6th (a time zone where the 7th has not come yet), the longest stays 7.
      expect(streakOf(out, at(6)).longest).toBe(7);
    }
  });

  it("across midnight, each tab's day is kept, so a backup keeps the streak", () => {
    const stored = studied(7, 8);
    const late = diffLibrary(stored, finishPractice(stored, summary, 5, 0, new Date(2026, 9, 9, 23, 59)))!;
    const early = diffLibrary(stored, finishPractice(stored, summary, 5, 0, new Date(2026, 9, 10, 0, 1)))!;
    const out = [early, late].reduce(applyDelta, stored);
    expect(Object.keys(out.stats.dayXP).sort()).toEqual([iso(7), iso(8), iso(9), iso(10)]);
    const backup = { ...out, webStudy: undefined };
    expect(streakOf(backup, at(10))).toMatchObject({ current: 4, longest: 4 });
  });
});

describe("XP from memory: quotes (spec 27)", () => {
  it("a quote whose opening words are the whole quote earns nothing", () => {
    const whole: Exercise = { id: "q", cardIds: ["c3"], projectId: "p", type: "q-recall", target: "Know thyself.", starts: "Know thyself." };
    expect(memoryPoint({ ex: whole, verdict: "correct", first: true }, new Set())).toBe(0);
  });
});
