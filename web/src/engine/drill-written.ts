// Written themes in a drill (spec 54.6). `writtenDrill` and `stepFor` (study.ts) say what is asked and in
// which order; this turns their steps into exercises, and holds the rules around them: which cards a
// practice test may ask, what a missed question comes back as, how an open answer is graded, and what
// "Not a good question" does. Nothing here is ever made up: a question is asked as it was written. Pure.
import { newId, shuffle } from "./util";
import type { Exercise } from "./exercises";
import { logEvent } from "./library";
import { hasChoices, isWritten, isWrittenLesson, recallGrade, recalledThemes, setThemes, stepFor, writtenDrill, type StudyStep } from "./study";
import type { Card, Grade, Lesson, Library } from "./types";

/** A card the app's own rules built. Only these feed the old generators: a written question is never cut
 *  into a fill-in, and never lends its words as another card's wrong answer. */
export const ruleBuilt = (c: Card): boolean => !c.by;

/** Cards a session may ask at all: everything but written questions the learner turned down. */
export const askable = (c: Card): boolean => ruleBuilt(c) || isWritten(c);

/** Cards a practice test can ask: it scores at the end, so a written question needs its choices. */
export const testable = (c: Card): boolean => c.kind !== "picture" && (ruleBuilt(c) || (isWritten(c) && hasChoices(c)));

/** A written question as an exercise: with its choices, or alone with help to ask for. */
export function writtenExercise(card: Card, how: "choice" | "recall", rand: () => number = Math.random): Exercise {
  const base = { id: newId(), cardIds: [card.id], projectId: card.projectId, prompt: card.question!, answer: card.answer!, ...(card.why ? { why: card.why } : {}) };
  const options = hasChoices(card) ? shuffle([card.answer!, ...card.distractors!.slice(0, 3)], rand) : undefined;
  if (how === "choice" && options) return { ...base, type: "mc", form: "written", options };
  return { ...base, type: "ask", points: card.points ?? [], ...(card.hint ? { hint: card.hint } : {}), ...(options ? { options } : {}) };
}

/** A theme's own first step: its idea, covered until the learner has tried to remember it. */
export function teachExercise(lesson: Lesson): Exercise {
  return {
    id: newId(),
    cardIds: [],
    projectId: lesson.projectId,
    type: "teach",
    lessonId: lesson.id,
    title: lesson.title,
    idea: lesson.idea ?? lesson.summary,
    teach: lesson.teach ?? "",
    ...(lesson.quote ? { quote: lesson.quote } : {}),
  };
}

/** The engine's steps as exercises, in the same order. A step whose card is gone is left out. */
export function stepExercises(steps: StudyStep[], lesson: Lesson, cards: Card[], rand: () => number = Math.random): Exercise[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  return steps.flatMap((s) => {
    if (s.kind === "teach") return [teachExercise(lesson)];
    const card = byId.get(s.cardId);
    return card ? [writtenExercise(card, s.kind, rand)] : [];
  });
}

/** The whole drill of a written theme. */
export const writtenSession = (lesson: Lesson, cards: Card[], now: Date = new Date(), rand: () => number = Math.random): Exercise[] =>
  stepExercises(writtenDrill(lesson, cards, now), lesson, cards, rand);

/** A written question outside its theme's drill: in Practice, among misses, or from a connection. */
export const reviewExercise = (card: Card, rand: () => number = Math.random): Exercise => writtenExercise(card, stepFor(card).kind === "choice" ? "choice" : "recall", rand);

/** Questions an assistant added to a topic the app's rules built (`add_more`): with choices the first time, alone after. */
export const ADDED_MAX = 3;
export const addedExercise = (card: Card, rand: () => number = Math.random): Exercise =>
  card.srs.state === "new" && hasChoices(card) ? writtenExercise(card, "choice", rand) : reviewExercise(card, rand);

/** A missed question as it comes back later in the same drill: one asked alone comes back with its choices, when it has them. */
export function askedAgain(ex: Exercise): Exercise {
  if (ex.type !== "ask" || !ex.options) return ex;
  const { id, cardIds, projectId, prompt, answer, options, why } = ex;
  return { id, cardIds, projectId, type: "mc", form: "written", prompt, answer, options, ...(why ? { why } : {}) };
}

export const isWrittenQuestion = (ex: Exercise): boolean => ex.type === "ask" || (ex.type === "mc" && ex.form === "written");

/** The questions of a drill: what counts toward accuracy. A theme's teaching step is not one. */
export const questionsIn = (exercises: Exercise[]): Exercise[] => exercises.filter((e) => e.type !== "teach");

/** What the learner says when a question has no points to tick. */
export type SelfMark = "forgot" | "almost" | "knew";

/** The grade of an open answer marked by the learner: by its points, else by their own word. Known with help is hard. */
export function openGrade(o: { ticked: boolean[]; mark: SelfMark | null; helped: boolean }): Grade {
  if (o.ticked.length) return recallGrade(o.ticked.filter(Boolean).length, o.ticked.length, o.helped);
  if (o.mark === "knew") return o.helped ? "hard" : "good";
  return o.mark === "almost" ? "hard" : "again";
}

/** "Not a good question": never asked again on any device, and counted so its writer can be judged. */
export function flagQuestion(lib: Library, cardId: string, now: Date = new Date()): Library {
  const card = lib.cards.find((c) => c.id === cardId);
  if (!card?.by || card.bad) return lib;
  return logEvent({ ...lib, cards: lib.cards.map((c) => (c.id === cardId ? { ...c, bad: true as const } : c)) }, "question_flagged", { by: card.by, form: card.form ?? "recall" }, now);
}

/** The question a connection asks, when it has one the learner did not turn down. */
export const linkCard = (cards: Card[], linkId: string): Card | undefined => cards.find((c) => c.linkId === linkId && isWritten(c));

/**
 * Blank page (spec 54.6): the themes to mark, in path order. The ones studied, and any other the answer
 * brings back all the same. A theme never studied that was not remembered is left for its own first drill.
 */
export function blankThemes(lib: Library, projectId: string, text: string): { lesson: Lesson; recalled: boolean }[] {
  const recalled = new Set(recalledThemes(lib, projectId, text));
  return setThemes(lib, projectId)
    .filter((l) => isWrittenLesson(l) && (l.sessions > 0 || recalled.has(l.id)))
    .map((lesson) => ({ lesson, recalled: recalled.has(lesson.id) }));
}

/** The drill that brings missed themes back: each one's open question, else its first question asked alone. */
export function bringBack(cards: Card[], lessonIds: string[], rand: () => number = Math.random): Exercise[] {
  return lessonIds.flatMap((id) => {
    const own = cards.filter((c) => c.lessonId === id && isWritten(c) && c.form !== "connect");
    const open = own.filter((c) => !hasChoices(c));
    return (open.length ? open : own.slice(0, 1)).map((c) => writtenExercise(c, "recall", rand));
  });
}
