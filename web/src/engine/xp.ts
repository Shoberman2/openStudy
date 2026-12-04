// XP bookkeeping and daily goal (spec 5.5). What earns XP, and the streak shown, are in spec 27
// (`memoryPoint` in lib/drill-log.ts, engine/streak.ts).
import type { Stats, XPGain } from "./types";
import { dayDiff, localDay } from "./util";

/** Apply streak rules for activity on `today` (call on XP gain). */
export function touchStreak(stats: Stats, today: string): Stats {
  const s = { ...stats, dayXP: { ...stats.dayXP } };
  const last = s.lastActiveDay;
  if (last === today) return s;
  let streak: number;
  let freezes = s.freezes;
  if (!last) streak = 1;
  else {
    const gap = dayDiff(last, today);
    if (gap === 1) streak = s.streak + 1;
    else if (gap === 2 && freezes > 0) {
      freezes -= 1;
      streak = s.streak + 1;
    } else if (gap <= 0) streak = Math.max(1, s.streak);
    else streak = 1;
  }
  if (streak > 0 && streak % 7 === 0 && streak !== s.streak) freezes = Math.min(2, freezes + 1);
  return {
    ...s,
    streak,
    freezes,
    longestStreak: Math.max(s.longestStreak, streak),
    lastActiveDay: today,
  };
}

/** How many XP gains `stats.recentXP` keeps. */
export const RECENT_XP = 32;

/**
 * Adds XP earned on `now`'s day, as a gain with its own id (spec 27). The legacy streak counters still
 * move for backups and the iPhone app, but the longest streak is the kind one (`recordStreakDay`).
 */
export function addXP(stats: Stats, amount: number, now: Date = new Date(), id: string = gainId(now)): Stats {
  if (amount <= 0) return stats;
  const today = localDay(now);
  const s = { ...touchStreak(stats, today), longestStreak: stats.longestStreak };
  const gain: XPGain = { id, day: today, xp: amount };
  return { ...s, xp: s.xp + amount, dayXP: { ...s.dayXP, [today]: (s.dayXP[today] ?? 0) + amount }, recentXP: [...(s.recentXP ?? []), gain].slice(-RECENT_XP) };
}

function gainId(now: Date): string {
  return `${now.getTime().toString(36)}.${Math.random().toString(36).slice(2, 10)}`;
}

export function goalProgress(stats: Stats, dailyGoalXP: number, now: Date = new Date()): number {
  return Math.min(1, (stats.dayXP[localDay(now)] ?? 0) / dailyGoalXP);
}
