// Look It Up (spec 54.7): the addresses the app asks for a theme's concept, and what it reads in the
// answers of Wikipedia, Open Library and Crossref. Only the search words are ever sent. Pure;
// lib/look-up.ts does the asking.
import { CATEGORY_NAMES } from "./categories";
import { logEvent } from "./library";
import { addMore, hasChoices, isWritten, type MoreDraft } from "./study";
import { normalizeForDedupe, tokens } from "./text";
import type { Card, Lesson, Library, MoreItem, Project } from "./types";

export const WIKIPEDIA_MAX = 4;
const OTHERS_MAX = 3;
/** Long enough to understand an idea, short enough for a phone. */
const TEXT_MAX = 600;

// ---- What to look for ----

/**
 * The words the field starts with: what the theme's open question is about, with a book's author or a
 * course's subject. Without them "Silencing" finds genes, and "Elasticity" finds springs.
 */
export function lookupWords(lesson: Pick<Lesson, "id" | "title">, cards: Card[], project?: Pick<Project, "type" | "author" | "category">): string {
  const open = cards.filter((c) => c.lessonId === lesson.id && isWritten(c) && c.form !== "connect" && !hasChoices(c));
  // A question without a concept of its own keeps its whole wording there, which is no search.
  const concept = open.find((c) => c.concept && c.concept !== c.question)?.concept ?? lesson.title;
  // A set's category can also be the name of a folder of the learner's own: only a known subject goes in.
  const subject = CATEGORY_NAMES.find((name) => name === project?.category)?.split(" & ")[0];
  const about = (project?.type ?? "book") === "book" ? project?.author?.trim() : subject;
  return about && !concept.toLowerCase().includes(about.toLowerCase()) ? `${concept} ${about}` : concept;
}

/**
 * The same words without the author they started with, or "" when the author is not in them. A well-known
 * name finds more ("On Liberty" for Mill); a name the sources do not know finds pages about something else.
 */
export function withoutAuthor(q: string, author?: string): string {
  const a = author?.trim().toLowerCase();
  const at = a ? q.toLowerCase().indexOf(a) : -1;
  return at < 0 ? "" : `${q.slice(0, at)} ${q.slice(at + a!.length)}`.replace(/\s+/g, " ").trim();
}

/** What came back with a word of the search in it: a search fills its list with the next best thing, often about something else. */
export function relevant(found: MoreDraft[], q: string): MoreDraft[] {
  const asked = [...new Set(tokens(q).map((t) => t.stem))];
  return found.filter((f) => {
    const has = tokens(`${f.title} ${f.text}`).map((t) => t.stem);
    return asked.some((a) => has.some((h) => h === a || (a.length >= 5 && h.startsWith(a))));
  });
}

// ---- The addresses ----

const query = (base: string, params: Record<string, string>) => `${base}?${new URLSearchParams(params)}`;
const WIKIPEDIA = "https://en.wikipedia.org/w/api.php";
const EXTRACTS = { action: "query", format: "json", origin: "*", prop: "extracts|info|pageprops", exintro: "1", explaintext: "1", exsentences: "4", exlimit: "max", inprop: "url", ppprop: "disambiguation" };

export const wikipediaSearch = (q: string) => query(WIKIPEDIA, { ...EXTRACTS, generator: "search", gsrsearch: q, gsrlimit: String(WIKIPEDIA_MAX) });
/** Titles alone, from the lighter search Wikipedia keeps open when the full one is busy. */
export const wikipediaTitles = (q: string) => query(WIKIPEDIA, { action: "opensearch", format: "json", origin: "*", search: q, limit: String(WIKIPEDIA_MAX) });
export const wikipediaPages = (titles: string[]) => query(WIKIPEDIA, { ...EXTRACTS, titles: titles.join("|") });
export const openLibrarySearch = (q: string, limit = OTHERS_MAX) => query("https://openlibrary.org/search.json", { q, limit: String(limit), fields: "key,title,author_name,first_publish_year" });
export const crossrefSearch = (q: string) => query("https://api.crossref.org/works", { query: q, rows: String(OTHERS_MAX), select: "DOI,title,author,issued,abstract,type" });

// ---- The answers ----

type Json = Record<string, unknown>;
const obj = (x: unknown): Json => (x && typeof x === "object" && !Array.isArray(x) ? (x as Json) : {});
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (typeof x === "string" ? x : "");

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** Plain words: tags (JATS in an abstract, italics in a title) and the entities around them taken out. */
export function plain(s: string): string {
  return s
    .replace(/<(?:jats:)?title>[\s\S]*?<\/(?:jats:)?title>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (all, dec?: string, hex?: string, name?: string) => {
      const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : 0;
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ((name && ENTITIES[name.toLowerCase()]) ?? all);
    })
    .replace(/\s+/g, " ")
    .replace(/ ([,.;:!?)])/g, "$1")
    .trim();
}

