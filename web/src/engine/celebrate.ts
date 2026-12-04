// Celebrations (spec 28): one calm moment at the end of a drill, only for something real. Pure.
import { attemptsByCard, cardStatus } from "./mastery";
import { streakOf, type Streak } from "./streak";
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

const MILESTONE_LINES: Record<number, string> = {
  7: "A week of study in a row.",
  30: "A month of study in a row.",
  100: "100 days of study in a row.",
  365: "A year of study in a row.",
};

/**
 * What the end screen says for a moment (spec 28): a headline for the rarer moments (the topic keeps
 * the drill's own title), one short line, and how far the ring fills, from and to.
 */
export function celebrationWords(c: Celebration): { title?: string; line: string; from: number; to: number } {
  if (c.kind === "remembered") {
    const n = c.cards.length;
    return {
      title: `${n} Idea${n === 1 ? "" : "s"} Remembered`,
      line: `Typed from memory on two days, a week or more after you first saw ${n === 1 ? "it" : "them"}.`,
      from: 0,
      to: 1,
    };
  }
  if (c.kind === "streak") return { title: `${c.days}-Day Streak`, line: MILESTONE_LINES[c.days] ?? `${c.days} days of study in a row.`, from: 0, to: 1 };
  return {
    line: c.level >= 5 ? "Level 5 of 5, the highest." : `Level ${c.level} of 5. Finish it again to reach level ${c.level + 1}.`,
    from: Math.max(0, c.level - 1) / 5,
    to: Math.min(5, c.level) / 5,
  };
}

/** The drill's cards that are Remembered (or further) now. */
export function rememberedCards(lib: Library, cardIds: Iterable<string>, now: Date = new Date()): Set<string> {
  const ids = new Set(cardIds);
  const grouped = attemptsByCard(lib, now);
  const out = new Set<string>();
  for (const c of lib.cards) if (ids.has(c.id) && cardStatus(lib, c, now, grouped).stage) out.add(c.id);
  return out;
}

/**
 * The drill's cards that its own answers made Remembered (spec 26): Remembered with this session's
 * attempts and the other attempts made before them, and not without this session's. Another tab's
 * answer made earlier takes the moment; one made later neither earns nor takes it away.
 */
function earnedBy(lib: Library, session: string, cardIds: Iterable<string>, now: Date): Set<string> {
  const proofs = lib.webStudy?.proofs ?? {};
  // Each card's first answer in this session.
  const own = new Map<string, number>();
  for (const a of Object.values(proofs)) {
    if (a.session !== session) continue;
    const t = Date.parse(a.at);
    if (!own.has(a.card) || t < own.get(a.card)!) own.set(a.card, t);
  }
  const ids = [...cardIds].filter((id) => own.has(id));
  if (!ids.length) return new Set();
  const upTo = (withOwn: boolean): Library => ({
    ...lib,
    webStudy: {
      ...lib.webStudy!,
      proofs: Object.fromEntries(
        Object.entries(proofs).filter(([, a]) => {
          const cut = own.get(a.card);
          if (cut === undefined) return true;
          return a.session === session ? withOwn : Date.parse(a.at) < cut;
        }),
      ),
    },
  });
  const withIt = rememberedCards(upTo(true), ids, now);
  const without = rememberedCards(upTo(false), ids, now);
  return new Set(ids.filter((id) => withIt.has(id) && !without.has(id)));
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
  /**
   * The drill's proof session (spec 26): an idea counts only when this session's answers made it
   * Remembered, before any other drill's did. "" for a drill that records no proof.
   */
  session?: string;
}): Celebration | null {
  const now = o.now ?? new Date();
  const earned = o.session === undefined ? rememberedCards(o.after, o.cardIds, now) : earnedBy(o.after, o.session, o.cardIds, now);
  const fresh = [...earned].filter((id) => !o.rememberedBefore.has(id));
  if (fresh.length) {
    const byId = new Map(o.after.cards.map((c) => [c.id, c]));
    return { kind: "remembered", cards: fresh.map((id) => byId.get(id)!).filter(Boolean) };
  }
  const days = streakMilestone(o.streakBefore, o.streakAfter);
  if (days) return { kind: "streak", days };
  return o.level !== undefined ? { kind: "topic", level: o.level } : null;
}

/**
 * The moment for a finished drill (spec 28), from the library just before its finish and just after:
 * the streak both ways, and the lesson's level only when it went up.
 */
export function drillCelebration(
  before: Library,
  after: Library,
  o: { rememberedBefore: ReadonlySet<string>; cardIds: Iterable<string>; lessonId?: string; now?: Date; session: string },
): Celebration | null {
  const now = o.now ?? new Date();
  const was = o.lessonId ? before.lessons.find((l) => l.id === o.lessonId)?.level : undefined;
  const is = o.lessonId ? after.lessons.find((l) => l.id === o.lessonId)?.level : undefined;
  return celebrationFor({
    after,
    rememberedBefore: o.rememberedBefore,
    cardIds: o.cardIds,
    streakBefore: streakOf(before, now),
    streakAfter: streakOf(after, now),
    level: was !== undefined && is !== undefined && is > was ? is : undefined,
    now,
    session: o.session,
  });
}
