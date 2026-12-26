// A study set as a book and as a slideshow (spec 45). Built from the set's own topics and cards, on the
// device, without AI: the same set always gives the same book. Nothing is stored; it is read each time.
import { isCode } from "./code";
import { factAnswer, factQuestion, isConcept } from "./exercises";
import { sentenceWeight } from "./importance";
import { projectLessons } from "./library";
import { hasChoices, isWritten, isWrittenLesson } from "./study";
import { normalizeForDedupe, truncate } from "./text";
import type { Card, Lesson, Library, ProjectType } from "./types";

export type BookQuestion = { id: string; prompt: string; choices: string[]; answer: string; chapter: number };
export type BookTerm = { term: string; definition: string; code: boolean };
export type BookFigure = { cardId: string; image: string; caption: string };
export type BookQuote = { text: string; by?: string };
export type BookChapter = {
  lessonId: string;
  n: number;
  title: string;
  summary: string;
  /** The chapter's most important ideas (spec 44's weights), first. */
  keyIdeas: string[];
  /** The rest of its ideas, a paragraph per source page, in reading order. */
  more: string[][];
  terms: BookTerm[];
  figures: BookFigure[];
  check: BookQuestion[];
  /** "Before you move on": what the reader should be able to do. */
  canYou: string[];
  /** A theme written from the pages (spec 54.6): its explanation, a line from a page, and each question's answer as a point. */
  written?: WrittenChapter;
};
export type WrittenPoint = { about: string; text: string };
export type WrittenChapter = { teach: string; quote?: { text: string; page?: number }; points: WrittenPoint[] };
export type StudyBook = {
  title: string;
  author?: string;
  type: ProjectType;
  pages: number;
  chapters: BookChapter[];
  quiz: BookQuestion[];
  glossary: (BookTerm & { chapter: number })[];
  quotes: BookQuote[];
};

export const KEY_IDEAS = 3;
export const CHECK_QUESTIONS = 3;
export const QUIZ_QUESTIONS = 10;
const CAN_YOU = 4;

const isTerm = (c: Card) => !!(c.term && c.definition);
// An idea to read: a fact's statement, concepts included (the reader meets the idea before it is asked). A
// written question has none: its statement is its question and answer run together (spec 54).
const isIdea = (c: Card) => c.kind === "fact" && !c.by && !isTerm(c) && !!c.statement.trim();

