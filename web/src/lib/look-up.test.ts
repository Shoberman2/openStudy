import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { books, explained, lookUpOnline, type GroupAnswer, type LookupGroup } from "./look-up";

// The three services as they answered on 2026-12-26 (engine/lookup-online.test.ts reads the answers themselves).
const page = (title: string, index: number) => ({ title, index, extract: `${title} is an idea.`, canonicalurl: `https://en.wikipedia.org/wiki/${title}` });
const PAGES = { query: { pages: { a: page("Silence", 1), b: page("Speech", 2) } } };
const BUSY = { error: { code: "cirrussearch-too-busy-error" } };
const TITLES = ["q", ["Speech"], [""], ["https://en.wikipedia.org/wiki/Speech"]];
const BOOKS = { docs: [{ key: "/works/OL1W", title: "On Liberty", author_name: ["John Stuart Mill"], first_publish_year: 1859 }] };

const kind = (url: string) => (url.includes("opensearch") ? "titles" : url.includes("titles=") ? "pages" : url.includes("wikipedia") ? "search" : url.includes("openlibrary") ? "books" : "research");
const asked: string[] = [];
beforeEach(() => void asked.splice(0));
afterEach(() => vi.unstubAllGlobals());

describe("Wikipedia when its search is busy (spec 54.7)", () => {
  const wiki = (answers: Record<string, unknown[]>) => {
    const waits: number[] = [];
    const run = explained(
      "q",
      async (url) => {
        asked.push(kind(url));
        return answers[kind(url)].shift();
      },
      async (ms) => void waits.push(ms),
    );
    return run.then((r) => ({ titles: r?.map((f) => f.title) ?? null, asked: [...asked], waits: waits.length }));
  };

  it("asks once when it answers", async () => {
    expect(await wiki({ search: [PAGES] })).toEqual({ titles: ["Silence", "Speech"], asked: ["search"], waits: 0 });
  });
  it("takes the titles from the lighter search, then reads those pages", async () => {
    expect(await wiki({ search: [BUSY], titles: [TITLES], pages: [PAGES] })).toEqual({ titles: ["Silence", "Speech"], asked: ["search", "titles", "pages"], waits: 0 });
  });
  it("tries once more when the lighter search knows no title", async () => {
    expect(await wiki({ search: [BUSY, PAGES], titles: [["q", [], [], []]] })).toEqual({ titles: ["Silence", "Speech"], asked: ["search", "titles", "search"], waits: 1 });
  });
  it("then says it is not answering", async () => {
    expect((await wiki({ search: [BUSY, BUSY], titles: [BUSY] })).titles).toBeNull();
  });
});

describe("books when the words together name none (spec 54.7)", () => {
  const deep = { docs: [{ key: "/works/OL9W", title: "The Conspirators Hierarchy", author_name: ["John Coleman"] }] };
  const run = async (q: string, set: { title?: string; author?: string }, ...answers: unknown[]) => {
    const words: (string | null)[] = [];
    const found = await books(
      q,
      async (url) => {
        words.push(new URL(url).searchParams.get("q"));
        return answers.shift();
      },
      set,
    );
    return { titles: found!.map((f) => f.title), words };
  };
  const mill = { title: "Utilitarianism", author: "John Stuart Mill" };

  it("shows the author's others, asked for by the name already in the field", async () => {
    expect(await run("Silencing an opinion John Stuart Mill", mill, deep, BOOKS)).toEqual({ titles: ["On Liberty"], words: ["Silencing an opinion John Stuart Mill", "John Stuart Mill"] });
  });
  it("asks once when something fits, or when the learner took the author out", async () => {
    expect(await run("On Liberty John Stuart Mill", mill, BOOKS)).toEqual({ titles: ["On Liberty"], words: ["On Liberty John Stuart Mill"] });
    expect(await run("Silencing an opinion", mill, deep)).toEqual({ titles: [], words: ["Silencing an opinion"] });
    expect(await run("John Stuart Mill", mill, { docs: [] })).toEqual({ titles: [], words: ["John Stuart Mill"] });
  });
});

