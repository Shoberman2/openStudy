import { describe, expect, it } from "vitest";
import { clippingsToPages, isKindleClippings, parseKindleClippings } from "./clippings";
import { dropDuplicates } from "./dedupe";
import { fileKind, readRMarkdown, readRScript, readTextFile, yamlTitle } from "./formats";
import { commitPages } from "./imports";
import { groupPages } from "./grouping";
import { emptyLibrary } from "./library";
import { nameGroupPages, saveForLater, savedPages } from "./triage";
import type { Page } from "./types";

const SEP = "==========";
const entry = (head: string, meta: string, body: string) => `${head}\r\n${meta}\r\n\r\n${body}\r\n${SEP}\r\n`;

const FILE =
  "﻿" +
  entry("Atomic Habits (Clear, James)", "- Your Highlight on page 27 | Location 345-48 | Added on Monday, 3 June 2024 08:15:02", "You do not rise to the level of your goals.") +
  entry("Atomic Habits (Clear, James)", "- Your Highlight on page 27 | Location 345-52 | Added on Monday, 3 June 2024 08:15:40", "You do not rise to the level of your goals. You fall to the level of your systems.") +
  entry("Atomic Habits (Clear, James)", "- Your Note on page 27 | Location 350 | Added on Monday, 3 June 2024 08:16:00", "Systems over goals: build the routine first.") +
  entry("Atomic Habits (Clear, James)", "- Your Bookmark on page 30 | Location 400 | Added on Monday, 3 June 2024 08:17:00", "") +
  entry("Thinking, Fast and Slow (Daniel Kahneman)", "- Your Highlight at location 1200-1203 | Added on Tuesday, 4 June 2024 21:00:00", "Nothing in life is as important as you think it is, while you are thinking about it.") +
  entry("Atomic Habits (Clear, James)", "- Your Highlight on page 27 | Location 345-48 | Added on Monday, 3 June 2024 08:15:02", "You do not rise to the level of your goals.");

describe("Kindle My Clippings.txt (spec 25)", () => {
  it("is recognised by its separators and its '- Your ...' lines, and plain notes are not", () => {
    expect(isKindleClippings(FILE)).toBe(true);
    expect(isKindleClippings("Chapter 1\n==========\nSome notes")).toBe(false);
    expect(isKindleClippings("# Heading\n\nJust notes.")).toBe(false);
  });

  it("reads title, author ('Last, First' turned round), kind, page and location, past a BOM and CRLF", () => {
    const c = parseKindleClippings(FILE);
    expect(c).toHaveLength(6);
    expect(c[0]).toEqual({ title: "Atomic Habits", author: "James Clear", type: "highlight", page: 27, location: [345, 348], text: "You do not rise to the level of your goals." });
    expect(c[2]).toMatchObject({ type: "note", location: [350, 350] });
    expect(c[3]).toMatchObject({ type: "bookmark", text: "" });
    expect(c[4]).toMatchObject({ title: "Thinking, Fast and Slow", author: "Daniel Kahneman", page: undefined, location: [1200, 1203] });
  });

  it("keeps the longest version of an extended highlight, drops bookmarks and repeats, and puts a note after its highlight", () => {
    const pages = clippingsToPages(parseKindleClippings(FILE));
    expect(pages.map((p) => p.text)).toEqual([
      "You do not rise to the level of your goals. You fall to the level of your systems.",
      "Systems over goals: build the routine first.",
      "Nothing in life is as important as you think it is, while you are thinking about it.",
    ]);
    expect(pages[0]).toMatchObject({ kind: "note", suggestedTitle: "Atomic Habits", suggestedAuthor: "James Clear", verbatim: true, pageNumber: 27, sourceIndex: 1 });
    // A note is the reader's own words, not a quote to learn word for word.
    expect(pages[1].verbatim).toBe(false);
    expect(pages[2]).toMatchObject({ suggestedTitle: "Thinking, Fast and Slow", suggestedAuthor: "Daniel Kahneman" });
  });

  it("is read as clippings whatever the file is called", () => {
    const r = readTextFile("My Clippings.txt", FILE);
    expect(r.pages).toHaveLength(3);
    expect(readTextFile("kindle.txt", FILE).pages).toHaveLength(3);
  });

  it("importing the file again adds only the new highlights, short ones too", () => {
    const first = clippingsToPages(parseKindleClippings(entry("Dune (Frank Herbert)", "- Your Highlight on page 8 | Location 90-90 | Added on Monday, 3 June 2024", "Fear is the mind-killer.")));
    const grown = clippingsToPages(
      parseKindleClippings(
        entry("Dune (Frank Herbert)", "- Your Highlight on page 8 | Location 90-90 | Added on Monday, 3 June 2024", "Fear is the mind-killer.") +
          entry("Dune (Frank Herbert)", "- Your Highlight on page 9 | Location 95-95 | Added on Monday, 3 June 2024", "I will face my fear."),
      ),
    );
    const { fresh, duplicates } = dropDuplicates(first, grown);
    expect(fresh.map((p) => p.text)).toEqual(["I will face my fear."]);
    expect(duplicates).toBe(1);
    // A short note again is a duplicate too; the same short line from another book is not, nor is a
    // short line with no book.
    const note = clippingsToPages(parseKindleClippings(entry("Dune (Frank Herbert)", "- Your Note on page 8 | Location 90 | Added on Monday, 3 June 2024", "Litany!")));
    expect(dropDuplicates([...first, ...note], note).fresh).toEqual([]);
    expect(dropDuplicates(first, [{ ...first[0], suggestedTitle: "Children of Dune", sourceBook: undefined }]).fresh).toHaveLength(1);
    expect(dropDuplicates([{ text: "Fear is the mind-killer." }], [{ text: "Fear is the mind-killer." }]).fresh).toHaveLength(1);
  });

  it("reads a German Kindle's words for note and bookmark", () => {
    const de =
      entry("Die Verwandlung (Kafka, Franz)", "- Ihre Markierung auf Seite 5 | Position 70-72 | Hinzugefügt am Montag, 3. Juni 2024 08:15:02", "Als Gregor Samsa eines Morgens aus unruhigen Träumen erwachte.") +
      entry("Die Verwandlung (Kafka, Franz)", "- Ihre Notiz auf Seite 5 | Position 72 | Hinzugefügt am Montag, 3. Juni 2024 08:16:00", "Der berühmte erste Satz.") +
      entry("Die Verwandlung (Kafka, Franz)", "- Ihr Lesezeichen auf Seite 9 | Position 120 | Hinzugefügt am Montag, 3. Juni 2024 08:17:00", "");
    const c = parseKindleClippings(de);
    expect(c.map((x) => x.type)).toEqual(["highlight", "note", "bookmark"]);
    expect(c[0]).toMatchObject({ author: "Franz Kafka", page: 5, location: [70, 72] });
    expect(clippingsToPages(c)).toHaveLength(2);
  });
});

