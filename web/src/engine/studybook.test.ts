import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import sample from "../data/sample-library.json";
import { buildProject } from "./classbuilder";
import { createProject, materialize, normalizeLibrary } from "./library";
import { newSrs } from "./srs";
import { applyStudyRows, type StudyRow } from "./study";
import { normalizeForDedupe } from "./text";
import { bookQuestion, bookSlides, CHECK_QUESTIONS, KEY_IDEAS, QUIZ_QUESTIONS, studyBook, type StudyBook } from "./studybook";
import type { Card, Library } from "./types";

const lib = (): Library => normalizeLibrary(sample as never, new Date("2026-12-05T12:00:00Z"));
const CARNEGIE = "smpcarnegi";
const BIO = "smpbio101";

// A set built the way the app builds one, from notes.
function builtSet(texts: string[], type: "other" | "class" = "other"): { lib: Library; id: string } {
  const pages = texts.map((text, i) => ({ id: `note${i}`, text, ...(type === "class" ? { kind: "note" as const, sourceName: "notes.txt" } : {}) }));
  const id = "builtset";
  const made = materialize(id, buildProject({ title: "Notes", type }, pages), []);
  return { lib: createProject(lib(), { title: "Notes", focus: "ideas", quotesAsked: true, type }, [], { ...made, projectId: id }), id };
}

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

  it("puts every term on a slide, four to a slide", () => {
    const terms = Array.from({ length: 9 }, (_, i) => ({ term: `Word ${i + 1}`, definition: `Meaning ${i + 1}`, code: false }));
    const book: StudyBook = {
      title: "Words",
      type: "class",
      pages: 1,
      chapters: [{ lessonId: "l", n: 1, title: "Words", summary: "", keyIdeas: [], more: [], terms, figures: [], check: [], canYou: [] }],
      quiz: [],
      glossary: [],
      quotes: [],
    };
    const shown = bookSlides(book).flatMap((s) => (s.kind === "terms" ? s.terms.map((t) => t.term) : []));
    expect(shown).toEqual(terms.map((t) => t.term));
  });
});

