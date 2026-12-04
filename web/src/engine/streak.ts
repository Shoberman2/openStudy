// The kind streak (spec 27). A streak day is a local date on which you finished a drill: a lesson, a
// review or a Practice Test. Days in a row make the streak. One missed day between two streak days is
// repaired for free when you study the day after it, at most once in 7 days; a repaired day counts.
// Worked out from the days each time, so every tab and device agrees; only the longest is also kept,
// so it never goes down.
import type { Library } from "./types";
import { dayDiff, localDay } from "./util";

/** Days that must pass between two free repairs. */
export const REPAIR_EVERY_DAYS = 7;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A local date moved by `n` days ("2026-03-01", -1 is "2026-02-28"). */
export function shiftDay(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * Every streak day up to today, in order: the days recorded since the kind streak began
 * (`webStudy.streakDays`), and before that, every day the library has XP for (`stats.dayXP`, which
 * also comes from a backup or the iPhone app).
 */
export function streakDays(lib: Library, now: Date = new Date()): string[] {
  const today = localDay(now);
  return recordedDays(lib).filter((d) => d <= today);
}

/**
 * Every recorded streak day, in order, including a day still ahead of the local date (recorded in a
 * time zone further east, before a trip or a clock change). The longest streak counts them all, so it
 * does not depend on the time zone it is read in.
 */
function recordedDays(lib: Library): string[] {
  const days = new Set<string>();
  for (const d of Object.keys(lib.webStudy?.streakDays ?? {})) if (DAY.test(d)) days.add(d);
  for (const d of Object.keys(lib.stats.dayXP ?? {})) if (DAY.test(d)) days.add(d);
  return [...days].sort();
}

export type Streak = {
  /** Days in a row, repaired days included, while the streak is alive (ending today or yesterday, or the day before with a free repair ready). 0 otherwise. */
  current: number;
  /**
   * The longest streak there has been, over every recorded day (one still ahead of the local date
   * included): never less than `stats.longestStreak`, where it is kept.
   */
  longest: number;
  studiedToday: boolean;
  /** Yesterday was missed and a free repair is ready: studying today repairs it. */
  repairReady: boolean;
  /** Studying today repaired yesterday. */
  repairedYesterday: boolean;
  /** The next date a free repair can be used, when the last one was less than 7 days ago. */
  nextRepair?: string;
};

/** The streak as of `now`. */
export function streakOf(lib: Library, now: Date = new Date()): Streak {
  const today = localDay(now);
  const yesterday = shiftDay(today, -1);
  let run = 0;
  let longest = 0;
  let prev: string | undefined;
  let lastRepair: string | undefined;
  // The run, last day and last repair as of today; days after today only count toward the longest.
  let todayRun = 0;
  let last: string | undefined;
  let repairedOn: string | undefined;
  const canRepairAfter = (repair: string | undefined, missed: string) => !repair || dayDiff(repair, missed) >= REPAIR_EVERY_DAYS;
  for (const d of recordedDays(lib)) {
    const gap = prev ? dayDiff(prev, d) : Infinity;
    if (gap === 1) run++;
    else if (gap === 2 && canRepairAfter(lastRepair, shiftDay(d, -1))) {
      lastRepair = shiftDay(d, -1);
      run += 2;
    } else run = 1;
    longest = Math.max(longest, run);
    prev = d;
    if (d <= today) {
      todayRun = run;
      last = d;
      repairedOn = lastRepair;
    }
  }
  const canRepair = (missed: string) => canRepairAfter(repairedOn, missed);
  const out: Streak = { current: 0, longest: Math.max(longest, lib.stats.longestStreak ?? 0), studiedToday: last === today, repairReady: false, repairedYesterday: false };
  if (!last) return out;
  const since = dayDiff(last, today);
  if (since <= 1) out.current = todayRun;
  else if (since === 2 && canRepair(yesterday)) {
    out.current = todayRun;
    out.repairReady = true;
  }
  out.repairedYesterday = out.studiedToday && repairedOn === yesterday;
  if (repairedOn && dayDiff(repairedOn, today) < REPAIR_EVERY_DAYS) out.nextRepair = shiftDay(repairedOn, REPAIR_EVERY_DAYS);
  return out;
}

/**
 * Records today as a streak day (a drill was finished). Kept in two places: see `streakDays`. The
 * longest streak is kept in `stats.longestStreak`, so a day added later (from a backup) that moves a
 * free repair never lowers it.
 */
export function recordStreakDay(lib: Library, now: Date = new Date()): Library {
  const today = localDay(now);
  const web = lib.webStudy ?? { schema: 1 as const };
  const has = Object.prototype.hasOwnProperty.call(web.streakDays ?? {}, today);
  const hasXP = Object.prototype.hasOwnProperty.call(lib.stats.dayXP ?? {}, today);
  const next: Library =
    has && hasXP
      ? lib
      : {
          ...lib,
          webStudy: has ? web : { ...web, schema: 1, streakDays: { ...(web.streakDays ?? {}), [today]: 1 } },
          stats: hasXP ? lib.stats : { ...lib.stats, dayXP: { ...lib.stats.dayXP, [today]: 0 } },
        };
  return keepLongest(next, now);
}

/** The library with its longest streak kept in `stats.longestStreak` (unchanged when it already is). */
export function keepLongest(lib: Library, now: Date = new Date()): Library {
  const longest = streakOf(lib, now).longest;
  return longest > (lib.stats.longestStreak ?? 0) ? { ...lib, stats: { ...lib.stats, longestStreak: longest } } : lib;
}