/** Whole sentences up to `TEXT_MAX`, else whole words. */
function short(s: string): string {
  if (s.length <= TEXT_MAX) return s;
  const cut = s.slice(0, TEXT_MAX);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return end > TEXT_MAX / 3 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

const people = (names: string[]) => (names.length > 2 ? `${names[0]} and others` : names.join(" and "));

/** Wikipedia answered, but its search is overloaded: its error comes with status 200. */
export const isBusy = (json: unknown): boolean => "error" in obj(json);

/** A page that only lists what a word can mean: "Mercury most commonly refers to:". */
const LISTS = /\brefers? to:?$/i;

export function readWikipedia(json: unknown): MoreDraft[] {
  return Object.values(obj(obj(obj(json).query).pages))
    .map(obj)
    .sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))
    .flatMap((p) => {
      const text = plain(str(p.extract));
      const url = str(p.canonicalurl) || str(p.fullurl);
      const title = plain(str(p.title));
      if (!title || !text || !url.startsWith("https://") || "disambiguation" in obj(p.pageprops) || LISTS.test(text)) return [];
      return [{ title, text: short(text), url, source: "Wikipedia" }];
    })
    .slice(0, WIKIPEDIA_MAX);
}

export const readTitles = (json: unknown): string[] =>
  arr(arr(json)[1])
    .map(str)
    .filter(Boolean)
    .slice(0, WIKIPEDIA_MAX);

/**
 * `q`: Open Library also matches words deep inside a book, so a book counts only when its title and author
 * hold a third of the search's own words. `own`: the set's title, since its book is already here.
 */
export function readOpenLibrary(json: unknown, q = "", own = ""): MoreDraft[] {
  const want = [...new Set(tokens(q).map((t) => t.stem))];
  const isOwn = normalizeForDedupe(own);
  return once(
    arr(obj(json).docs)
      .map(obj)
      .flatMap((d) => {
        const title = plain(str(d.title));
        const names = arr(d.author_name).map(str).filter(Boolean);
        const has = new Set(tokens([title, ...names].join(" ")).map((t) => t.stem));
        if (want.filter((w) => has.has(w)).length * 3 < want.length || (isOwn && normalizeForDedupe(title) === isOwn)) return [];
        const by = people(names);
        const year = typeof d.first_publish_year === "number" ? d.first_publish_year : 0;
        const key = str(d.key);
        // Nobody named and no year: nothing to tell one book from another.
        if (!title || !(by || year) || !/^\/works\/\w+$/.test(key)) return [];
        const text = by && year ? `By ${by}, first published in ${year}.` : by ? `By ${by}.` : `First published in ${year}.`;
        return [{ title, text, url: `https://openlibrary.org${key}`, source: "Open Library" }];
      }),
  ).slice(0, OTHERS_MAX);
}

/** Parts and records of a work, not something to read. */
const NOT_READ = new Set(["component", "peer-review", "grant", "journal", "journal-issue", "journal-volume"]);

export function readCrossref(json: unknown): MoreDraft[] {
  return once(
    arr(obj(obj(json).message).items)
      .map(obj)
      .flatMap((w) => {
        // "John Stuart Mill:" leads to a subtitle that is not sent.
        const title = plain(str(arr(w.title)[0])).replace(/[\s:;,]+$/, "");
        const doi = str(w.DOI);
        if (!title || !doi || NOT_READ.has(str(w.type))) return [];
        const by = people(arr(w.author).map(obj).map((a) => [str(a.given), str(a.family)].filter(Boolean).join(" ") || str(a.name)).filter(Boolean));
        const year = arr(arr(obj(w.issued)["date-parts"])[0])[0];
        const who = [by, typeof year === "number" ? String(year) : ""].filter(Boolean).join(", ");
        const text = [who && `${who}.`, short(plain(str(w.abstract)))].filter(Boolean).join(" ");
        return text ? [{ title, text, url: `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`, source: "Crossref" }] : [];
      }),
  );
}

/** The same title from the same people comes back as several records. */
function once(found: MoreDraft[]): MoreDraft[] {
  const seen = new Set<string>();
  return found.filter((f) => {
    const k = normalizeForDedupe(`${f.title} ${f.source === "Open Library" ? f.text : ""}`);
    return !seen.has(k) && !!seen.add(k);
  });
}

// ---- Keeping one ----

function hash(s: string): string {
  let h = 0x811c9dc5;
  let k = 5381;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    k = (Math.imul(k, 33) + s.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36) + (k >>> 0).toString(36);
}

/** The id an address always gets, so two devices that both add it hold the same item. */
export const keptId = (url: string) => `lk-${hash(url)}`;

export const isKept = (lesson: Pick<Lesson, "more">, url: string) => !!lesson.more?.some((m) => m.url === url);

/** Adds what was found to a theme's More to Know: one per address, the newest kept when it is full. */
export function keepFound(lib: Library, lessonId: string, found: MoreDraft, now: Date = new Date()): Library {
  const lesson = lib.lessons.find((l) => l.id === lessonId);
  if (!lesson || isKept(lesson, found.url)) return lib;
  const item: MoreItem = { id: keptId(found.url), title: found.title, text: found.text, url: found.url, source: found.source, at: now.toISOString() };
  const more = addMore(lesson.more, [item]);
  return logEvent({ ...lib, lessons: lib.lessons.map((l) => (l.id === lessonId ? { ...l, more } : l)) }, "more_added", { source: "user", count: 1 }, now);
}