describe("the three together (spec 54.7)", () => {
  const answer = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body });
  const wiki = (...titles: [string, string][]) => ({ query: { pages: Object.fromEntries(titles.map(([title, extract], index) => [title, { title, index, extract, canonicalurl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}` }])) } });
  const paper = (title: string, family: string) => ({ DOI: `10.1/${title.length}`, title: [title], author: [{ family }], issued: { "date-parts": [[2020]] }, type: "journal-article" });

  /** What each source shows, and the words it was asked for, when `reply` answers by source and words. */
  const search = async (q: string, author: string, reply: (source: string, words: string) => unknown) => {
    const words: Record<string, string[]> = { search: [], research: [] };
    vi.stubGlobal("fetch", async (url: string) => {
      const p = new URL(url).searchParams;
      const said = p.get("gsrsearch") ?? p.get("q") ?? p.get("query") ?? "";
      words[kind(url)]?.push(said);
      return answer(reply(kind(url), said));
    });
    const got: Partial<Record<LookupGroup, GroupAnswer>> = {};
    await lookUpOnline(q, { author }, (g, a) => (got[g] = a), new AbortController().signal);
    return { explained: got.explained?.map((f) => f.title), research: got.research?.map((f) => f.title), words };
  };

  it("keeps the author's name when it finds something, and leaves out what shares no word with the search", async () => {
    const r = await search("Silencing an opinion John Stuart Mill", "John Stuart Mill", (s) =>
      s === "search" ? wiki(["On Liberty", "An essay by John Stuart Mill."], ["Toleration", "Allowing what one dislikes."]) : s === "research" ? { message: { items: [paper("Mill on silencing an opinion", "Riley")] } } : { docs: [] },
    );
    expect(r).toEqual({ explained: ["On Liberty"], research: ["Mill on silencing an opinion"], words: { search: ["Silencing an opinion John Stuart Mill"], research: ["Silencing an opinion John Stuart Mill"] } });
  });

  it("asks for the idea alone when a name the sources do not know finds something else", async () => {
    const full = "Entrepreneur of identity Gulnaz Sharafutdinova";
    const r = await search(full, "Gulnaz Sharafutdinova", (s, w) =>
      s === "search"
        ? w === full
          ? wiki(["Dnipro", "A city in Ukraine."])
          : wiki(["Entrepreneurship", "Creating economic value."], ["Church of Corinth", "An early Christian community."])
        : s === "research"
          ? // The parts of the book itself carry the author's name and nothing about the idea.
            { message: { items: w === full ? [paper("Dedication", "Sharafutdinova")] : [paper("Entrepreneurial identity and motivation", "Murnieks")] } }
          : { docs: [] },
    );
    expect(r).toEqual({ explained: ["Entrepreneurship"], research: ["Entrepreneurial identity and motivation"], words: { search: [full, "Entrepreneur of identity"], research: [full, "Entrepreneur of identity"] } });
  });

  it("shows what there is when nothing shares a word: the name may be misspelled", async () => {
    const r = await search("Nietzche", "", (s) => (s === "search" ? wiki(["Friedrich Nietzsche", "A German philosopher."]) : s === "research" ? { message: { items: [] } } : { docs: [] }));
    expect(r.explained).toEqual(["Friedrich Nietzsche"]);
  });

  it("each shows its own answer, and one that fails leaves the others", async () => {
    const calls: RequestInit[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push(init);
      if (kind(url) === "search") return answer(PAGES);
      if (kind(url) === "books") return answer(BOOKS);
      return answer({}, 503);
    });
    const got: Partial<Record<LookupGroup, GroupAnswer>> = {};
    const found = await lookUpOnline("silence and speech", {}, (g, a) => (got[g] = a), new AbortController().signal);
    expect(found).toBe(2);
    expect([got.explained?.length, got.books?.length, got.research]).toEqual([2, 0, null]);
    // Nothing about the learner goes along: no cookies, no page address, no headers of our own.
    expect(calls.map((c) => [c.credentials, c.referrerPolicy, c.headers, c.body])).toEqual(Array(3).fill(["omit", "no-referrer", undefined, undefined]));
  });

  it("a search left behind shows nothing", async () => {
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise((_, fail) => init.signal!.addEventListener("abort", () => fail(new Error("aborted")))));
    const stop = new AbortController();
    const shown: string[] = [];
    const run = lookUpOnline("liberty", {}, (g) => shown.push(g), stop.signal);
    stop.abort();
    expect(await run).toBe(0);
    expect(shown).toEqual([]);
  });

  it("a source that never answers counts as not answering", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => (kind(url) === "books" ? Promise.resolve(answer(BOOKS)) : new Promise((_, fail) => init.signal!.addEventListener("abort", () => fail(new Error("aborted"))))));
    const got: Partial<Record<LookupGroup, GroupAnswer>> = {};
    const run = lookUpOnline("liberty", {}, (g, a) => (got[g] = a), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1000);
    expect(Object.keys(got)).toEqual(["books"]);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await run).toBe(1);
    expect(got).toMatchObject({ explained: null, research: null });
    vi.useRealTimers();
  });
});
