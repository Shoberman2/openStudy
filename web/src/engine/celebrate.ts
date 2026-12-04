// Celebrations (spec 28): one calm moment at the end of a drill, only for something real. Pure.
import { attemptsByCard, cardStatus } from "./mastery";
import type { Streak } from "./streak";
import type { Card, Library } from "./types";

/** Streak lengths worth a moment. */
export const STREAK_MILESTONES = [7, 30, 100, 365] as const;

export type Celebration =
  /** Ideas that reached Remembered in this drill (spec 26): the learning itself. */
  | { kind: "remembered"; cards: Card[] }
  /** The streak reached a milestone with this drill. */
  | { kind: "streak"; days: number }
  /** A topic moved up a level (every finished lesson): the path's step. */
  | { kind: "topic"; level: number };

/** The drill's cards that are Remembered (or further) now. */
export function rememberedCards(lib: Library, cardIds: Iterable<string>, now: Date = new Date()): Set<string> {
  const ids = new Set(cardIds);
  const grouped = attemptsByCard(lib, now);
  const out = new Set<string>();
  for (const c of lib.cards) if (ids.has(c.id) && cardStatus(lib, c, now, grouped).stage) out.add(c.id);
  return out;
}

/** The milestone this drill reached, if any: the streak crossed it with today's first drill. */
export function streakMilestone(before: Streak, after: Streak): number | undefined {
  if (before.studiedToday) return undefined;
  return [...STREAK_MILESTONES].reverse().find((m) => before.current < m && after.current >= m);
}

/**
 * The one moment to show (spec 28): ideas newly remembered first (rarest, and the point of studying),
 * then a streak milestone, then the topic's new level after a lesson. Nothing for a drill that only
 * kept the streak going.
 */
export function celebrationFor(o: {
  after: Library;
  rememberedBefore: ReadonlySet<string>;
  cardIds: Iterable<string>;
  streakBefore: Streak;
  streakAfter: Streak;
  level?: number;
  now?: Date;
}): Celebration | null {
  const now = o.now ?? new Date();
  const fresh = [...rememberedCards(o.after, o.cardIds, now)].filter((id) => !o.rememberedBefore.has(id));
  if (fresh.length) {
    const byId = new Map(o.after.cards.map((c) => [c.id, c]));
    return { kind: "remembered", cards: fresh.map((id) => byId.get(id)!).filter(Boolean) };
  }
  const days = streakMilestone(o.streakBefore, o.streakAfter);
  if (days) return { kind: "streak", days };
  return o.level !== undefined ? { kind: "topic", level: o.level } : null;
}
