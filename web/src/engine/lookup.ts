// Remember a Fact (spec 19): a fact you looked up becomes a card in one "Looked Up" set,
// quizzed from tomorrow on the usual spaced schedule. Plain Library v1 records, so iOS can read them.
import { genFlash, type Exercise } from "./exercises";
import { logEvent, nextColor } from "./library";
import { quantity } from "./check";
import { wordCount } from "./text";
import type { Card, Lesson, Library, Project } from "./types";
import { addDays, newId, startOfLocalDay } from "./util";

export const LOOKED_UP_ID = "lookedup";
/**
 * Free to study when OpenStudy Plus is for sale (spec 11.5, 49): the sample sets, and Looked Up, where the
 * facts you look up and the facts your AI assistants save go.
 */
export const freeToStudy = (p: { id: string; sample?: boolean }): boolean => !!p.sample || p.id === LOOKED_UP_ID;

/**
 * Practice without Plus (spec 49): the cards of the free sets only. "Practice both" (`pair`, two lesson
 * ids) gets none unless both lessons' sets are free.
 */
export function freeCards(lib: Pick<Library, "projects" | "lessons" | "cards">, pair?: [string, string]): Card[] {
  const free = new Set(lib.projects.filter(freeToStudy).map((p) => p.id));
  if (pair && !pair.every((id) => free.has(lib.lessons.find((l) => l.id === id)?.projectId ?? ""))) return [];
  return lib.cards.filter((c) => free.has(c.projectId));
}
export const LOOKED_UP_LESSON_ID = "lookedup-facts";
export const LOOKED_UP_TITLE = "Looked Up";
/** The id prefix of a fact an assistant saved (spec 43): `rmb-` and its inbox row id. */
export const ASSISTANT_FACT_PREFIX = "rmb-";

/** A fact saved with Remember a Fact: a card in Looked Up's own lesson. Anything else in the Looked Up set (pages
 *  filed there before it stopped taking pages, or brought back by an old backup) studies as an ordinary card. */
export const isLookup = (c: { lessonId: string }) => c.lessonId === LOOKED_UP_LESSON_ID;

/** The sets imported pages can be filed or moved into: every set but Looked Up, which holds saved facts only.
 *  It plays its cards as looked-up facts, the plan never schedules it, and Home opens it as Remember a Fact,
 *  so pages put there could not be studied or found. */
export const pageSets = <P extends { id: string }>(projects: P[]): P[] => projects.filter((p) => p.id !== LOOKED_UP_ID);

/** `from: "assistant"` when an AI assistant saved it (spec 43). */
export type Fact = { question: string; answer: string; source?: string; from?: "assistant" };

/** Save one fact. Saving counts as the first look: the first quiz is tomorrow. */
export function rememberFact(lib: Library, fact: Fact, now: Date = new Date(), id: string = newId()): Library {
  const question = fact.question.trim().replace(/\s+/g, " ");
  const answer = fact.answer.trim().replace(/\s+/g, " ");
  if (!question || !answer) return lib;
  let next = lib;
  if (!next.projects.some((p) => p.id === LOOKED_UP_ID)) {
    const project: Project = {
      id: LOOKED_UP_ID,
      title: LOOKED_UP_TITLE,
      color: nextColor(next),
      createdAt: now.toISOString(),
      focus: "ideas",
      quotesAsked: true,
      type: "other",
      category: LOOKED_UP_TITLE,
    };
    next = { ...next, projects: [...next.projects, project] };
  }
  if (!next.lessons.some((l) => l.id === LOOKED_UP_LESSON_ID)) {
    const lesson: Lesson = { id: LOOKED_UP_LESSON_ID, projectId: LOOKED_UP_ID, title: LOOKED_UP_TITLE, summary: "Facts you looked up", kind: "theme", order: 0, level: 0, sessions: 0 };
    next = { ...next, lessons: [...next.lessons, lesson] };
  }
  const card: Card = {
    id,
    lessonId: LOOKED_UP_LESSON_ID,
    projectId: LOOKED_UP_ID,
    kind: "fact",
    statement: `${question.replace(/\?*$/, "?")} ${answer}`,
    question,
    answer,
    attribution: fact.source?.trim() || undefined,
    srs: { state: "review", ease: 2.5, interval: 1, due: addDays(startOfLocalDay(now), 1).toISOString(), reps: 1, lapses: 0 },
  };
  next = { ...next, cards: [...next.cards, card] };
  return logEvent(next, "fact_remembered", { source: !!card.attribution, quantity: !!quantity(answer), ...(fact.from ? { from: fact.from } : {}) }, now);
}

/**
 * Delete one fact from Looked Up (spec 43). The set stays, even when empty. `from: "assistant"` is
 * counted when an assistant saved it (see ASSISTANT_FACT_PREFIX), the signal that an
 * assistant saved something not worth keeping.
 */
export function forgetFact(lib: Library, cardId: string, now: Date = new Date()): Library {
  const card = lib.cards.find((c) => c.id === cardId && isLookup(c));
  if (!card) return lib;
  const next = { ...lib, cards: lib.cards.filter((c) => c.id !== cardId) };
  return logEvent(next, "fact_deleted", { reps: card.srs.reps, ...(card.id.startsWith(ASSISTANT_FACT_PREFIX) ? { from: "assistant" } : {}) }, now);
}

/** Every fact you looked up, newest first. The card id order is creation order within the set. */
export function lookedUpFacts(lib: Library): Card[] {
  const idx = new Map(lib.cards.map((c, i) => [c.id, i]));
  return lib.cards.filter(isLookup).sort((a, b) => idx.get(b.id)! - idx.get(a.id)!);
}

/** A short answer or a quantity is typed from memory; a longer one is recalled, revealed and self-graded. */
export function lookupExercise(card: Card): Exercise {
  const answer = card.answer ?? "";
  if (quantity(answer) || wordCount(answer) <= 4) {
    return { id: newId(), cardIds: [card.id], projectId: card.projectId, type: "type", prompt: card.question ?? card.statement, accepted: [answer], answer };
  }
  return genFlash(card);
}
