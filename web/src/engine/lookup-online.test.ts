import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { crossrefSearch, isBusy, keepFound, keptId, lookupWords, openLibrarySearch, plain, readCrossref, readOpenLibrary, readTitles, readWikipedia, wikipediaPages, wikipediaSearch, wikipediaTitles } from "./lookup-online";
import { normalizeLibrary, type RawLibrary } from "./library";
import { applyStudyRows, MORE_MAX, type StudyRow } from "./study";

const fx = JSON.parse(readFileSync(resolve(__dirname, "../../../shared/fixtures/study-cases.json"), "utf8")) as { now: string; before: RawLibrary; rows: StudyRow[] };
const now = new Date(fx.now);
const lib = applyStudyRows(normalizeLibrary(fx.before, now), fx.rows, now);
const lesson = (id: string) => lib.lessons.find((l) => l.id === id)!;
const project = (id: string) => lib.projects.find((p) => p.id === id)!;

// Answers recorded from the three services on 2026-12-26, cut to what the app asks for.
const WIKIPEDIA = {
  batchcomplete: "",
  query: {
    pages: {
      "19694": { pageid: 19694, ns: 0, title: "Mercury (planet)", index: 2, extract: "Mercury is the first planet from the Sun and the smallest in the Solar System. It is a rocky planet with a trace atmosphere.", fullurl: "https://en.wikipedia.org/wiki/Mercury_(planet)", canonicalurl: "https://en.wikipedia.org/wiki/Mercury_(planet)" },
      "19007": { pageid: 19007, ns: 0, title: "Mercury", index: 1, extract: "Mercury most commonly refers to:", fullurl: "https://en.wikipedia.org/wiki/Mercury", canonicalurl: "https://en.wikipedia.org/wiki/Mercury", pageprops: { disambiguation: "" } },
      "18617142": { pageid: 18617142, ns: 0, title: "Mercury (element)", index: 3, extract: "Mercury is a chemical element; it has symbol Hg (from Latin hydrargyrum) and atomic number 80.", fullurl: "https://en.wikipedia.org/wiki/Mercury_(element)", canonicalurl: "https://en.wikipedia.org/wiki/Mercury_(element)" },
    },
  },
};
const BUSY = { error: { code: "cirrussearch-too-busy-error", info: "Search is currently too busy. Please try again later." }, servedby: "mw-api-ext" };
const TITLES = ["Freedom of speech", ["Freedom of speech", "Freedom of speech in the United States"], ["", ""], ["https://en.wikipedia.org/wiki/Freedom_of_speech", "https://en.wikipedia.org/wiki/Freedom_of_speech_in_the_United_States"]];
const BOOKS = {
  numFound: 2,
  docs: [
    { author_name: ["John Stuart Mill"], first_publish_year: 1859, key: "/works/OL1068091W", title: "On Liberty" },
    { author_name: ["Isaiah Berlin"], first_publish_year: 1969, key: "/works/OL930402W", title: "Four Essays on Liberty" },
  ],
};
const RESEARCH = {
  status: "ok",
  message: {
    items: [
      { DOI: "10.1037/e520602012-354", type: "dataset", title: ["Covert Retrieval Practice Benefits Retention as Much as Overt Retrieval Practice"], author: [{ given: "Megan A.", family: "Smith" }, { given: "Henry L.", family: "Roediger" }], issued: { "date-parts": [[2011]] } },
      { DOI: "10.29085/9781856049313.005", type: "book-chapter", title: ["Approaches to fiction retrieval research: from theory to\n\t\t\t\t\t\tpractice?"], author: [{ given: "Anat", family: "Vernitski" }, { given: "Pauline", family: "Rafferty" }], issued: { "date-parts": [[null]] } },
      {
        DOI: "10.31234/osf.io/abc_v1",
        type: "posted-content",
        title: ["Holistic retrieval of <i>episodic</i> memory"],
        author: [{ given: "Jian", family: "Ye" }, { given: "Elkan", family: "Akyurek" }, { given: "Mark", family: "Nieuwenstein" }],
        issued: { "date-parts": [[2026, 3, 5]] },
        abstract: "<jats:title>Abstract</jats:title><jats:p>Imagining an event that comprises several elements (e.g., an object, person &amp; location) produces a memory in which they are bound.</jats:p>",
      },
    ],
  },
};

