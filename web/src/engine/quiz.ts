// The questions an assistant asks in a chat (spec 54.4): written questions the learner has not turned
// down, and Looked Up facts. What is due comes first, then what is new, and sets take turns so one book
// does not fill the quiz. What is not due yet is never asked early: that would push it out too far.
//
// A schedule counts days from midnight, and the server's midnight is not the learner's. So nothing here
// names a time of day, and a question rests for some hours after an answer whatever its due day says.
import { isLookup } from "./lookup";
import { hasChoices, isWritten } from "./study";
import type { Card, Library, Srs } from "./types";

export type QuizQuestion = {
  cardId: string;
  set: string;
  theme: string;
  question: string;
  answer: string;
  /** What a full answer covers (open questions). */
  points?: string[];
  hint?: string;
  /** Why the answer is right, to tell the learner after they answered. */
  why?: string;
  /** The answer among the wrong ones, in a new order each time. */
  choices?: string[];
};
export type Quiz = {
  questions: QuizQuestion[];
  /** How many more are due or new now. */
  left: number;
  /** When the next one is due, when there is nothing to ask now: "in 3 days". */
  nextDue?: string;
};

export const QUIZ_DEFAULT = 5;
export const QUIZ_MAX = 20;
const DAY = 86_400_000;
/** How long a question rests after an answer that was not wrong. */
const REST = DAY / 2;

/** From when on a card may be asked again: its due day, and not before it has rested. */
const askable = (c: Card): number => Math.max(Date.parse(c.srs.due), c.answered && c.srs.state !== "learning" ? Date.parse(c.answered) + REST : 0);

/** When a card comes back after the answer it was just given, in days as its schedule counts them. */
export const comesBack = (srs: Srs): string => (srs.state === "learning" ? "in a few minutes" : srs.interval <= 1 ? "tomorrow" : `in ${srs.interval} days`);

/** How long it is until then, as nearly as the server can tell. */
const until = (ms: number): string => (ms <= DAY / 96 ? "in a few minutes" : ms <= DAY ? "within a day" : `in ${Math.ceil(ms / DAY)} days`);

/** One from each group in turn, in the groups' order. */
function takeTurns<T>(groups: T[][]): T[] {
  const out: T[] = [];
  for (let i = 0; groups.some((g) => i < g.length); i++) for (const g of groups) if (i < g.length) out.push(g[i]);
  return out;
}

function groupBy<T>(xs: T[], key: (x: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const x of xs) {
    const group = groups.get(key(x));
    if (group) group.push(x);
    else groups.set(key(x), [x]);
  }
  return [...groups.values()];
}

function shuffled<T>(xs: T[], random: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The next questions, `count` at most (1 to QUIZ_MAX), from one set or from all of them. */
export function pickQuiz(lib: Library, opts: { setId?: string; count?: number; now?: Date; random?: () => number } = {}): Quiz {
  const { setId, now = new Date(), random = Math.random } = opts;
  const count = Math.min(QUIZ_MAX, Math.max(1, Math.trunc(opts.count ?? QUIZ_DEFAULT) || QUIZ_DEFAULT));
  const sets = new Map(lib.projects.filter((p) => !p.sample).map((p) => [p.id, p]));
  const lessons = new Map(lib.lessons.map((l) => [l.id, l]));
  const cards = lib.cards.filter(
    (c) => (!setId || c.projectId === setId) && sets.has(c.projectId) && lessons.has(c.lessonId) && !c.bad && (isWritten(c) || (isLookup(c) && !!c.question && !!c.answer)),
  );
  const seen = cards.filter((c) => c.srs.state !== "new");
  const due = seen.filter((c) => askable(c) <= now.getTime()).sort((a, b) => (a.srs.due < b.srs.due ? -1 : a.srs.due > b.srs.due ? 1 : 0));
  // New ones in path order, and the themes of a set take turns too: one question on each idea first.
  const fresh = cards.filter((c) => c.srs.state === "new").sort((a, b) => lessons.get(a.lessonId)!.order - lessons.get(b.lessonId)!.order);
  const bySet = (xs: Card[]) => groupBy(xs, (c) => c.projectId);
  const ready = [...takeTurns(bySet(due)), ...takeTurns(bySet(fresh).map((xs) => takeTurns(groupBy(xs, (c) => c.lessonId))))];
  const soonest = seen.reduce((t, c) => Math.min(t, askable(c)), Infinity);
  return {
    questions: ready.slice(0, count).map((c) => ({
      cardId: c.id,
      set: sets.get(c.projectId)!.title,
      theme: lessons.get(c.lessonId)!.title,
      question: c.question!,
      answer: c.answer!,
      ...(c.points?.length ? { points: c.points } : {}),
      ...(c.hint ? { hint: c.hint } : {}),
      ...(c.why ? { why: c.why } : {}),
      ...(hasChoices(c) ? { choices: shuffled([c.answer!, ...c.distractors!], random) } : {}),
    })),
    left: Math.max(0, ready.length - count),
    ...(!ready.length && seen.length ? { nextDue: until(soonest - now.getTime()) } : {}),
  };
}
