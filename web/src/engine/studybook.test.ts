import { describe, expect, it } from "vitest";
import sample from "../data/sample-library.json";
import { normalizeLibrary } from "./library";
import { newSrs } from "./srs";
import { normalizeForDedupe } from "./text";
import { bookQuestion, bookSlides, CHECK_QUESTIONS, KEY_IDEAS, QUIZ_QUESTIONS, studyBook } from "./studybook";
import type { Card, Library } from "./types";

const lib = (): Library => normalizeLibrary(sample as never, new Date("2026-12-05T12:00:00Z"));
const CARNEGIE = "smpcarnegi";
const BIO = "smpbio101";

describe("A study set as a book (spec 45)", () => {
  it("makes a chapter of every topic, in the set's order, with its most important ideas first", () => {
    const l = lib();
    const book = studyBook(l, CARNEGIE)!;
    const themes = l.lessons.filter((x) => x.projectId === CARNEGIE && x.kind === "theme").sort((a, b) => a.order - b.order);
    expect(book.chapters.map((c) => c.title)).toEqual(themes.map((t) => t.title));
    expect(book.chapters.map((c) => c.n)).toEqual(themes.map((_, i) => i + 1));
    expect(book.title).toBe("How to Win Friends and Influence People");
    expect(book.type).toBe("book");
    for (const ch of book.chapters) {
      expect(ch.keyIdeas.length).toBeGreaterThan(0);
      expect(ch.keyIdeas.length).toBeLessThanOrEqual(KEY_IDEAS);
      expect(ch.check.length).toBeLessThanOrEqual(CHECK_QUESTIONS);
    }
  });

  it("never prints an idea twice, the summary included", () => {
    const l = lib();
    // An offline set's summary is its most central sentence, cut to 120 characters.
    const ch1 = l.lessons.find((x) => x.projectId === CARNEGIE && x.kind === "theme")!;
    const first = l.cards.find((c) => c.lessonId === ch1.id && c.kind === "fact")!;
    const withLead = { ...l, lessons: l.lessons.map((x) => (x.id === ch1.id ? { ...x, summary: first.statement } : x)) };
    for (const book of [studyBook(l, CARNEGIE)!, studyBook(withLead, CARNEGIE)!]) {
      for (const ch of book.chapters) {
        const all = [ch.summary, ...ch.keyIdeas, ...ch.more.flat()].map(normalizeForDedupe);
        expect(new Set(all).size, ch.title).toBe(all.length);
      }
    }
  });

  it("keeps quotes for the back and asks quiz questions the chapters did not", () => {
    const book = studyBook(lib(), CARNEGIE)!;
    expect(book.quotes.length).toBeGreaterThan(0);
    expect(book.quotes.every((q) => q.by)).toBe(true);
    const chapterText = book.chapters.flatMap((c) => [...c.keyIdeas, ...c.more.flat()]);
    for (const q of book.quotes) expect(chapterText).not.toContain(q.text);
    const asked = new Set(book.chapters.flatMap((c) => c.check.map((q) => q.id)));
    expect(book.quiz.length).toBeGreaterThan(0);
    expect(book.quiz.length).toBeLessThanOrEqual(QUIZ_QUESTIONS);
    for (const q of book.quiz) expect(asked.has(q.id)).toBe(false);
    // Every chapter with questions left is in the quiz.
    expect(new Set(book.quiz.map((q) => q.chapter)).size).toBeGreaterThan(1);
  });

  it("turns a class's definitions into terms, a glossary and what to know before moving on", () => {
    const book = studyBook(lib(), BIO)!;
    expect(book.type).toBe("class");
    const terms = book.chapters.flatMap((c) => c.terms.map((t) => t.term));
    expect(terms).toContain("Prokaryote");
    expect(book.glossary.map((t) => t.term)).toEqual([...book.glossary.map((t) => t.term)].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })));
    expect(book.chapters[0].canYou[0]).toMatch(/^Say what Prokaryote, Eukaryote and Mitochondria mean without looking\.$/);
    // A definition card asks for the term from its meaning, never "What is X?" with X as the answer.
    for (const q of book.chapters.flatMap((c) => c.check)) expect(q.prompt.toLowerCase()).not.toContain(q.answer.toLowerCase());
  });

  it("gives every question its answer among its choices, in the same order every time", () => {
    const a = studyBook(lib(), CARNEGIE)!;
    const b = studyBook(lib(), CARNEGIE)!;
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const all = [...a.chapters.flatMap((c) => c.check), ...a.quiz];
    for (const q of all) if (q.choices.length) expect(q.choices).toContain(q.answer);
    // The answer is not always the first choice.
    expect(new Set(all.filter((q) => q.choices.length).map((q) => q.choices.indexOf(q.answer))).size).toBeGreaterThan(1);
  });

  it("asks nothing from a card that is only its statement", () => {
    const card: Card = { id: "x", lessonId: "l", projectId: "p", kind: "fact", statement: "Light bends in water.", srs: newSrs() };
    expect(bookQuestion(card, 1)).toBeNull();
    expect(bookQuestion({ ...card, cloze: "water" }, 1)).toMatchObject({ prompt: "Light bends in ____.", answer: "water" });
  });

  it("is empty until a topic has cards, and for a set that does not exist", () => {
    const l = lib();
    expect(studyBook(l, "nope")).toBeNull();
    const bare = { ...l, cards: l.cards.filter((c) => c.projectId !== CARNEGIE) };
    expect(studyBook(bare, CARNEGIE)).toBeNull();
  });
});

describe("A study set as slides (spec 45)", () => {
  it("opens with the title, gives each chapter its slide, ideas and a question, and ends with a recap", () => {
    const book = studyBook(lib(), CARNEGIE)!;
    const slides = bookSlides(book);
    expect(slides[0]).toMatchObject({ kind: "title", title: book.title, author: "Dale Carnegie" });
    expect(slides[slides.length - 1].kind).toBe("recap");
    expect(slides.filter((s) => s.kind === "chapter").length).toBe(book.chapters.length);
    expect(slides.filter((s) => s.kind === "question").length).toBe(book.chapters.filter((c) => c.check.length).length);
    expect(slides.filter((s) => s.kind === "quote").length).toBe(Math.min(3, book.quotes.length));
    // One idea per slide, never more than two from a chapter.
    for (const ch of book.chapters) expect(slides.filter((s) => s.kind === "idea" && s.chapter === ch.n).length).toBeLessThanOrEqual(2);
  });

  it("shows a class's terms four to a slide", () => {
    const slides = bookSlides(studyBook(lib(), BIO)!);
    const terms = slides.filter((s) => s.kind === "terms");
    expect(terms.length).toBeGreaterThan(0);
    for (const s of terms) if (s.kind === "terms") expect(s.terms.length).toBeLessThanOrEqual(4);
  });
});