describe("what Look It Up asks (spec 54.7)", () => {
  it("starts from the theme's concept, with a book's author or a course's subject", () => {
    expect(lookupWords(lesson("st111111112222-0"), lib.cards, project("liberty"))).toBe("Silencing an opinion John Stuart Mill");
    const econ = { ...project("econ"), category: "Economics & Business" };
    expect(lookupWords(lesson("stbbbbbbbb2222-0"), lib.cards, econ)).toBe("Elasticity Economics");
    // A category named after a folder of the learner's own is not sent anywhere.
    expect(lookupWords(lesson("stbbbbbbbb2222-0"), lib.cards, { ...project("econ"), category: "My Fall Notes" })).toBe("Elasticity");
    // A theme whose questions name no concept is looked up by its title.
    expect(lookupWords(lesson("stbbbbbbbb2222-0"), [], econ)).toBe("Buyers Who Can Leave Economics");
    // An author already in it is not repeated.
    expect(lookupWords({ id: "x", title: "Friedrich Nietzsche on Pity" }, [], project("morals"))).toBe("Friedrich Nietzsche on Pity");
  });

  it("sends the search words and nothing about the learner", () => {
    const q = "Losing the truth & error?";
    for (const [url, host, key] of [
      [wikipediaSearch(q), "en.wikipedia.org", "gsrsearch"],
      [wikipediaTitles(q), "en.wikipedia.org", "search"],
      [openLibrarySearch(q), "openlibrary.org", "q"],
      [crossrefSearch(q), "api.crossref.org", "query"],
    ] as const) {
      const u = new URL(url);
      expect([u.protocol, u.host, u.searchParams.get(key)]).toEqual(["https:", host, q]);
      // No contact address, account or key: Crossref would take one as `mailto`.
      expect([...u.searchParams.keys()].filter((k) => /mail|user|key|token|account|^id$/i.test(k))).toEqual([]);
    }
    expect(new URL(wikipediaPages(["A", "B|C"])).searchParams.get("titles")).toBe("A|B|C");
  });
});