describe("Kindle clippings: review round 1 cases (spec 25)", () => {
  const DUNE = "Dune (Frank Herbert)";
  const at = (loc: string) => `- Your Highlight on page 8 | Location ${loc} | Added on Monday, 3 June 2024 08:15:02`;
  const saved = (drafts: ReturnType<typeof clippingsToPages>, prefix: string): Page[] =>
    drafts.map((d, i) => ({ ...d, id: `${prefix}${i}`, projectId: null, createdAt: "2024-06-03T08:00:00.000Z" }) as Page);

  it("reads a French Kindle's 'emplacement', so a note follows its highlight", () => {
    const book = "Le Petit Prince (Saint-Exupéry, Antoine de)";
    const fr =
      entry(book, "- Votre surlignement sur la page 12 | emplacement 12-15 | Ajouté le lundi 3 juin 2024 08:15:02", "On ne voit bien qu'avec le cœur.") +
      entry(book, "- Votre surlignement sur la page 14 | emplacement 30-35 | Ajouté le lundi 3 juin 2024 08:16:02", "L'essentiel est invisible pour les yeux.") +
      entry(book, "- Votre note sur la page 12 | emplacement 14 | Ajouté le lundi 3 juin 2024 08:17:02", "La phrase la plus connue.");
    const c = parseKindleClippings(fr);
    expect(c.map((x) => x.location)).toEqual([
      [12, 15],
      [30, 35],
      [14, 14],
    ]);
    expect(c[0].author).toBe("Antoine de Saint-Exupéry");
    expect(clippingsToPages(c).map((p) => p.text)).toEqual(["On ne voit bien qu'avec le cœur.", "La phrase la plus connue.", "L'essentiel est invisible pour les yeux."]);
  });

  it("a Markdown list line with a '|' is not a Kindle entry, so the file keeps all its text", () => {
    const md = "Chapter one\n- Pros | Cons\n==========\nChapter two\nMore text here.";
    expect(isKindleClippings(md)).toBe(false);
    expect(readTextFile("notes.txt", md).pages.map((p) => p.text).join("\n")).toContain("More text here.");
  });

  it("an export cut off before its last separator is still read as clippings", () => {
    const cut = `${DUNE}\n${at("90-90")}\n\nFear is the mind-killer.\n`;
    expect(isKindleClippings(cut)).toBe(true);
    expect(readTextFile("My Clippings.txt", cut).pages.map((p) => p.text)).toEqual(["Fear is the mind-killer."]);
  });

  it("a line of ten '=' inside a note stays in the note", () => {
    const c = parseKindleClippings(entry(DUNE, "- Your Note on page 8 | Location 90 | Added on Monday, 3 June 2024", "Before\n==========\nAfter") + entry(DUNE, at("95-95"), "I will face my fear."));
    expect(c.map((x) => x.text)).toEqual(["Before\n==========\nAfter", "I will face my fear."]);
  });

  it("a parenthesis naming an edition stays in the title; authors split by ';' are each turned round", () => {
    const c = parseKindleClippings(
      entry("Dune (Illustrated Edition)", at("1-2"), "One.") +
        entry("Dune (Deluxe Edition) (Frank Herbert)", at("3-4"), "Two.") +
        entry("Freakonomics (Levitt, Steven D.;Dubner, Stephen J.)", at("5-6"), "Three.") +
        entry("Selected Dialogues (Plato;Aristotle)", at("7-8"), "Four."),
    );
    expect(c.map((x) => [x.title, x.author])).toEqual([
      ["Dune (Illustrated Edition)", undefined],
      ["Dune (Deluxe Edition)", "Frank Herbert"],
      ["Freakonomics", "Steven D. Levitt, Stephen J. Dubner"],
      ["Selected Dialogues", "Plato, Aristotle"],
    ]);
  });

  it("review round 11: surnames of more than one word are turned round too; two full names are kept", () => {
    const c = parseKindleClippings(
      entry("A Wizard of Earthsea (Le Guin, Ursula K.)", at("1-2"), "One.") +
        entry("One Hundred Years of Solitude (García Márquez, Gabriel)", at("3-4"), "Two.") +
        entry("Starry Night (van Gogh, Vincent)", at("5-6"), "Three.") +
        entry("You Are Your Best Thing (Brené Brown, Tarana Burke)", at("7-8"), "Four.") +
        entry("Why We Can't Wait (King, Jr.)", at("9-10"), "Five."),
    );
    expect(c.map((x) => x.author)).toEqual(["Ursula K. Le Guin", "Gabriel García Márquez", "Vincent van Gogh", "Brené Brown, Tarana Burke", "King, Jr."]);
    // The same passage shared from Apple Books is the same book.
    const kindle = clippingsToPages(c.slice(0, 1));
    expect(dropDuplicates(kindle, [{ text: "One.", suggestedTitle: "A Wizard of Earthsea", suggestedAuthor: "Ursula K. Le Guin", verbatim: true }]).duplicates).toBe(1);
  });

  it("keeps the same sentence from two books, and two notes that differ only in punctuation", () => {
    const same = "This is the same sentence in two different books.";
    const two = clippingsToPages(parseKindleClippings(entry("First Book (Ann Lee)", at("1-2"), same) + entry("Second Book (Bo Kim)", at("1-2"), same)));
    expect(dropDuplicates([], two).fresh).toHaveLength(2);
    expect(dropDuplicates(two.slice(0, 1), two.slice(1)).fresh).toHaveLength(1);
    const note = (loc: string, text: string) => entry(DUNE, `- Your Note on page 8 | Location ${loc} | Added on Monday, 3 June 2024`, text);
    const notes = clippingsToPages(parseKindleClippings(note("90", "a <- b") + note("91", "a > b")));
    expect(dropDuplicates([], notes).fresh.map((p) => p.text)).toEqual(["a <- b", "a > b"]);
    expect(dropDuplicates(notes.slice(0, 1), notes.slice(1)).fresh).toHaveLength(1);
  });

  it("books with one title and different authors keep their own highlights", () => {
    const pages = clippingsToPages(parseKindleClippings(entry("Collected Poems (Brown, Jane)", at("1-2"), "Hello.") + entry("Collected Poems (Smith, Alice)", at("1-2"), "Hello.")));
    expect(pages.map((p) => p.suggestedAuthor)).toEqual(["Jane Brown", "Alice Smith"]);
    expect(dropDuplicates([], pages).fresh).toHaveLength(2);
  });

  it("an extended highlight imported later makes the inbox one longer in place, and the shorter one never comes back", () => {
    const short = entry(DUNE, at("12-15"), "The first segment.");
    const lib = commitPages(emptyLibrary(), saved(clippingsToPages(parseKindleClippings(short)), "a"), { hash: "old" }).lib;
    expect(lib.pages.map((p) => [p.id, p.kindleLocation])).toEqual([["a0", [12, 15]]]);
    const grown = short + entry(DUNE, at("12-27"), "The first segment. The rest of the sentence.");
    const r = commitPages(lib, saved(clippingsToPages(parseKindleClippings(grown)), "b"), { hash: "new" });
    // The same page (same id), now holding the longer text and its location.
    expect(r.lib.pages.map((p) => [p.id, p.text, p.kindleLocation])).toEqual([["a0", "The first segment. The rest of the sentence.", [12, 27]]]);
    expect(r).toMatchObject({ added: [], extended: 1 });
    // The old file again: its shorter highlight is held by the saved one, so it is a duplicate.
    const again = commitPages(r.lib, saved(clippingsToPages(parseKindleClippings(short)), "c"), { hash: "old2" });
    expect(again.lib.pages.map((p) => p.text)).toEqual(["The first segment. The rest of the sentence."]);
    // A highlight already filed into a set is left as it is; the longer one is a new inbox page.
    const filed = { ...lib, pages: lib.pages.map((p) => ({ ...p, projectId: "set1" })) };
    expect(commitPages(filed, saved(clippingsToPages(parseKindleClippings(grown)), "d"), { hash: "new" }).lib.pages.map((p) => p.text)).toEqual([
      "The first segment.",
      "The first segment. The rest of the sentence.",
    ]);
  });

  it("a highlight saved for later stays saved for later when it is extended", () => {
    const short = entry(DUNE, at("12-15"), "The first segment.");
    const lib = saveForLater(commitPages(emptyLibrary(), saved(clippingsToPages(parseKindleClippings(short)), "a"), { hash: "old" }).lib, ["a0"]);
    const r = commitPages(lib, saved(clippingsToPages(parseKindleClippings(entry(DUNE, at("12-27"), "The first segment. The rest of the sentence."))), "b"), { hash: "new" });
    expect(savedPages(r.lib).map((p) => [p.id, p.text])).toEqual([["a0", "The first segment. The rest of the sentence."]]);
  });

  it("a highlight elsewhere in the book that starts with the same words is a new highlight, and nothing is deleted", () => {
    const lib = commitPages(emptyLibrary(), saved(clippingsToPages(parseKindleClippings(entry(DUNE, at("110-110"), "Correct."))), "a"), { hash: "one" }).lib;
    const r = commitPages(lib, saved(clippingsToPages(parseKindleClippings(entry(DUNE, at("9200-9204"), "Correct. The next answer is different."))), "b"), { hash: "two" });
    expect(r.lib.pages.map((p) => p.text)).toEqual(["Correct.", "Correct. The next answer is different."]);
  });

  it("a highlight extended at both ends takes the place of the shorter one", () => {
    const lib = commitPages(emptyLibrary(), saved(clippingsToPages(parseKindleClippings(entry(DUNE, at("100-104"), "The actual result is here."))), "a"), { hash: "one" }).lib;
    const r = commitPages(lib, saved(clippingsToPages(parseKindleClippings(entry(DUNE, at("99-106"), "Her notes say: The actual result is here. See appendix."))), "b"), { hash: "two" });
    expect(r.lib.pages.map((p) => [p.id, p.text])).toEqual([["a0", "Her notes say: The actual result is here. See appendix."]]);
  });

  it("long notes that differ only in an operator, and a note that repeats its highlight, are all kept", () => {
    const note = (loc: string, text: string) => entry(DUNE, `- Your Note on page 8 | Location ${loc} | Added on Monday, 3 June 2024`, text);
    const notes = clippingsToPages(parseKindleClippings(note("90", "The result is TRUE when a < b") + note("91", "The result is TRUE when a > b")));
    expect(dropDuplicates([], notes).fresh).toHaveLength(2);
    expect(dropDuplicates(notes.slice(0, 1), notes.slice(1)).fresh).toHaveLength(1);
    const both = clippingsToPages(parseKindleClippings(entry(DUNE, at("50-50"), "Check the scale.") + note("50", "Check the scale.")));
    expect(both.map((p) => p.verbatim)).toEqual([true, false]);
    expect(dropDuplicates([], both).fresh).toHaveLength(2);
  });

  it("a Markdown list line that names a location without a number is not a Kindle line", () => {
    const md = "# Study setup\n- Topic | Research location\n## Methods\nRead chapter two.";
    expect(isKindleClippings(md)).toBe(false);
    expect(readTextFile("notes.md", md).pages.every((p) => !p.verbatim)).toBe(true);
  });

  it("review round 3: books whose titles differ only in symbols, and highlights inside a word, stay apart", () => {
    const one = commitPages(emptyLibrary(), saved(clippingsToPages(parseKindleClippings(entry("C (Alex Rivera)", at("100-101"), "Use a compiler."))), "a"), { hash: "c" }).lib;
    const two = commitPages(one, saved(clippingsToPages(parseKindleClippings(entry("C++ (Alex Rivera)", at("100-105"), "Use a compiler. Enable C++20 before building."))), "b"), { hash: "cpp" });
    expect(two.lib.pages.map((p) => [p.suggestedTitle, p.text])).toEqual([
      ["C", "Use a compiler."],
      ["C++", "Use a compiler. Enable C++20 before building."],
    ]);
    const words = entry(DUNE, at("100-100"), "satisfiable") + entry(DUNE, at("100-100"), "unsatisfiable");
    expect(clippingsToPages(parseKindleClippings(words)).map((p) => p.text)).toEqual(["satisfiable", "unsatisfiable"]);
    const first = commitPages(emptyLibrary(), saved(clippingsToPages(parseKindleClippings(entry(DUNE, at("100-100"), "satisfiable"))), "s"), { hash: "s" }).lib;
    const later = commitPages(first, saved(clippingsToPages(parseKindleClippings(entry(DUNE, at("100-100"), "unsatisfiable"))), "u"), { hash: "u" });
    expect(later.lib.pages.map((p) => p.text)).toEqual(["satisfiable", "unsatisfiable"]);
  });

  it("review round 3: a Markdown line with a location number is not Kindle; notes differing in case are kept", () => {
    const md = "# Field trip\n- Meeting point | Location 12\nBring your field notebook.";
    expect(isKindleClippings(md)).toBe(false);
    const pages = readTextFile("field-trip.md", md).pages;
    expect(pages.map((p) => p.text).join("\n")).toContain("Meeting point | Location 12");
    expect(pages.every((p) => !p.verbatim)).toBe(true);
    const note = (loc: string, text: string) => entry(DUNE, `- Your Note on page 8 | Location ${loc} | Added on Monday, 3 June 2024`, text);
    const cased = clippingsToPages(parseKindleClippings(note("250", "Use pH as the column name.") + note("251", "Use PH as the column name.")));
    expect(dropDuplicates([], cased).fresh).toHaveLength(2);
  });

  it("review round 3: a note ending with a line of ten '=' keeps it", () => {
    const text = `${DUNE}\n- Your Note on page 8 | Location 90 | Added on Monday, 3 June 2024\n\nThe expected separator is exactly this line:\n==========\n==========\n` + entry(DUNE, at("95-95"), "I will face my fear.");
    expect(parseKindleClippings(text).map((c) => c.text)).toEqual(["The expected separator is exactly this line:\n==========", "I will face my fear."]);
  });

  it("review round 4: a dated Markdown bullet is not a Kindle line, and Kindle's clipping-limit message is not a quote", () => {
    const md = "# Fieldwork log\n- Sampling protocol | Added June 2024\nCollect replicate soil samples at each marked site.";
    expect(isKindleClippings(md)).toBe(false);
    expect(readTextFile("fieldwork.md", md).pages.map((p) => p.text).join("\n")).toContain("Sampling protocol | Added June 2024");
    const limit = entry(DUNE, at("90-90"), "<You have reached the clipping limit for this item>") + entry(DUNE, at("95-95"), "I will face my fear.");
    expect(clippingsToPages(parseKindleClippings(limit)).map((p) => p.text)).toEqual(["I will face my fear."]);
    // Other languages' Kindle lines are still read.
    expect(isKindleClippings(entry("Le Petit Prince (Saint-Exupéry, Antoine de)", "- Votre signet sur la page 3 | emplacement 40 | Ajouté le lundi 3 juin 2024 08:15:02", ""))).toBe(true);
  });

  it("review round 5: German 'Deine', Spanish 'La subrayado' and Dutch Kindles are read, first in the file or later", () => {
    const de =
      entry("Die Verwandlung (Kafka, Franz)", "- Deine Markierung bei Position 160-161 | Hinzugefügt am Donnerstag, 10. März 2022 21:50:46", "Als Gregor Samsa eines Morgens erwachte.") +
      entry("Die Verwandlung (Kafka, Franz)", "- Deine Notiz bei Position 161 | Hinzugefügt am Donnerstag, 10. März 2022 21:51:00", "Der erste Satz.") +
      entry("Die Verwandlung (Kafka, Franz)", "- Dein Lesezeichen bei Position 200 | Hinzugefügt am Donnerstag, 10. März 2022 21:52:00", "");
    const es =
      entry("Cien años de soledad (García Márquez, Gabriel)", "- La subrayado en la página 3 | posición 31-32 | Añadido el domingo, 2 de diciembre de 2018 11:57:45", "Muchos años después, frente al pelotón de fusilamiento.") +
      entry("Cien años de soledad (García Márquez, Gabriel)", "- La nota en la posición 32 | Añadido el domingo, 2 de diciembre de 2018 11:58:00", "El comienzo más famoso.");
    const nl = entry("Het Achterhuis (Frank, Anne)", "- Uw markering op pagina 12 | locatie 150-152 | Toegevoegd op maandag 3 juni 2024 08:15:02", "Ik hoop dat ik aan jou alles zal kunnen toevertrouwen.");
    for (const file of [de, es, nl]) expect(isKindleClippings(file)).toBe(true);
    expect(parseKindleClippings(de).map((c) => [c.type, c.location])).toEqual([
      ["highlight", [160, 161]],
      ["note", [161, 161]],
      ["bookmark", [200, 200]],
    ]);
    expect(clippingsToPages(parseKindleClippings(es)).map((p) => [p.text, p.verbatim])).toEqual([
      ["Muchos años después, frente al pelotón de fusilamiento.", true],
      ["El comienzo más famoso.", false],
    ]);
    expect(parseKindleClippings(nl)[0]).toMatchObject({ type: "highlight", page: 12, location: [150, 152], author: "Anne Frank" });
    // After an English entry, a Kindle entry in any language is its own page, never joined to the quote before.
    const mixed = entry(DUNE, at("90-90"), "I must not fear.") + es + entry("Kokoro (Natsume, Soseki)", "- 位置No. 1234-1235のハイライト |作成日: 2019年1月1日 火曜日 12:00:00", "先生と私");
    expect(clippingsToPages(parseKindleClippings(mixed)).map((p) => p.text)).toEqual([
      "I must not fear.",
      "Muchos años después, frente al pelotón de fusilamiento.",
      "El comienzo más famoso.",
      "先生と私",
    ]);
  });

  it("review round 7: renaming a book's group on Sort does not make its highlights new on the next import", () => {
    const fear = entry(DUNE, at("100-101"), "Fear is the mind-killer.");
    const first = commitPages(emptyLibrary(), saved(clippingsToPages(parseKindleClippings(fear)), "a"), { hash: "1" }).lib;
    expect(first.pages[0].sourceBook).toBe("dune\u0000frank herbert");
    const renamed = nameGroupPages(first, [{ title: "Dune excerpts", author: "Frank Herbert", pageIds: ["a0"] }], { title: true });
    expect(renamed.pages[0].suggestedTitle).toBe("Dune excerpts");
    // The same file with one more highlight adds only that one.
    const more = commitPages(renamed, saved(clippingsToPages(parseKindleClippings(fear + entry(DUNE, at("200-201"), "I will face my fear."))), "b"), { hash: "2" });
    expect(more.lib.pages.map((p) => p.text)).toEqual(["Fear is the mind-killer.", "I will face my fear."]);
    // The old highlight made longer extends the renamed inbox page in place.
    const longer = commitPages(renamed, saved(clippingsToPages(parseKindleClippings(entry(DUNE, at("100-104"), "Fear is the mind-killer. Fear is the little-death."))), "c"), { hash: "3" });
    expect(longer.lib.pages.map((p) => [p.id, p.text, p.suggestedTitle])).toEqual([["a0", "Fear is the mind-killer. Fear is the little-death.", "Dune excerpts"]]);
  });

  it("review round 7: R pages that differ only in a variable's case are both kept", () => {
    const script = [
      "# Upper ----",
      "# Calculate net demand as the difference between these variables",
      "Demand-Supply",
      "# Lower ----",
      "# Calculate net demand as the difference between these variables",
      "demand-supply",
    ].join("\n");
    const pages = readRScript(script).pages.map((p) => ({ ...p, sourceName: "demand.R" }));
    expect(pages).toHaveLength(2);
    expect(dropDuplicates([], pages).fresh).toHaveLength(2);
    expect(dropDuplicates(pages.slice(0, 1), pages.slice(1)).fresh).toHaveLength(1);
    expect(dropDuplicates(pages, pages).fresh).toHaveLength(0);
    // Prose from other files still ignores case and punctuation, as before.
    const prose = (text: string) => ({ text, sourceName: "notes.txt" });
    expect(dropDuplicates([prose("Supply and demand set the price of goods in a market.")], [prose("supply and demand set the price of goods, in a market")]).fresh).toHaveLength(0);
  });

  it("review round 7: highlights with no page or location are never merged; Japanese Kindle locations are read", () => {
    const jp = (loc: string, text: string) => entry("Statistics (Doe, Jane)", `- 位置No. ${loc}のハイライト |作成日: 2019年1月1日 火曜日 12:00:00`, text);
    const mixed = entry(DUNE, at("90-90"), "I must not fear.") + jp("1234-1235", "Reject the null hypothesis.") + jp("8400-8408", "Reject the null hypothesis. Report the effect size.");
    const clips = parseKindleClippings(mixed);
    expect(clips.slice(1).map((c) => c.location)).toEqual([
      [1234, 1235],
      [8400, 8408],
    ]);
    expect(clippingsToPages(clips).map((p) => p.text)).toEqual(["I must not fear.", "Reject the null hypothesis.", "Reject the null hypothesis. Report the effect size."]);
    const bare = (text: string) => entry("Statistics (Doe, Jane)", "- Zvýraznění | Přidáno 1. ledna 2019 12:00:00", text);
    const nowhere = clippingsToPages(parseKindleClippings(entry(DUNE, at("90-90"), "I must not fear.") + bare("Reject the null hypothesis.") + bare("Reject the null hypothesis. Report the effect size.")));
    expect(nowhere.map((p) => p.text)).toEqual(["I must not fear.", "Reject the null hypothesis.", "Reject the null hypothesis. Report the effect size."]);
  });

  it("review round 8: the same words at two places in a book are two highlights, in one file or across imports", () => {
    const twice = entry(DUNE, "- Your Highlight on page 12 | Location 345-348 | Added on Monday, 3 June 2024 08:15:02", "Never give up.") + entry(DUNE, "- Your Highlight on page 65 | Location 1100-1103 | Added on Monday, 3 June 2024 09:15:02", "Never give up.");
    const both = clippingsToPages(parseKindleClippings(twice));
    expect(both.map((p) => [p.text, p.pageNumber])).toEqual([
      ["Never give up.", 12],
      ["Never give up.", 65],
    ]);
    expect(dropDuplicates([], both).fresh).toHaveLength(2);
    const one = commitPages(emptyLibrary(), saved(both.slice(0, 1), "a"), { hash: "1" }).lib;
    const next = commitPages(one, saved(clippingsToPages(parseKindleClippings(twice)), "b"), { hash: "2" });
    expect(next.lib.pages.map((p) => p.pageNumber)).toEqual([12, 65]);
    // The same file again adds nothing; made again at the same place, it is the same highlight.
    expect(commitPages(next.lib, saved(both, "c"), { hash: "3" }).added).toEqual([]);
    expect(clippingsToPages(parseKindleClippings(twice + entry(DUNE, "- Your Highlight on page 12 | Location 345-348 | Added on Tuesday, 4 June 2024 08:15:02", "Never give up."))).map((p) => p.pageNumber)).toEqual([12, 65]);
    // Notes too: the same short note at two places is two notes.
    const note = (loc: string) => entry(DUNE, `- Your Note on page 8 | Location ${loc} | Added on Monday, 3 June 2024`, "Key point!");
    const notes = clippingsToPages(parseKindleClippings(note("90") + note("400")));
    expect(dropDuplicates([], notes).fresh).toHaveLength(2);
    expect(dropDuplicates(notes, notes).fresh).toHaveLength(0);
  });

  it("review round 9: in a PDF's clippings (pages, no locations) the same words on two pages are two highlights, and two notes", () => {
    const book = "Field Guide (Ann Reader)";
    const hl = (page: number) => entry(book, `- Your Highlight on page ${page} | Added on Monday, 3 June 2024 08:15:02`, "Never give up.");
    const nt = (page: number) => entry(book, `- Your Note on page ${page} | Added on Monday, 3 June 2024 08:16:02`, "Review this");
    const file = hl(12) + nt(12) + hl(65) + nt(65);
    const pages = clippingsToPages(parseKindleClippings(file));
    // Each note follows the highlight on its own page (review round 12).
    expect(pages.map((p) => [p.text, p.pageNumber])).toEqual([
      ["Never give up.", 12],
      ["Review this", 12],
      ["Never give up.", 65],
      ["Review this", 65],
    ]);
    expect(dropDuplicates([], pages).fresh).toHaveLength(4);
    const lib = commitPages(emptyLibrary(), saved(pages, "a"), { hash: "1" }).lib;
    expect(lib.pages).toHaveLength(4);
    // The same file again adds nothing; a third page adds one.
    expect(commitPages(lib, saved(clippingsToPages(parseKindleClippings(file)), "b"), { hash: "2" }).added).toEqual([]);
    expect(commitPages(lib, saved(clippingsToPages(parseKindleClippings(file + hl(80))), "c"), { hash: "3" }).added.map((p) => p.pageNumber)).toEqual([80]);
  });

  it("review round 8: a titled note of your own keeps the 8-word rule; a Kindle note without a location is still a book page", () => {
    const lab = (rest: string) => ({ text: `Repeat the control run. ${rest}`, suggestedTitle: "Lab Notes", sourceName: "notes.txt" });
    const short = [{ ...lab(""), text: "Repeat the control run." }];
    expect(dropDuplicates(short, short).fresh).toHaveLength(1);
    expect(dropDuplicates([lab("Use the phosphate buffer.")], [lab("Use the acetate buffer.")]).fresh).toHaveLength(1);
    const pdfNote = clippingsToPages(parseKindleClippings(entry("Field Guide (Ann Reader)", "- Your Note on page 8 | Added on Monday, 3 June 2024 08:15:02", "Check!")));
    expect(pdfNote[0]).toMatchObject({ verbatim: false, sourceBook: "field guide\u0000ann reader" });
    expect(dropDuplicates(pdfNote, pdfNote).fresh).toHaveLength(0);
  });

  it("10,000 highlights from one book with shared wording, with or without locations, are read and checked in well under a second each", () => {
    const many = (withLoc: boolean) =>
      Array.from({ length: 10_000 }, (_, i) =>
        entry(
          "A Long Book (Reader, Ann)",
          withLoc ? at(`${i * 10}-${i * 10 + 4}`) : `- Your Highlight on page ${1 + Math.floor(i / 20)} | Added on Monday, 3 June 2024 08:15:02`,
          `The answer to question ${i} is in the appendix.`,
        ),
      ).join("");
    for (const withLoc of [true, false]) {
      const text = many(withLoc);
      const t0 = performance.now();
      const pages = clippingsToPages(parseKindleClippings(text));
      const t1 = performance.now();
      const { fresh } = dropDuplicates(saved(pages.slice(0, 5_000), "x"), saved(pages, "y"));
      const t2 = performance.now();
      expect(pages).toHaveLength(10_000);
      expect(fresh).toHaveLength(5_000);
      expect(t1 - t0).toBeLessThan(1_000);
      expect(t2 - t1).toBeLessThan(1_000);
    }
  });
});

