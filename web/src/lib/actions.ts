import sampleJson from "@/data/sample-library.json";
import { orderByPageNumber } from "@/engine/grouping";
import { addSample, logEvent } from "@/engine/library";
import { LOOKED_UP_LESSON_ID } from "@/engine/lookup";
import { review } from "@/engine/srs";
import type { ClassPage } from "@/engine/classbuilder";
import type { Card, Grade, LibEvent, Library, Page } from "@/engine/types";
import { recordStreakDay } from "@/engine/streak";
import { drillCelebration, type Celebration } from "@/engine/celebrate";
import { appendPilotEvent } from "@/engine/pilot";
import { addXP } from "@/engine/xp";
import type { SessionSummary } from "@/components/exercise/SessionPlayer";

export const sample = sampleJson as unknown as Parameters<typeof addSample>[1];

export function withSample(lib: Library): Library {
  return addSample(lib, sample);
}

/**
 * What an assistant's quiz can also ask (spec 54.4) keeps when it was last answered, so an older answer given
 * in a chat and read later never counts on top of this one.
 */
const answeredInChatsToo = (c: Card) => !!c.by || c.lessonId === LOOKED_UP_LESSON_ID;

export function applyGrades(lib: Library, grades: Record<string, Grade>, now = new Date()): Library {
  const at = now.toISOString();
  return { ...lib, cards: lib.cards.map((c) => (grades[c.id] ? { ...c, srs: review(c.srs, grades[c.id], now), ...(answeredInChatsToo(c) ? { answered: at } : {}) } : c)) };
}

const memoryOf = (s: SessionSummary): Record<string, number> => (s.asked ? { fromMemory: s.fromMemory ?? 0, asked: s.asked } : {});

/**
 * A finished lesson: its level goes up, its XP from memory is added, and today is a streak day (spec 27).
 * A drill with questions asked alone also says how many, and how many came from memory (spec 54.11).
 */
export function finishLesson(lib: Library, lessonId: string, s: SessionSummary, xp: number, now = new Date()): Library {
  let next: Library = {
    ...lib,
    lessons: lib.lessons.map((l) => (l.id === lessonId ? { ...l, sessions: l.sessions + 1, level: Math.min(5, l.level + 1) } : l)),
    stats: addXP(lib.stats, xp, now),
  };
  next = recordStreakDay(next, now);
  return logEvent(next, "session_done", { accuracy: Math.round(s.accuracy * 100) / 100, seconds: s.seconds, xp, lessonId, ...memoryOf(s) }, now);
}

/** A finished review: its XP from memory is added, and today is a streak day (spec 27). */
export function finishPractice(lib: Library, s: SessionSummary, count: number, xp: number, now = new Date()): Library {
  const next = recordStreakDay({ ...lib, stats: addXP(lib.stats, xp, now) }, now);
  return logEvent(next, "review_done", { count, accuracy: Math.round(s.accuracy * 100) / 100, seconds: s.seconds, xp, ...memoryOf(s) }, now);
}

/**
 * A finished Practice Test: its grades, its XP from memory and today as a streak day, all read from
 * one moment, so a test finished at midnight makes one streak day, not two (spec 27).
 */
export function finishTest(lib: Library, grades: Record<string, Grade>, xp: number, props: LibEvent["props"], now = new Date()): Library {
  const graded = applyGrades(lib, grades, now);
  const next = recordStreakDay({ ...graded, stats: addXP(graded.stats, xp, now) }, now);
  return logEvent(next, "test_done", props, now);
}

/**
 * A finished drill's moment (spec 28), logged as `celebration_shown` to the pilot run the drill began
 * in (`run`, "" for none), never to one joined later.
 */
export function withCelebration(
  before: Library,
  after: Library,
  o: { rememberedBefore: ReadonlySet<string>; cardIds: Iterable<string>; lessonId?: string; now?: Date; session: string; run: string },
): { lib: Library; celebration: Celebration | null } {
  const celebration = drillCelebration(before, after, o);
  if (!celebration) return { lib: after, celebration };
  const detail = celebration.kind === "streak" ? { streak: celebration.days } : celebration.kind === "remembered" ? { count: celebration.cards.length } : {};
  return { lib: appendPilotEvent(after, "celebration_shown", { celebration: celebration.kind, ...detail }, o.now, undefined, o.run), celebration };
}

/** Builder input, in page order when the screenshots carry page numbers (spec 10.5). */
export function toBuildPages(pages: Page[]): ClassPage[] {
  return orderByPageNumber(pages).map((p) => ({
    id: p.id,
    text: p.text,
    header: p.header,
    heading: p.heading,
    kind: p.kind,
    sourceName: p.sourceName,
    sourceIndex: p.sourceIndex,
    sourceTitle: p.sourceTitle,
    createdAt: p.createdAt,
    words: p.words,
    image: p.image,
    verbatim: p.verbatim ?? (p.kind === "note" && !!p.suggestedAuthor),
  }));
}