describe("Built sets as a book (spec 45, review round 1)", () => {
  it("reads a one-card set: its one idea, printed once in full", () => {
    const statement = "Water moves through a semipermeable membrane toward the side with the higher solute concentration.";
    const { lib: l, id } = builtSet([statement]);
    expect(l.cards.filter((c) => c.projectId === id).length).toBeGreaterThan(0);
    const book = studyBook(l, id)!;
    expect(book).not.toBeNull();
    const printed = book.chapters.flatMap((c) => [c.summary, ...c.keyIdeas, ...c.more.flat()]).filter(Boolean);
    expect(printed).toEqual([statement]);
    // A long summary cut short with "…" still stands for its idea, printed in full.
    const lesson = l.lessons.find((x) => x.projectId === id && x.kind === "theme")!;
    const cut = { ...l, lessons: l.lessons.map((x) => (x.id === lesson.id ? { ...x, summary: `${statement.slice(0, 40)}…` } : x)) };
    expect(studyBook(cut, id)!.chapters[0]).toMatchObject({ summary: "", keyIdeas: [statement] });
  });

  it("prints a concept's idea for reading, not only as a quiz answer", () => {
    const { lib: l, id } = builtSet([
      "When water freezes, the molecules form a crystal lattice. When water freezes, it expands by about nine percent. When water freezes, dissolved air is trapped as bubbles. Ice floats because it is less dense than liquid water. Lakes freeze from the top down because ice floats.",
    ]);
    const cards = l.cards.filter((c) => c.projectId === id && c.kind === "fact");
    const book = studyBook(l, id)!;
    const printed = book.chapters.flatMap((c) => [...c.keyIdeas, ...c.more.flat()]).map(normalizeForDedupe);
    for (const c of cards.filter((x) => x.concept)) expect(printed, c.statement).toContain(normalizeForDedupe(c.statement));
    // No question is asked twice in the book, and none with more than one answer among the set's cards.
    const asked = [...book.chapters.flatMap((c) => c.check), ...book.quiz].map((q) => normalizeForDedupe(q.prompt));
    expect(new Set(asked).size).toBe(asked.length);
    for (const q of [...book.chapters.flatMap((c) => c.check), ...book.quiz]) {
      const same = cards.map((c) => bookQuestion(c, 0)).filter((x) => x && normalizeForDedupe(x.prompt) === normalizeForDedupe(q.prompt));
      expect(new Set(same.map((x) => normalizeForDedupe(x!.answer))).size, q.prompt).toBe(1);
    }
  });

  it("drops a question that several cards ask with different answers", () => {
    const base = { lessonId: "l", projectId: "p", kind: "fact" as const, srs: newSrs() };
    const l = lib();
    const lesson = { ...l.lessons.find((x) => x.projectId === CARNEGIE && x.kind === "theme")!, id: "l", projectId: "p", summary: "Freezing." };
    const cards: Card[] = [
      { ...base, id: "a", statement: "When water freezes, it expands.", question: "When water freezes, then what?", answer: "It expands" },
      { ...base, id: "b", statement: "When water freezes, it forms a lattice.", question: "When water freezes, then what?", answer: "It forms a lattice" },
      { ...base, id: "c", statement: "Ice floats on water.", cloze: "floats" },
    ];
    const withSet: Library = {
      ...l,
      projects: [...l.projects, { ...l.projects.find((x) => x.id === CARNEGIE)!, id: "p", title: "Ice" }],
      lessons: [...l.lessons, lesson],
      cards: [...l.cards, ...cards],
    };
    const book = studyBook(withSet, "p")!;
    const ids = [...book.chapters.flatMap((c) => c.check), ...book.quiz].map((q) => q.id);
    expect(ids).toEqual(["c"]);
    expect(book.chapters[0].check[0].chapter).toBe(1);
  });

  it("leads with the central idea when the summary is one, so the slides keep it (review round 2)", () => {
    const l = lib();
    const ch1 = l.lessons.filter((x) => x.projectId === CARNEGIE && x.kind === "theme").sort((a, b) => a.order - b.order)[0];
    const before = studyBook(l, CARNEGIE)!.chapters[0];
    // The idea the weights rank last becomes the summary.
    const last = before.more.flat().pop() ?? before.keyIdeas[before.keyIdeas.length - 1];
    const withLead = { ...l, lessons: l.lessons.map((x) => (x.id === ch1.id ? { ...x, summary: last } : x)) };
    const book = studyBook(withLead, CARNEGIE)!;
    expect(book.chapters[0].summary).toBe("");
    expect(book.chapters[0].keyIdeas[0]).toBe(last);
    const slides = bookSlides(book);
    expect(slides.some((s) => s.kind === "idea" && s.chapter === 1 && s.text === last)).toBe(true);
    expect(slides[slides.length - 1]).toMatchObject({ kind: "recap" });
  });

  it("ends a pictures-only set with a recap too (review round 2)", () => {
    const book: StudyBook = {
      title: "Cells",
      type: "class",
      pages: 1,
      chapters: [{ lessonId: "l", n: 1, title: "Pictures", summary: "", keyIdeas: [], more: [], terms: [], figures: [{ cardId: "c", image: "img", caption: "Cell diagram" }], check: [], canYou: [] }],
      quiz: [],
      glossary: [],
      quotes: [],
    };
    const slides = bookSlides(book);
    expect(slides.map((s) => s.kind)).toEqual(["title", "chapter", "figure", "recap"]);
    expect(slides[3]).toMatchObject({ lines: ["Cell diagram"] });
  });

  it("prints a short lead or a term's lead once (review round 3)", () => {
    const l = lib();
    const theme = l.lessons.find((x) => x.projectId === BIO && x.kind === "theme")!;
    const project = l.projects.find((x) => x.id === BIO)!;
    const base = { lessonId: "l", projectId: "p", kind: "fact" as const, srs: newSrs() };
    const setOf = (summary: string, cards: Card[]): Library => ({
      ...l,
      projects: [...l.projects, { ...project, id: "p", title: "Short" }],
      lessons: [...l.lessons, { ...theme, id: "l", projectId: "p", summary }],
      cards: [...l.cards, ...cards],
    });
    const ice = studyBook(setOf("Ice floats on water.", [{ ...base, id: "a", statement: "Ice floats on water.", cloze: "floats" }]), "p")!;
    expect(ice.chapters[0]).toMatchObject({ summary: "", keyIdeas: ["Ice floats on water."] });
    const osmosis = studyBook(
      setOf("Osmosis: water moving across a membrane.", [
        { ...base, id: "b", statement: "Osmosis: water moving across a membrane.", term: "Osmosis", definition: "water moving across a membrane.", answer: "Osmosis" },
      ]),
      "p",
    )!;
    expect(osmosis.chapters[0].summary).toBe("");
    expect(osmosis.chapters[0].terms.map((t) => t.term)).toEqual(["Osmosis"]);
  });

  it("gives every chapter a recap line, seven or more (review round 3)", () => {
    const chapter = (n: number) => ({ lessonId: `l${n}`, n, title: `Topic ${n}`, summary: "", keyIdeas: [`Idea ${n}.`], more: [], terms: [], figures: [], check: [], canYou: [] });
    const book: StudyBook = { title: "Seven", type: "class", pages: 7, chapters: [1, 2, 3, 4, 5, 6, 7].map(chapter), quiz: [], glossary: [], quotes: [] };
    const slides = bookSlides(book);
    expect(slides[slides.length - 1]).toMatchObject({ kind: "recap", lines: [1, 2, 3, 4, 5, 6, 7].map((n) => `Idea ${n}.`) });
  });

  it("prints a definition sentence once, under Terms to Know (review round 4)", () => {
    for (const sentence of ["Mitosis is the process by which a cell divides.", "Mitosis means the process by which a cell divides."]) {
      const { lib: l, id } = builtSet([sentence], "class");
      const book = studyBook(l, id)!;
      const printed = book.chapters.flatMap((c) => [c.summary, ...c.keyIdeas, ...c.more.flat(), ...c.terms.map((t) => t.definition)]).filter(Boolean);
      const mentions = printed.filter((x) => /cell divides/.test(x));
      expect(mentions.length, `${sentence}: ${JSON.stringify(book.chapters.map((c) => ({ s: c.summary, k: c.keyIdeas, t: c.terms })))}`).toBe(1);
      expect(book.chapters.flatMap((c) => c.terms.map((t) => t.term))).toContain("Mitosis");
    }
  });

  it("captions a picture with what its card says it shows (review round 4)", () => {
    const l = lib();
    const theme = l.lessons.find((x) => x.projectId === BIO && x.kind === "theme")!;
    const project = l.projects.find((x) => x.id === BIO)!;
    const withPicture: Library = {
      ...l,
      projects: [...l.projects, { ...project, id: "p", title: "Cells" }],
      pages: [...l.pages, { ...l.pages[0], id: "pg", projectId: "p", text: "Mitochondria diagram", image: "img-1", heading: undefined, header: undefined }],
      lessons: [...l.lessons, { ...theme, id: "l", projectId: "p", title: "Pictures", summary: "" }],
      cards: [...l.cards, { id: "pic", lessonId: "l", projectId: "p", pageId: "pg", kind: "picture", statement: "Mitochondria diagram", question: "What does this page show?", srs: newSrs() }],
    };
    const book = studyBook(withPicture, "p")!;
    expect(book.chapters[0].figures[0].caption).toBe("Mitochondria diagram");
    const slides = bookSlides(book);
    expect(slides[slides.length - 1]).toMatchObject({ kind: "recap", lines: ["Mitochondria diagram"] });
  });
});