describe("what it reads in the answers (spec 54.7)", () => {
  it("Wikipedia: best match first, without pages that only list meanings", () => {
    expect(readWikipedia(WIKIPEDIA).map((f) => [f.title, f.source, f.url])).toEqual([
      ["Mercury (planet)", "Wikipedia", "https://en.wikipedia.org/wiki/Mercury_(planet)"],
      ["Mercury (element)", "Wikipedia", "https://en.wikipedia.org/wiki/Mercury_(element)"],
    ]);
    // The same page without its mark is still known by its words.
    const page = { ...WIKIPEDIA.query.pages["19007"], pageprops: undefined };
    expect(readWikipedia({ query: { pages: { "19007": { ...page } } } })).toEqual([]);
  });

  it("Wikipedia: tells a busy search, which comes with status 200, from an empty one", () => {
    expect([isBusy(BUSY), isBusy(WIKIPEDIA), isBusy({ batchcomplete: "" })]).toEqual([true, false, false]);
    expect(readWikipedia({ batchcomplete: "" })).toEqual([]);
    expect(readTitles(TITLES)).toEqual(["Freedom of speech", "Freedom of speech in the United States"]);
    expect(readTitles(["Nothing", [], [], []])).toEqual([]);
  });

  it("Open Library: a book by its author and year, linked to its page", () => {
    expect(readOpenLibrary(BOOKS)[0]).toEqual({ title: "On Liberty", text: "By John Stuart Mill, first published in 1859.", url: "https://openlibrary.org/works/OL1068091W", source: "Open Library" });
    const docs = [
      { key: "/works/OL1W", title: "Three Hands", author_name: ["A One", "B Two", "C Three"] },
      { key: "/works/OL2W", title: "Year Only", first_publish_year: 1901 },
      { key: "/works/OL3W", title: "Nobody" },
      { key: "javascript:alert(1)", title: "Bad Key", author_name: ["X"] },
    ];
    expect(readOpenLibrary({ docs }).map((f) => [f.title, f.text])).toEqual([
      ["Three Hands", "By A One and others."],
      ["Year Only", "First published in 1901."],
    ]);
  });

  it("Open Library: leaves out books that only hold the words deep inside, and the set's own book", () => {
    // What it really answered for these words on 2026-12-26.
    const q = "Silencing an opinion John Stuart Mill";
    const deep = { docs: [{ key: "/works/OL1W", title: "The Conspirators Hierarchy", author_name: ["John Coleman"], first_publish_year: 1992 }, { key: "/works/OL2W", title: "Prayer and action", author_name: ["Ernest Edward Holmes"], first_publish_year: 1911 }] };
    expect(readOpenLibrary(deep, q)).toEqual([]);
    expect(readOpenLibrary(BOOKS, "John Stuart Mill", "On Liberty")).toEqual([]);
    expect(readOpenLibrary(BOOKS, "liberty", "on liberty").map((f) => f.title)).toEqual(["Four Essays on Liberty"]);
    const ressentiment = { docs: [{ key: "/works/OL3W", title: "Nietzsche's Psychology of Ressentiment", author_name: ["Guy Elgat"], first_publish_year: 2017 }] };
    expect(readOpenLibrary(ressentiment, "Resentment Friedrich Nietzsche")).toHaveLength(1);
  });

  it("Crossref: who, when and what, with the tags taken out", () => {
    const found = readCrossref(RESEARCH);
    expect(found.map((f) => f.title)).toEqual(["Covert Retrieval Practice Benefits Retention as Much as Overt Retrieval Practice", "Approaches to fiction retrieval research: from theory to practice?", "Holistic retrieval of episodic memory"]);
    expect(found.map((f) => f.text)).toEqual([
      "Megan A. Smith and Henry L. Roediger, 2011.",
      "Anat Vernitski and Pauline Rafferty.",
      "Jian Ye and others, 2026. Imagining an event that comprises several elements (e.g., an object, person & location) produces a memory in which they are bound.",
    ]);
    expect(found[0].url).toBe("https://doi.org/10.1037/e520602012-354");
    // The same paper as several records is shown once; parts and issues are not something to read.
    const again = { ...RESEARCH.message.items[0], DOI: "10.1037/other" };
    const part = { ...RESEARCH.message.items[1], type: "component" };
    expect(readCrossref({ message: { items: [{ DOI: "10.1/m", title: ["John Stuart Mill:"], issued: { "date-parts": [[2020]] } }] } })[0]).toMatchObject({ title: "John Stuart Mill", text: "2020." });
    expect(readCrossref({ message: { items: [RESEARCH.message.items[0], again, part] } })).toHaveLength(1);
  });

  it("cuts a long text at the end of a sentence, and never breaks on an answer of another shape", () => {
    const long = { message: { items: [{ DOI: "10.1/x", title: ["Long"], abstract: `${"A full sentence about memory. ".repeat(60)}` }] } };
    const text = readCrossref(long)[0].text;
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text.endsWith("memory.")).toBe(true);
    for (const odd of [null, undefined, "", 3, [], {}, { query: [] }, { docs: "x" }, { message: { items: [null, 1, {}] } }]) {
      expect([readWikipedia(odd), readOpenLibrary(odd), readCrossref(odd), readTitles(odd)]).toEqual([[], [], [], []]);
    }
    expect(plain("5 &lt; 6 &#8212; x &unknown; a < b")).toBe("5 < 6 \u2014 x &unknown; a < b");
  });
});

describe("Add (spec 54.7)", () => {
  const found = (n: number) => ({ title: `Item ${n}`, text: "Looked up.", url: `https://en.wikipedia.org/wiki/${n}`, source: "Wikipedia" });

  it("keeps one per address, under an id that every device gives it, and counts it", () => {
    const id = "st111111112222-0";
    const had = lesson(id).more!.length;
    const once = keepFound(lib, id, found(1), now);
    const more = once.lessons.find((l) => l.id === id)!.more!;
    expect(more).toHaveLength(had + 1);
    expect(more.at(-1)).toEqual({ id: keptId(found(1).url), ...found(1), at: now.toISOString() });
    expect(keptId(found(1).url)).toMatch(/^lk-[a-z0-9]{8,14}$/);
    expect(keptId(found(1).url)).not.toBe(keptId(found(2).url));
    expect(once.events.at(-1)).toMatchObject({ name: "more_added", props: { source: "user", count: 1 } });
    expect(keepFound(once, id, { ...found(1), title: "Again" }, now)).toBe(once);
    expect(keepFound(lib, "gone", found(1), now)).toBe(lib);
  });

  it("keeps eight at most, the newest", () => {
    const id = "st111111112222-1";
    const full = Array.from({ length: 10 }, (_, i) => i).reduce((l, n) => keepFound(l, id, found(n), new Date(now.getTime() + n * 1000)), lib);
    expect(full.lessons.find((l) => l.id === id)!.more!.map((m) => m.title)).toEqual(Array.from({ length: MORE_MAX }, (_, i) => `Item ${i + 2}`));
  });
});