describe("R scripts and R Markdown (spec 25)", () => {
  it("are read as text files", () => {
    for (const n of ["analysis.R", "analysis.r", "report.Rmd", "slides.qmd"]) expect(fileKind(n, "")).toBe("text");
  });

  it("an R script: comments are text, RStudio section lines are headings, code stays code", () => {
    const script = [
      "# Load the data ----",
      "# Read the survey file and keep complete rows.",
      "df <- read.csv('survey.csv')",
      "df <- na.omit(df)",
      "",
      "## Model ====",
      "#' A linear model of income on age.",
      "fit <- lm(income ~ age, data = df)  # simple fit",
      "summary(fit)",
      "##########",
    ].join("\r\n");
    const r = readRScript(script);
    expect(r.pages.map((p) => p.heading)).toEqual(["Load the data", "Model"]);
    expect(r.pages[0].text).toContain("Read the survey file and keep complete rows.");
    expect(r.pages[0].text).toContain("df <- read.csv('survey.csv')");
    expect(r.pages[1].text).toContain("A linear model of income on age.");
    expect(r.pages[1].text).toContain("fit <- lm(income ~ age, data = df)  # simple fit");
    expect(r.pages.map((p) => p.text).join("\n")).not.toContain("####");
    // Through readTextFile by name: a "#" comment is not a Markdown heading.
    expect(readTextFile("model.R", script).pages.map((p) => p.heading)).toEqual(["Load the data", "Model"]);
  });

  it("R Markdown: front matter gives the title, headings stay headings, and a '#' inside a chunk is a comment", () => {
    const rmd = [
      "---",
      'title: "Week 3: Regression"',
      "output: html_document",
      "---",
      "",
      "# Simple regression {#simple}",
      "",
      "A regression line minimises the squared residuals.",
      "",
      "```{r}",
      "# fit the model",
      "fit <- lm(y ~ x)",
      "```",
      "",
      "## Checking the fit",
      "",
      "- Plot the residuals against the fitted values.",
    ].join("\n");
    const r = readRMarkdown(rmd);
    expect(r.sourceTitle).toBe("Week 3: Regression");
    expect(r.pages.map((p) => p.heading)).toEqual(["Simple regression", "Checking the fit"]);
    expect(r.pages[0].text).toContain("fit the model");
    expect(r.pages[0].text).toContain("fit <- lm(y ~ x)");
    expect(r.pages[0].text).not.toContain("output: html_document");
    expect(r.pages[1].text).toContain("Plot the residuals against the fitted values.");
    expect(readTextFile("week3.qmd", rmd).sourceTitle).toBe("Week 3: Regression");
  });

  it("a line inside a string that spans lines stays code, even when it starts with '#'", () => {
    const script = ['msg <- "first line', "  # keep this line  ", 'last line"', "# A comment after the string.", "print(msg)"].join("\n");
    const text = readRScript(script).pages.map((p) => p.text).join("\n");
    expect(text).toContain("  # keep this line");
    expect(text).toContain('last line"');
    expect(text).toContain("A comment after the string.");
    expect(text).not.toContain("# A comment");
  });

  it("a raw string's lines and a string's blank lines and spaces are kept exactly", () => {
    const script = ['x <- r"(say "hello', "# This is literal text ----", ')"', 'y <- "one', "", "  two  ", 'three"', "# Real section ----", "z <- 1"].join("\n");
    const r = readRScript(script);
    expect(r.pages.map((p) => p.heading)).toEqual([undefined, "Real section"]);
    expect(r.pages[0].text).toContain('x <- r"(say "hello\n# This is literal text ----\n)"');
    expect(r.pages[0].text).toContain('y <- "one\n\n  two  \nthree"');
  });

  it("review round 3: two R sections that differ only in a comparison are both kept", () => {
    const script = [
      "# Positive rows ----",
      "# Keep only rows matching this condition before calculating the mean.",
      "keep <- x > 0",
      "# Negative rows ----",
      "# Keep only rows matching this condition before calculating the mean.",
      "keep <- x < 0",
    ].join("\n");
    const pages = readRScript(script).pages;
    expect(pages).toHaveLength(2);
    expect(dropDuplicates([], pages).fresh).toHaveLength(2);
  });

  it("review round 4: R sections that differ only in an index are both kept, and a heading keeps set notation", () => {
    const script = ["# First ----", "# Run the following example on the measured values.", "x[1]", "# Rest ----", "# Run the following example on the measured values.", "x[-1]"].join("\n");
    const pages = readRScript(script).pages;
    expect(pages).toHaveLength(2);
    expect(dropDuplicates([], pages).fresh).toHaveLength(2);
    const qmd = ["## Union of {1, 2} and {2, 3}", "", "List every element exactly once.", "", "## Done {.unnumbered}", "", "That is all."].join("\n");
    expect(readRMarkdown(qmd).pages.map((p) => p.heading)).toEqual(["Union of {1, 2} and {2, 3}", "Done"]);
  });

  it("review round 5: R sections that differ only in a number's punctuation are both kept; headings keep sets and conditions", () => {
    const script = [
      "# One value ----",
      "# Run the following example and inspect the resulting vector.",
      "c(1.5)",
      "# Two values ----",
      "# Run the following example and inspect the resulting vector.",
      "c(1, 5)",
    ].join("\n");
    const pages = readRScript(script).pages;
    expect(pages).toHaveLength(2);
    expect(dropDuplicates([], pages).fresh).toHaveLength(2);
    expect(dropDuplicates(pages.slice(0, 1), pages.slice(1)).fresh).toHaveLength(1);
    const qmd = [
      "## Support of a Rademacher variable {-1, 1}",
      "Each value has probability one half.",
      "## Event {X = 0}",
      "No successes at all.",
      "## Unnumbered {-}",
      "Text.",
      "## Tagged {#sec-tag .appendix width=\"50%\"}",
      "More text.",
    ].join("\n");
    expect(readRMarkdown(qmd).pages.map((p) => p.heading)).toEqual(["Support of a Rademacher variable {-1, 1}", "Event {X = 0}", "Unnumbered", "Tagged"]);
  });

  it("review round 6: R sections that differ only in spacing inside a string are both kept; the same file again adds nothing", () => {
    const script = [
      "# Single space ----",
      "# Use this value as a fixed width field separator when writing the table.",
      'separator <- " "',
      "# Double space ----",
      "# Use this value as a fixed width field separator when writing the table.",
      'separator <- "  "',
    ].join("\n");
    const pages = readRScript(script).pages;
    expect(pages).toHaveLength(2);
    expect(dropDuplicates([], pages).fresh).toHaveLength(2);
    expect(dropDuplicates(pages, readRScript(script.replace(/\n/g, "\r\n")).pages).fresh).toHaveLength(0);
  });

  it("review round 9: a fence indented four spaces inside a chunk is code, not the chunk's end", () => {
    const qmd = ["## Template", "", "```python", 'doc = """', "    ```", "    indented line", '"""', "```", "", "# Results", "", "The template renders."].join("\n");
    const pages = readRMarkdown(qmd).pages;
    expect(pages.map((p) => p.heading)).toEqual(["Template", "Results"]);
    expect(pages[0].text).toContain('doc = """\n    ```\n    indented line\n"""');
    expect(pages[1].text).toContain("The template renders.");
  });

  it("review round 8: an R file's page keeps trailing spaces inside a multiline string", () => {
    const letter = (gap: string) => ["# Reminder ----", "# Print this reminder to the student before the deadline passes.", `msg <- r"(Dear student,${gap}`, "Your report is due on Friday.)\"", "cat(msg)"].join("\n");
    const one = readRScript(letter(" ")).pages.map((p) => ({ ...p, sourceName: "Reminder.R" }));
    const two = readRScript(letter("  ")).pages.map((p) => ({ ...p, sourceName: "Reminder.R" }));
    expect(one[0].text).not.toBe(two[0].text);
    expect(dropDuplicates(one, two).fresh).toHaveLength(1);
    expect(dropDuplicates(one, one).fresh).toHaveLength(0);
  });

  it("review round 6: a folded, literal or multi-line quoted YAML title names the file", () => {
    const qmd = (front: string) => readRMarkdown(`---\n${front}\nauthor: A. Student\n---\n\n## Priors\n\nPick a prior before the data.`).sourceTitle;
    expect(qmd("title: >-\n  A practical introduction to\n  Bayesian models")).toBe("A practical introduction to Bayesian models");
    expect(qmd("title: |\n  Bayesian models\n  in practice")).toBe("Bayesian models in practice");
    expect(qmd('title: "A practical introduction to\n  Bayesian models"')).toBe("A practical introduction to Bayesian models");
    expect(qmd("title: 'Student''s t test'")).toBe("Student's t test");
    expect(qmd('title: "Say \\"hi\\""')).toBe('Say "hi"');
    expect(qmd("title: Plain title")).toBe("Plain title");
    expect(qmd("title:\n  Next line title")).toBe("Next line title");
    expect(yamlTitle("title:\n  main: Nested\n  sub: Not a title")).toBeUndefined();
    expect(yamlTitle("author: Nobody")).toBeUndefined();
  });

  it("review round 6: a Kindle location beyond any real book is no location, and reading it stays fast", () => {
    const huge = `- Your Highlight on page 3 | Location 1-${"9".repeat(400)} | Added on Monday, 3 June 2024 08:15:02`;
    const wide = "- Your Highlight on page 4 | Location 1-9999999 | Added on Monday, 3 June 2024 08:15:02";
    const file = entry("Dune (Frank Herbert)", huge, "Fear is the mind-killer.") + entry("Dune (Frank Herbert)", wide, "Fear is the little-death.") + entry("Dune (Frank Herbert)", "- Your Highlight on page 5 | Location 5-6 | Added on Monday, 3 June 2024 08:15:02", "I will face my fear.");
    const started = performance.now();
    const clips = parseKindleClippings(file);
    const pages = clippingsToPages(clips);
    expect(clips[0].location).toBeUndefined();
    expect(clips[1].location).toEqual([1, 9_999_999]);
    expect(pages.map((p) => p.text)).toEqual(["Fear is the mind-killer.", "Fear is the little-death.", "I will face my fear."]);
    expect(dropDuplicates([], pages).fresh).toHaveLength(3);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("review round 3: a fenced block that is not R is kept exactly as written", () => {
    const qmd = ["# Shell", "", "```text", "#!/bin/sh", "echo hello", "```", "", "```{r}", "# a comment", "x <- 1", "```"].join("\n");
    const text = readRMarkdown(qmd).pages.map((p) => p.text).join("\n");
    expect(text).toContain("#!/bin/sh\necho hello");
    expect(text).toContain("a comment");
    expect(text).not.toContain("# a comment");
  });

  it("a chunk opened with four backticks closes only on four or more, so a shorter fence inside it is kept", () => {
    const qmd = ["# Strings", "", "````{r}", 'md <- "', "```", 'inside"', "````", "", "After the chunk."].join("\n");
    const text = readRMarkdown(qmd).pages.map((p) => p.text).join("\n");
    expect(text).toContain("```");
    expect(text).toContain('inside"');
    expect(text).toContain("After the chunk.");
    expect(text).not.toContain("````");
    // A line of backticks with another character after them does not close it either.
    const mixed = ["````{r}", 'md <- "', "````~", 'inside"', "````", "", "After."].join("\n");
    const t2 = readRMarkdown(mixed).pages.map((p) => p.text).join("\n");
    expect(t2).toContain("````~");
    expect(t2).toContain('inside"');
  });
});

describe("Kindle and R import: review round 10 (spec 25)", () => {
  const meta = (kind: string, page: number, loc: string) => `- Your ${kind} on page ${page} | Location ${loc} | Added on Monday, 3 June 2024 08:15:02`;
  const book = "Dune (Frank Herbert)";

  it("the same words at an overlapping location on two printed pages are two clippings, in one import or two", () => {
    const notes = entry(book, meta("Note", 12, "345"), "Review this") + entry(book, meta("Note", 13, "345"), "Review this");
    const pages = clippingsToPages(parseKindleClippings(notes));
    expect(pages.map((p) => [p.text, p.pageNumber])).toEqual([["Review this", 12], ["Review this", 13]]);
    expect(dropDuplicates([], pages).fresh).toHaveLength(2);
    const highlights = entry(book, meta("Highlight", 12, "345-346"), "Fear is the mind-killer.") + entry(book, meta("Highlight", 13, "345-346"), "Fear is the mind-killer.");
    expect(clippingsToPages(parseKindleClippings(highlights)).map((p) => p.pageNumber)).toEqual([12, 13]);
    // In two imports: page 13 is new next to the saved page 12, and page 12 again is a duplicate.
    const [twelve, thirteen] = pages;
    expect(dropDuplicates([twelve], [thirteen]).fresh).toHaveLength(1);
    expect(dropDuplicates([twelve], [twelve]).duplicates).toBe(1);
    // On the same page, the same highlight made longer is still one clipping.
    const extended = entry(book, meta("Highlight", 12, "345-346"), "Fear is the mind-killer.") + entry(book, meta("Highlight", 12, "345-350"), "Fear is the mind-killer. Fear is the little-death.");
    expect(clippingsToPages(parseKindleClippings(extended)).map((p) => p.text)).toEqual(["Fear is the mind-killer. Fear is the little-death."]);
    // On another page, the longer one does not swallow it.
    const elsewhere = entry(book, meta("Highlight", 12, "345-346"), "Fear is the mind-killer.") + entry(book, meta("Highlight", 13, "345-350"), "Fear is the mind-killer. Fear is the little-death.");
    expect(clippingsToPages(parseKindleClippings(elsewhere))).toHaveLength(2);
  });

  it("empty front matter closes at once, so a later thematic break does not swallow a section", () => {
    const qmd = ["---", "---", "", "# Methods", "", "We sampled 40 plots.", "", "---", "", "# Results", "", "Yield rose."].join("\n");
    const r = readRMarkdown(qmd);
    const text = r.pages.map((p) => `${p.heading ?? ""} ${p.text}`).join("\n");
    expect(text).toContain("Methods");
    expect(text).toContain("We sampled 40 plots.");
    expect(text).toContain("Results");
    // Front matter with a title still closes on its own delimiter.
    expect(readRMarkdown(["---", "title: Field Study", "---", "", "# Methods", "", "We sampled."].join("\n")).sourceTitle).toBe("Field Study");
  });
});

describe("Kindle and R import: review round 11 (spec 25)", () => {
  it("two Quarto files of one name with different titles are two groups on Sort", () => {
    const a = readRMarkdown(["---", "title: Bayesian Inference", "---", "", "# Priors", "", "A prior encodes belief before data."].join("\n"));
    const b = readRMarkdown(["---", "title: Regression Diagnostics", "---", "", "# Residuals", "", "Residuals show what the model missed."].join("\n"));
    const pages = [
      ...a.pages.map((p, i) => ({ id: `a${i}`, text: p.text, heading: p.heading, kind: "doc" as const, sourceName: "index.qmd", sourceIndex: i, sourceTitle: a.sourceTitle })),
      ...b.pages.map((p, i) => ({ id: `b${i}`, text: p.text, heading: p.heading, kind: "doc" as const, sourceName: "index.qmd", sourceIndex: i, sourceTitle: b.sourceTitle })),
    ];
    const groups = groupPages(pages);
    expect(groups.map((g) => g.title).sort()).toEqual(["Bayesian Inference", "Regression Diagnostics"]);
  });

  it("a note follows the highlight on its own printed page", () => {
    const meta = (kind: string, page: number) => `- Your ${kind} on page ${page} | Location 345 | Added on Monday, 3 June 2024 08:15:02`;
    const file = entry("Dune (Frank Herbert)", meta("Highlight", 12), "Fear is the mind-killer.") + entry("Dune (Frank Herbert)", meta("Highlight", 13), "Fear is the mind-killer.") + entry("Dune (Frank Herbert)", meta("Note", 13), "Litany.");
    expect(clippingsToPages(parseKindleClippings(file)).map((p) => [p.text, p.pageNumber])).toEqual([
      ["Fear is the mind-killer.", 12],
      ["Fear is the mind-killer.", 13],
      ["Litany.", 13],
    ]);
  });
});

describe("Kindle import: review round 12 (spec 25)", () => {
  const meta = (kind: string, page: number, loc?: string) => `- Your ${kind} on page ${page}${loc ? ` | Location ${loc}` : ""} | Added on Monday, 3 June 2024 08:15:02`;
  const book = "Dune (Frank Herbert)";

  it("one selection over two earlier highlights keeps only the selection", () => {
    const file =
      entry(book, meta("Highlight", 12, "345-348"), "Fear is the mind-killer.") +
      entry(book, meta("Highlight", 12, "351-355"), "I will face my fear.") +
      entry(book, meta("Highlight", 12, "345-355"), "Fear is the mind-killer. Fear is the little-death. I will face my fear.");
    expect(clippingsToPages(parseKindleClippings(file)).map((p) => p.text)).toEqual(["Fear is the mind-killer. Fear is the little-death. I will face my fear."]);
  });

  it("a PDF note (no locations) follows the first highlight on its printed page", () => {
    const file = entry(book, meta("Highlight", 12), "Fear is the mind-killer.") + entry(book, meta("Note", 12), "Litany.") + entry(book, meta("Highlight", 13), "I will face my fear.");
    expect(clippingsToPages(parseKindleClippings(file)).map((p) => p.text)).toEqual(["Fear is the mind-killer.", "Litany.", "I will face my fear."]);
  });

  it("books whose titles differ only by ++ or # are two groups on Sort", () => {
    const file = entry("C: The Complete Reference (Schildt, Herbert)", meta("Highlight", 3, "10-11"), "Pointers hold addresses.") + entry("C++: The Complete Reference (Schildt, Herbert)", meta("Highlight", 3, "10-11"), "Classes bundle data and code.");
    const pages = clippingsToPages(parseKindleClippings(file)).map((p, i) => ({ id: `k${i}`, ...p }));
    expect(groupPages(pages).map((g) => g.title).sort()).toEqual(["C++: The Complete Reference", "C: The Complete Reference"]);
  });
});

describe("Kindle and R import: review round 13 (spec 25)", () => {
  it("in a Quarto file, the same instructions under two headings are two pages, and importing again adds neither", () => {
    const qmd = ["# Logistic regression", "", "Run this model and record the estimate and standard error in your worksheet.", "", "# Poisson regression", "", "Run this model and record the estimate and standard error in your worksheet."].join("\n");
    const r = readRMarkdown(qmd);
    const pages = r.pages.map((p, i) => ({ text: p.text, heading: p.heading, sourceName: "regression.qmd", sourceIndex: i }));
    expect(pages.map((p) => p.heading)).toEqual(["Logistic regression", "Poisson regression"]);
    const first = dropDuplicates([], pages);
    expect(first.fresh).toHaveLength(2);
    expect(dropDuplicates(first.fresh, pages).duplicates).toBe(2);
  });

  it("a note with a ten-'=' line keeps the blank lines around it", () => {
    const body = "Check calibration before the first run.\r\n\r\n==========\r\n\r\nRecord the baseline again after lunch.";
    const file = entry("Lab Manual (Ann Reader)", "- Your Note on page 4 | Location 50 | Added on Monday, 3 June 2024 08:15:02", body) + entry("Lab Manual (Ann Reader)", "- Your Highlight on page 5 | Location 60-61 | Added on Monday, 3 June 2024 08:16:02", "Calibrate daily.");
    expect(parseKindleClippings(file).map((c) => c.text)).toEqual(["Check calibration before the first run.\n\n==========\n\nRecord the baseline again after lunch.", "Calibrate daily."]);
  });

  it("a Quarto heading ending in C# keeps its #, and closing hashes after a space go", () => {
    const qmd = ["## Calling C#", "", "This example uses C# APIs.", "", "## Results ##", "", "Done."].join("\n");
    expect(readRMarkdown(qmd).pages.map((p) => p.heading)).toEqual(["Calling C#", "Results"]);
  });
});

describe("Kindle and R import: review round 14 (spec 25)", () => {
  it("the same exercise under two chapters of one Quarto file is two pages; importing again adds neither", () => {
    const step = "Run this model and record the estimate and standard error in your worksheet.";
    const qmd = ["# Logistic regression", "", "## Exercise", "", step, "", "# Poisson regression", "", "## Exercise", "", step].join("\n");
    const pages = readRMarkdown(qmd).pages.map((p, i) => ({ text: p.text, heading: p.heading, sourceName: "regression.qmd", sourceIndex: i }));
    expect(pages.map((p) => p.heading)).toEqual(["Exercise", "Exercise"]);
    const first = dropDuplicates([], pages);
    expect(first.fresh).toHaveLength(2);
    const again = dropDuplicates(first.fresh, pages);
    expect(again.fresh).toHaveLength(0);
    expect(again.duplicates).toBe(2);
  });

  it("markup that mentions a limit is kept; only Kindle's own notice on a highlight is left out", () => {
    const at = (loc: string) => `- Your Highlight on page 8 | Location ${loc} | Added on Monday, 3 June 2024 08:15:02`;
    const note = "- Your Note on page 8 | Location 92 | Added on Monday, 3 June 2024 08:15:02";
    const file =
      entry("XML Basics (Ann Reader)", at("90-90"), '<limit value="100"/>') +
      entry("XML Basics (Ann Reader)", note, "<limit>") +
      entry("XML Basics (Ann Reader)", at("95-95"), "<You have reached the clipping limit for this item>");
    expect(clippingsToPages(parseKindleClippings(file)).map((p) => p.text)).toEqual(['<limit value="100"/>', "<limit>"]);
  });
});

describe("Kindle and R import: review round 15 (spec 25)", () => {
  it("an R script with a new section added imports only the new section, short sections too", () => {
    const before = ["# Load data ----", 'x <- read.csv("data.csv")'].join("\n");
    const after = [before, "", "# Inspect data ----", "head(x)"].join("\n");
    const pagesOf = (src: string) => readRScript(src).pages.map((p, i) => ({ text: p.text, heading: p.heading, sourceName: "analysis.R", sourceIndex: i }));
    const first = dropDuplicates([], pagesOf(before));
    expect(first.fresh.map((p) => p.heading)).toEqual(["Load data"]);
    const again = dropDuplicates(first.fresh, pagesOf(after));
    expect(again.fresh.map((p) => p.heading)).toEqual(["Inspect data"]);
    expect(again.duplicates).toBe(1);
    // Another script with the same short setup keeps its own.
    const other = pagesOf(before).map((p) => ({ ...p, sourceName: "model.R" }));
    expect(dropDuplicates(first.fresh, other).fresh).toHaveLength(1);
  });

  it("a highlight that is an instruction in angle brackets is kept; Kindle's notice is not", () => {
    const at = (loc: string) => `- Your Highlight on page 8 | Location ${loc} | Added on Monday, 3 June 2024 08:15:02`;
    const file =
      entry("Lab Manual (Ann Reader)", at("90-90"), "<Enter the pressure limit in kPa>") +
      entry("Lab Manual (Ann Reader)", at("95-95"), "<You have reached the clipping limit for this item>") +
      entry("Manual de laboratorio (Ana Lectora)", at("96-96"), "<Has alcanzado el límite de recortes para este artículo>");
    expect(clippingsToPages(parseKindleClippings(file)).map((p) => p.text)).toEqual(["<Enter the pressure limit in kPa>"]);
  });
});

describe("Kindle and R import: review round 16 (spec 25)", () => {
  it("a sentence in angle brackets about a limit being reached is kept; only Kindle's notice to you is left out", () => {
    const at = (loc: string) => `- Your Highlight on page 8 | Location ${loc} | Added on Monday, 3 June 2024 08:15:02`;
    const file =
      entry("Lab Manual (Ann Reader)", at("90-90"), "<When the pressure limit is reached, close the valve>") +
      entry("Lab Manual (Ann Reader)", at("95-95"), "<You have reached the clipping limit for this item>");
    expect(clippingsToPages(parseKindleClippings(file)).map((p) => p.text)).toEqual(["<When the pressure limit is reached, close the valve>"]);
  });

  it("changing only sentence punctuation in a prose note adds nothing; in a note with code symbols, any edit is kept", () => {
    const md = (text: string) => [{ text, sourceName: "sampling.md", sourceIndex: 0 }];
    const saved = dropDuplicates([], md("Always record the observed temperature and humidity before leaving the station!")).fresh;
    expect(dropDuplicates(saved, md("Always record the observed temperature and humidity before leaving the station.")).fresh).toHaveLength(0);
    const code = dropDuplicates([], md("Keep the rows where x > 0, then count them with nrow(df) before you plot.")).fresh;
    // Round 18: an edit is never lost; an extra page can be seen and deleted.
    expect(dropDuplicates(code, md("Keep the rows where x > 0; then count them with nrow(df) before you plot!")).fresh).toHaveLength(1);
    expect(dropDuplicates(code, md("Keep the rows where x > 0, then count them with nrow(df) before you plot.")).fresh).toHaveLength(0);
    // What the symbols say still counts.
    expect(dropDuplicates(code, md("Keep the rows where x < 0, then count them with nrow(df) before you plot.")).fresh).toHaveLength(1);
  });
});

describe("Kindle and R import: review round 17 (spec 25)", () => {
  const md = (text: string) => [{ text, sourceName: "notes.txt", sourceIndex: 0 }];
  it("punctuation inside a string in code counts; a sentence's closing punctuation before a quote does not", () => {
    const saved = dropDuplicates([], md('Use `paste("Hello! world", name)` to print the greeting before starting the survey.')).fresh;
    expect(dropDuplicates(saved, md('Use `paste("Hello. world", name)` to print the greeting before starting the survey.')).fresh).toHaveLength(1);
    const call = dropDuplicates([], md('Call paste("Hello! world", name) to print the greeting before starting the survey.')).fresh;
    expect(dropDuplicates(call, md('Call paste("Hello. world", name) to print the greeting before starting the survey.')).fresh).toHaveLength(1);
    const quote = dropDuplicates([], md("“We should check the pressure before opening that valve!”")).fresh;
    expect(dropDuplicates(quote, md("“We should check the pressure before opening that valve.”")).fresh).toHaveLength(0);
    const straight = dropDuplicates([], md('"We should check the pressure before opening that valve!"')).fresh;
    expect(dropDuplicates(straight, md('"We should check the pressure before opening that valve."')).fresh).toHaveLength(0);
    // "!" as an operator still counts.
    const not = dropDuplicates([], md("Keep the rows where !is.na(x) holds, then count them before you plot.")).fresh;
    expect(dropDuplicates(not, md("Keep the rows where is.na(x) holds, then count them before you plot.")).fresh).toHaveLength(1);
  });

  it("a fenced block indented under a list item in a Quarto file is one block of code", () => {
    const qmd = ["# Cleaning", "", "1. Drop incomplete rows.", "", "    ```python", "    # Keep complete rows", "    values = [1, 2]", "    ```", "", "2. Plot the rest."].join("\n");
    const pages = readRMarkdown(qmd).pages;
    expect(pages.map((p) => p.heading)).toEqual(["Cleaning"]);
    expect(pages[0].text).toBe("Drop incomplete rows.\n# Keep complete rows\nvalues = [1, 2]\nPlot the rest.");
  });
});

describe("Kindle and R import: review round 18 (spec 25)", () => {
  const md = (text: string) => [{ text, sourceName: "notes.md", sourceIndex: 0 }];
  it("a row selection and a column selection are two pages", () => {
    const saved = dropDuplicates([], md("Use df[1,] to inspect the result before writing the summary for class.")).fresh;
    expect(dropDuplicates(saved, md("Use df[1] to inspect the result before writing the summary for class.")).fresh).toHaveLength(1);
  });

  it("a fence right after a list marker opens a chunk, and the list goes on after it", () => {
    const qmd = ["# Steps", "", "1. ```{r}", "   # Prepare the example", "   x <- 1", "   ```", "2. Verify the value printed in the console."].join("\n");
    const pages = readRMarkdown(qmd).pages;
    expect(pages.map((p) => p.heading)).toEqual(["Steps"]);
    expect(pages[0].text).toBe("Prepare the example\nx <- 1\nVerify the value printed in the console.");
  });
});

describe("Kindle and R import: review round 19 (spec 25)", () => {
  const md = (text: string) => [{ text, sourceName: "calibration.md", sourceIndex: 0 }];
  it("an edit from 5 to .5 is a new page", () => {
    const saved = dropDuplicates([], md("Set the calibration offset to 5 volts before starting the next measurement.")).fresh;
    expect(dropDuplicates(saved, md("Set the calibration offset to .5 volts before starting the next measurement.")).fresh).toHaveLength(1);
  });

  it("a space added inside a string in a Kindle note is a new page", () => {
    const note = (text: string) => clippingsToPages(parseKindleClippings(entry("R for Data Science (Hadley Wickham)", "- Your Note on page 8 | Location 90 | Added on Monday, 3 June 2024", text)));
    const saved = dropDuplicates([], note('Use paste0(" ", name) here.')).fresh;
    expect(saved).toHaveLength(1);
    expect(dropDuplicates(saved, note('Use paste0("  ", name) here.')).fresh).toHaveLength(1);
    expect(dropDuplicates(saved, note('Use paste0(" ", name) here.')).fresh).toHaveLength(0);
  });

  it("a line of text that shows inline R in triple backticks is text, and the next heading still starts a page", () => {
    const qmd = ["# Inline code", "", "``` `r mean(x)` ``` shows the syntax for an inline calculation.", "", "## Practice", "", "Compute the mean of the sample."].join("\n");
    const pages = readRMarkdown(qmd).pages;
    expect(pages.map((p) => p.heading)).toEqual(["Inline code", "Practice"]);
    expect(pages[0].text).toBe("``` `r mean(x)` ``` shows the syntax for an inline calculation.");
  });

  it("spaces after a string that spans lines are not part of the page", () => {
    const pagesOf = (src: string) => readRScript(src).pages.map((p, i) => ({ text: p.text, heading: p.heading, sourceName: "query.R", sourceIndex: i }));
    const before = ["# Query ----", 'sql <- "SELECT *', 'FROM measurements"  '].join("\n");
    const after = ["# Query ----", 'sql <- "SELECT *', 'FROM measurements"'].join("\n");
    expect(readRScript(before).pages[0].text).toBe('sql <- "SELECT *\nFROM measurements"');
    expect(dropDuplicates(dropDuplicates([], pagesOf(before)).fresh, pagesOf(after)).fresh).toHaveLength(0);
    // Spaces inside the string are still kept.
    expect(readRScript(["x <- 'a  ", "b'"].join("\n")).pages[0].text).toBe("x <- 'a  \nb'");
  });
});

describe("Kindle and R import: review round 20 (spec 25)", () => {
  it("a Kindle file that holds a note and its edit (a space added inside a string) keeps both", () => {
    const at = "- Your Note on page 8 | Location 90 | Added on Monday, 3 June 2024";
    const book = "R for Data Science (Hadley Wickham)";
    const first = clippingsToPages(parseKindleClippings(entry(book, at, 'Use paste0(" ", name) here.')));
    const saved = dropDuplicates([], first).fresh;
    const both = clippingsToPages(parseKindleClippings(entry(book, at, 'Use paste0(" ", name) here.') + entry(book, at, 'Use paste0("  ", name) here.')));
    expect(both).toHaveLength(2);
    expect(dropDuplicates(saved, both).fresh.map((p) => p.text)).toEqual(['Use paste0("  ", name) here.']);
  });

  it("removing a minus sign (U+2212) from a number is a new page", () => {
    const md = (text: string) => [{ text, sourceName: "calibration.md", sourceIndex: 0 }];
    const saved = dropDuplicates([], md("Set the calibration offset to \u22125 volts before starting the next measurement.")).fresh;
    expect(dropDuplicates(saved, md("Set the calibration offset to 5 volts before starting the next measurement.")).fresh).toHaveLength(1);
  });

  it("a fence after a list marker and a tab closes on a tab-indented fence, and the next section is its own page", () => {
    const qmd = ["# Setup", "", "1.\t```{r}", "\tx <- 1", "\t```", "", "## Results", "", "Record the value of x."].join("\n");
    const pages = readRMarkdown(qmd).pages;
    expect(pages.map((p) => p.heading)).toEqual(["Setup", "Results"]);
    expect(pages[0].text).toBe("x <- 1");
    expect(pages[1].text).toBe("Record the value of x.");
    // A tab inside a kept block's code stays a tab.
    const py = readRMarkdown(["```python", "def f():", "\treturn 1", "```"].join("\n")).pages;
    expect(py[0].text).toBe("def f():\n\treturn 1");
  });
});