// A stable order for the choices of a question, from the card's id, so the answer is not always first.
function shuffled<T>(xs: T[], seed: string): T[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const out = xs.slice();
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A card as a question with its answer, or null when it would not read as one. */
export function bookQuestion(card: Card, chapter: number): BookQuestion | null {
  if (card.kind !== "fact") return null;
  // A written question is printed with its own choices. An open one is a whole explanation: the chapter
  // ends on it ("Before You Move On") instead of asking for a line.
  if (card.by) {
    if (!isWritten(card) || !hasChoices(card)) return null;
    return { id: card.id, prompt: card.question!, answer: card.answer!, choices: shuffled([card.answer!, ...card.distractors!.slice(0, 3)], card.id), chapter };
  }
  const prompt = factQuestion(card).trim();
  const answer = factAnswer(card).trim();
  // A card that is only its statement has no question to ask.
  if (!prompt || !answer || prompt === card.statement.trim() || answer === card.statement.trim()) return null;
  const others = [...new Set((card.distractors ?? []).map((d) => d.trim()).filter((d) => d && d.toLowerCase() !== answer.toLowerCase()))].slice(0, 3);
  return { id: card.id, prompt, answer, choices: others.length >= 2 ? shuffled([answer, ...others], card.id) : [], chapter };
}

// Questions worth asking first: ones about an idea (concept), then ones with choices.
const questionRank = (c: Card) => (isConcept(c) ? 0 : c.distractors?.length ? 1 : 2);

// The book's questions: each card's, unless another card asks the same with a different answer ("When
// water freezes, then what?" asked of three statements has no one answer). The same question with the
// same answer is asked once. Chapter numbers are set where a question is placed.
function questionsOf(cards: Card[]): Map<string, BookQuestion> {
  const all = cards.map((c) => bookQuestion(c, 0)).filter((q): q is BookQuestion => !!q);
  const answers = new Map<string, Set<string>>();
  for (const q of all) {
    const k = normalizeForDedupe(q.prompt);
    answers.set(k, (answers.get(k) ?? new Set()).add(normalizeForDedupe(q.answer)));
  }
  const out = new Map<string, BookQuestion>();
  const asked = new Set<string>();
  for (const q of all) {
    const k = normalizeForDedupe(q.prompt);
    if (answers.get(k)!.size > 1 || asked.has(k)) continue;
    asked.add(k);
    out.set(q.id, q);
  }
  return out;
}

/**
 * A chapter's written part. Each question's answer is a point under what it is about; without a concept of
 * its own the question itself leads. The open question's answer is the whole chapter again, so it is left out.
 */
function writtenPart(lesson: Lesson, cards: Card[], pageNumbers: Map<string, number>): WrittenChapter | undefined {
  const points = cards.filter((c) => isWritten(c) && hasChoices(c)).map((c) => ({ about: c.concept?.trim() || c.question!, text: c.answer! }));
  if (!isWrittenLesson(lesson)) return points.length ? { teach: "", points } : undefined;
  const quote = lesson.quote ? { text: lesson.quote.text, page: pageNumbers.get(lesson.quote.pageId ?? "") } : undefined;
  return { teach: lesson.teach ?? "", ...(quote ? { quote } : {}), points };
}

function chapterOf(lesson: Lesson, n: number, cards: Card[], images: Map<string, string>, questions: Map<string, BookQuestion>, pageNumbers: Map<string, number>): BookChapter {
  const seen = new Set<string>();
  const ideas = cards.filter(isIdea).filter((c) => {
    const k = normalizeForDedupe(c.statement);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // The summary leads the chapter. A summary made from one of its ideas (offline builds take the most
  // central sentence, cut short with "…" when long) stands for that idea: the idea is printed in full as
  // the first key idea, and the summary is not printed.
  const lead = normalizeForDedupe(lesson.summary.replace(/…\s*$/, ""));
  // The same words, or (for a summary of 20 characters or more, which may be cut short) their start.
  const isLead = (text: string) => {
    const k = normalizeForDedupe(text);
    return !!lead && (k === lead || (lead.length >= 20 && k.startsWith(lead)));
  };
  const central = ideas.find((c) => isLead(c.statement));
  // A summary that is one of the terms ("Mitosis is the process by which a cell divides", "Osmosis: water
  // moving ...") is printed under Terms to Know instead.
  const termLead =
    !central &&
    cards.filter(isTerm).some((c) => {
      const [t, d] = [c.term!.trim(), c.definition!.trim()];
      const nt = normalizeForDedupe(t);
      const nd = normalizeForDedupe(d);
      if (nt && nd && lead.startsWith(nt) && lead.endsWith(nd)) return true;
      return [c.statement, d, `${t} ${d}`, `${t} is ${d}`, `${t} are ${d}`, `${t} means ${d}`, `${t} refers to ${d}`].some(isLead);
    });
  const summary = central || termLead ? "" : lesson.summary.trim();
  // The most important ideas first; the rest keep the order of the pages. The central idea leads, so the
  // slides (which show the first two) keep it too.
  const key = ideas
    .map((c, i) => ({ c, i, w: c === central ? Infinity : sentenceWeight(c.statement) || 1 }))
    .sort((a, b) => b.w - a.w || a.i - b.i)
    .slice(0, ideas.length > KEY_IDEAS ? KEY_IDEAS : ideas.length)
    .sort((a, b) => (a.c === central ? -1 : b.c === central ? 1 : a.i - b.i))
    .map((x) => x.c);
  const keyIds = new Set(key.map((c) => c.id));
  const more: string[][] = [];
  let lastPage: string | undefined;
  for (const c of ideas) {
    if (keyIds.has(c.id)) continue;
    if (more.length && c.pageId === lastPage) more[more.length - 1].push(c.statement.trim());
    else more.push([c.statement.trim()]);
    lastPage = c.pageId;
  }
  const terms = cards.filter(isTerm).map((c) => ({ term: c.term!.trim(), definition: c.definition!.trim(), code: isCode(c.term!) }));
  // A picture's caption: the heading it was asked about, else what the card says it shows ("Mitochondria
  // diagram"), unless the chapter already prints those words as an idea.
  const printed = new Set(ideas.map((c) => normalizeForDedupe(c.statement)));
  const figures = cards
    .filter((c) => c.kind === "picture" && c.pageId && images.has(c.pageId))
    .map((c) => {
      const heading = c.question?.match(/^What's on this page about (.+)\?$/)?.[1];
      const shows = c.statement.trim() && !printed.has(normalizeForDedupe(c.statement)) ? truncate(c.statement.trim(), 140) : "";
      return { cardId: c.id, image: images.get(c.pageId!)!, caption: heading || shows };
    });
  const check = cards
    .map((c, i) => ({ c, i }))
    .sort((a, b) => questionRank(a.c) - questionRank(b.c) || a.i - b.i)
    .map(({ c }) => questions.get(c.id))
    .filter((q): q is BookQuestion => !!q)
    .slice(0, CHECK_QUESTIONS)
    .map((q) => ({ ...q, chapter: n }));
  const canYou: string[] = [];
  const named = terms.slice(0, 3).map((t) => t.term);
  if (named.length) canYou.push(`Say what ${listOf(named)} ${named.length === 1 ? "means" : "mean"} without looking.`);
  // A written theme's open questions, as they were written: answering one without looking is the test.
  for (const c of cards) if (canYou.length < CAN_YOU && isWritten(c) && !hasChoices(c) && c.form !== "connect") canYou.push(c.question!);
  // Only what the cards name: a term to define or an idea to explain. Without either there is no list.
  for (const c of cards.filter((x) => !x.by && isConcept(x))) if (canYou.length < CAN_YOU) canYou.push(`Explain ${c.concept!.trim().replace(/[.!?]+$/, "")} in your own words.`);
  const written = writtenPart(lesson, cards, pageNumbers);
  return { lessonId: lesson.id, n, title: lesson.title, summary, keyIdeas: key.map((c) => c.statement.trim()), more, terms, figures, check, canYou: [...new Set(canYou)], ...(written ? { written } : {}) };
}

const listOf = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** The set as a book, or null when it has no topic with anything to read yet. */
export function studyBook(lib: Library, projectId: string): StudyBook | null {
  const project = lib.projects.find((p) => p.id === projectId);
  if (!project) return null;
  const images = new Map(lib.pages.filter((p) => p.projectId === projectId && p.image).map((p) => [p.id, p.image!]));
  const pageNumbers = new Map(lib.pages.flatMap((p) => (p.projectId === projectId && p.pageNumber ? [[p.id, p.pageNumber] as const] : [])));
  const byLesson = new Map<string, Card[]>();
  for (const c of lib.cards) if (c.projectId === projectId) byLesson.set(c.lessonId, [...(byLesson.get(c.lessonId) ?? []), c]);
  const lessons = projectLessons(lib, projectId);
  const chapters: BookChapter[] = [];
  const themes = lessons.filter((x) => x.kind === "theme");
  // Questions are read across the whole set, so no question is asked twice in the book.
  const questions = questionsOf(themes.flatMap((l) => byLesson.get(l.id) ?? []));
  for (const l of themes) {
    const ch = chapterOf(l, chapters.length + 1, byLesson.get(l.id) ?? [], images, questions, pageNumbers);
    if (ch.keyIdeas.length || ch.terms.length || ch.figures.length || ch.written) chapters.push(ch);
  }
  if (!chapters.length) return null;
  // The final quiz: questions not asked in a chapter, taken a chapter at a time so every topic is in it.
  const asked = new Set(chapters.flatMap((c) => c.check.map((q) => q.id)));
  const pools = chapters.map((ch) =>
    (byLesson.get(ch.lessonId) ?? [])
      .filter((c) => !asked.has(c.id))
      .map((c) => questions.get(c.id))
      .filter((q): q is BookQuestion => !!q)
      .map((q) => ({ ...q, chapter: ch.n })),
  );
  const quiz: BookQuestion[] = [];
  for (let round = 0; quiz.length < QUIZ_QUESTIONS && pools.some((p) => p.length > round); round++)
    for (const p of pools) if (p[round] && quiz.length < QUIZ_QUESTIONS) quiz.push(p[round]);
  const glossary = chapters
    .flatMap((ch) => ch.terms.map((t) => ({ ...t, chapter: ch.n })))
    .filter((t, i, all) => all.findIndex((x) => x.term.toLowerCase() === t.term.toLowerCase()) === i)
    .sort((a, b) => a.term.localeCompare(b.term, undefined, { sensitivity: "base" }));
  // Lines worth knowing word for word, unless a chapter already prints the line.
  const printed = new Set(chapters.flatMap((ch) => [ch.summary, ...ch.keyIdeas, ...ch.more.flat(), ch.written?.quote?.text ?? ""]).map(normalizeForDedupe));
  const quotes = lessons
    .filter((l) => l.kind === "quotes")
    .flatMap((l) => byLesson.get(l.id) ?? [])
    .filter((c) => c.kind === "quote" && c.statement.trim() && !printed.has(normalizeForDedupe(c.statement)))
    .map((c) => ({ text: c.statement.trim(), by: c.attribution?.trim() || undefined }));
  return {
    title: project.title,
    author: project.author,
    type: project.type ?? "book",
    pages: lib.pages.filter((p) => p.projectId === projectId).length,
    chapters,
    quiz,
    glossary,
    quotes,
  };
}

export type Slide =
  | { kind: "title"; title: string; author?: string; line: string }
  | { kind: "chapter"; n: number; title: string; summary: string }
  | { kind: "idea"; chapter: number; text: string }
  | { kind: "teach"; chapter: number; text: string }
  | { kind: "points"; chapter: number; points: WrittenPoint[] }
  | { kind: "terms"; chapter: number; terms: BookTerm[] }
  | { kind: "figure"; chapter: number; figure: BookFigure }
  | { kind: "question"; chapter: number; question: BookQuestion }
  | { kind: "quote"; chapter?: number; quote: BookQuote }
  | { kind: "recap"; lines: string[] };

const SLIDE_IDEAS = 2;
const SLIDE_TERMS = 4;
const SLIDE_POINTS = 3;
const SLIDE_QUOTES = 3;

/** The book as slides: one idea per slide, a chapter at a time, a question to close each chapter. */
export function bookSlides(book: StudyBook): Slide[] {
  const slides: Slide[] = [
    {
      kind: "title",
      title: book.title,
      author: book.author,
      line: `${book.chapters.length} chapter${book.chapters.length === 1 ? "" : "s"} from your ${book.pages} page${book.pages === 1 ? "" : "s"}`,
    },
  ];
  for (const ch of book.chapters) {
    slides.push({ kind: "chapter", n: ch.n, title: ch.title, summary: ch.summary });
    if (ch.written) {
      const { teach, quote, points } = ch.written;
      if (teach) slides.push({ kind: "teach", chapter: ch.n, text: teach });
      if (quote) slides.push({ kind: "quote", chapter: ch.n, quote: { text: quote.text, by: quote.page ? `Page ${quote.page}` : undefined } });
      for (let i = 0; i < points.length; i += SLIDE_POINTS) slides.push({ kind: "points", chapter: ch.n, points: points.slice(i, i + SLIDE_POINTS) });
    }
    for (const text of ch.keyIdeas.slice(0, SLIDE_IDEAS)) slides.push({ kind: "idea", chapter: ch.n, text });
    for (let i = 0; i < ch.terms.length; i += SLIDE_TERMS) slides.push({ kind: "terms", chapter: ch.n, terms: ch.terms.slice(i, i + SLIDE_TERMS) });
    if (ch.figures[0]) slides.push({ kind: "figure", chapter: ch.n, figure: ch.figures[0] });
    if (ch.check[0]) slides.push({ kind: "question", chapter: ch.n, question: ch.check[0] });
  }
  for (const quote of book.quotes.slice(0, SLIDE_QUOTES)) slides.push({ kind: "quote", quote });
  // A line per chapter: a written theme's idea, else its first idea, its first term, what its picture shows, or its title.
  const recap = book.chapters.map(
    (ch) => (ch.written && ch.summary ? ch.summary : ch.keyIdeas[0]) ?? (ch.terms[0] ? `${ch.terms[0].term}: ${ch.terms[0].definition}` : ch.figures.find((f) => f.caption)?.caption || ch.title),
  );
  slides.push({ kind: "recap", lines: recap });
  return slides;
}