describe("Themes written from the pages, as a book and as slides (spec 54.6)", () => {
  const fx = JSON.parse(readFileSync(resolve(__dirname, "../../../shared/fixtures/study-cases.json"), "utf8")) as { now: string; before: never; rows: StudyRow[] };
  const at = new Date(fx.now);
  const l = applyStudyRows(normalizeLibrary(fx.before, at), fx.rows, at);
  const book = studyBook(l, "liberty")!;
  const silencing = book.chapters[0];

  it("opens a chapter with its idea and explanation, then the quote, then each answer as a point", () => {
    const lesson = l.lessons.find((x) => x.id === "st111111112222-0")!;
    expect([silencing.title, silencing.summary, silencing.keyIdeas, silencing.more]).toEqual([lesson.title, lesson.idea, [], []]);
    expect(silencing.written).toMatchObject({ teach: lesson.teach, quote: { text: lesson.quote!.text, page: 33 } });
    expect(silencing.written!.points[0]).toEqual({ about: "Losing the truth", text: "We lose the clearer grasp of truth that comes from facing error" });
    // Three questions with choices and the connection's; the open one is what to do before moving on.
    expect(silencing.written!.points).toHaveLength(4);
    expect(silencing.canYou).toEqual(["Explain Mill's argument that silencing an opinion robs everyone, whether the opinion is right or wrong."]);
    expect(silencing.check.every((q) => q.choices.length === 4 && q.choices.includes(q.answer))).toBe(true);
  });

  it("never prints a question and its answer run together, in any set, on any slide", () => {
    for (const p of l.projects) {
      const b = studyBook(l, p.id)!;
      const text = JSON.stringify([b, bookSlides(b)]);
      for (const c of l.cards.filter((x) => x.projectId === p.id && x.by)) expect(text.includes(JSON.stringify(c.statement).slice(1, -1))).toBe(false);
    }
  });

  it("leaves a question out once it was turned down", () => {
    const flagged: Library = { ...l, cards: l.cards.map((c) => (c.id === "st111111112222-0-0" ? { ...c, bad: true as const } : c)) };
    const ch = studyBook(flagged, "liberty")!.chapters[0];
    expect(ch.written!.points.map((p) => p.about)).not.toContain("Losing the truth");
    expect([...ch.check, ...studyBook(flagged, "liberty")!.quiz].map((q) => q.id)).not.toContain("st111111112222-0-0");
  });

  it("plays a chapter as its idea, explanation, quote, points and a question, and recaps by the ideas", () => {
    const slides = bookSlides(book);
    const first = slides.filter((s) => "chapter" in s && s.chapter === 1).map((s) => s.kind);
    expect(first).toEqual(["teach", "quote", "points", "points", "question"]);
    const recap = slides.at(-1)!;
    expect(recap.kind === "recap" && recap.lines.slice(0, 2)).toEqual([l.lessons.find((x) => x.id === "st111111112222-0")!.idea, l.lessons.find((x) => x.id === "st111111112222-1")!.idea]);
  });

  it("a topic the app's rules built keeps its key ideas, with the added answers after them", () => {
    const mixed: Library = { ...l, cards: [...l.cards, { ...l.cards.find((c) => c.id === "st111111112222-1-0")!, id: "added", lessonId: "lDone" }] };
    const ch = studyBook(mixed, "liberty")!.chapters.find((c) => c.lessonId === "lDone")!;
    expect(ch.keyIdeas).toEqual(["There needs protection also against the tyranny of the prevailing opinion."]);
    expect(ch.written).toEqual({ teach: "", points: [{ about: "Earned belief", text: "He cannot answer, or even name, the reasons against it" }] });
  });
});
