// Model-written concept questions (spec 13.6): which lessons need them, what the writer gets, and
// how its answer is applied. The writer itself lives in lib/ai.ts (server) and on iOS (on device).
import { isConcept } from "./exercises";
import { continueTarget, logEvent } from "./library";
import { buildPlan } from "./plan";
import { normalizeAnswer } from "./text";
import type { Library } from "./types";

export const WRITER_MAX_CARDS = 14;
/** At most this many lessons are written ahead at a time (spec 13.6). */
export const WRITE_AHEAD = 4;
export const WRITER_PAGE_CHARS = 1200;

export type WrittenConcept = { id: string; concept: string; question: string; answer: string; distractors: string[]; falseStatement: string };

/** A lesson's facts for the question writer. A question an assistant or the device wrote (spec 54) is never rewritten. */
const factCards = (lib: Library, lessonId: string) => lib.cards.filter((c) => c.lessonId === lessonId && c.kind === "fact" && !c.term && !c.by);

/** A theme lesson that a writer has not tried yet and that is mostly not concept cards. */
export function needsWrittenConcepts(lib: Library, lessonId: string): boolean {
  const lesson = lib.lessons.find((l) => l.id === lessonId);
  if (!lesson || lesson.kind !== "theme" || lesson.conceptsWritten) return false;
  const facts = factCards(lib, lessonId);
  return facts.length > 0 && facts.filter(isConcept).length * 2 < facts.length;
}

export function writerInput(lib: Library, lessonId: string): { id: string; text: string; pageId?: string }[] {
  return factCards(lib, lessonId)
    .slice(0, WRITER_MAX_CARDS)
    .map((c) => ({ id: c.id, text: c.statement, ...(c.pageId ? { pageId: c.pageId } : {}) }));
}

/** The pages the writer's cards come from, so it can ask about each page as a whole (spec 13.7). */
export function writerPages(lib: Library, lessonId: string): { id: string; text: string }[] {
  const ids = new Set(writerInput(lib, lessonId).flatMap((c) => (c.pageId ? [c.pageId] : [])));
  return lib.pages.filter((p) => ids.has(p.id) && p.text.trim()).map((p) => ({ id: p.id, text: p.text.slice(0, WRITER_PAGE_CHARS) }));
}

/**
 * Lessons to write ahead, so none waits for a writer when it opens (spec 13.6): the Continue lesson,
 * then the plan's lessons not done yet, today first, that still need writing; `skip` (lessons tried
 * ahead without an answer) is left out before the cap, so it never holds the next ones back.
 */
export function aheadLessons(lib: Library, now: Date = new Date(), skip: ReadonlySet<string> = new Set()): string[] {
  const ids: string[] = [];
  const next = continueTarget(lib);
  if (next) ids.push(next.lesson.id);
  for (const d of buildPlan(lib, now).days) for (const it of d.items) if (it.kind === "lesson" && !it.done) ids.push(it.lessonId);
  return [...new Set(ids)].filter((id) => !skip.has(id) && needsWrittenConcepts(lib, id)).slice(0, WRITE_AHEAD);
}

/**
 * What the writer returned for cards that still say what it was sent: a writer works in the
 * background, so the library can change before its answer comes back (spec 13.6).
 */
export function stillCurrent(lib: Library, lessonId: string, sent: { id: string; text: string }[], written: WrittenConcept[]): WrittenConcept[] {
  const now = new Map(writerInput(lib, lessonId).map((c) => [c.id, c.text]));
  const same = new Set(sent.filter((c) => now.get(c.id) === c.text).map((c) => c.id));
  return written.filter((w) => same.has(w.id));
}

/** Applies what the writer returned; always marks the lesson so it is never written twice. */
export function applyWrittenConcepts(lib: Library, lessonId: string, written: WrittenConcept[], source: "device" | "server" | "none", now: Date = new Date()): Library {
  const allowed = new Set(writerInput(lib, lessonId).map((c) => c.id));
  const byId = new Map<string, WrittenConcept>();
  for (const w of written) {
    if (!allowed.has(w.id) || byId.has(w.id) || !w.question?.trim() || !w.answer?.trim()) continue;
    const own = normalizeAnswer(w.answer);
    const wrong = [...new Map((w.distractors ?? []).filter((d) => d?.trim() && normalizeAnswer(d) !== own).map((d) => [normalizeAnswer(d), d.trim()])).values()];
    if (wrong.length < 3) continue;
    byId.set(w.id, { ...w, distractors: wrong.slice(0, 3) });
  }
  const next: Library = {
    ...lib,
    lessons: lib.lessons.map((l) => (l.id === lessonId ? { ...l, conceptsWritten: true } : l)),
    cards: lib.cards.map((c) => {
      const w = byId.get(c.id);
      if (!w) return c;
      return { ...c, concept: w.concept.trim() || c.concept, question: w.question.trim(), answer: w.answer.trim(), distractors: w.distractors, falseStatement: w.falseStatement?.trim() || c.falseStatement };
    }),
  };
  return logEvent(next, "questions_written", { source, count: byId.size, lessonId }, now);
}
