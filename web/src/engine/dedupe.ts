// Duplicate pages at import (spec 10.3). dHash ported from BookSaver `hash.ts`.
import { normalizeLookup } from "./identity";
import { tokens, wordCount } from "./text";

export const NEAR_DUPLICATE_BITS = 3;

/** 9x8 grayscale raster (row-major, 72 values) -> 16 hex chars. */
export function dHash(pixels: ArrayLike<number>): string {
  let hash = "";
  for (let row = 0; row < 8; row++) {
    let v = 0;
    for (let col = 0; col < 8; col++) v = (v << 1) | (pixels[row * 9 + col] > pixels[row * 9 + col + 1] ? 1 : 0);
    hash += v.toString(16).padStart(2, "0");
  }
  return hash;
}

/** RGBA pixels of a 9x8 image -> luminance raster. */
export function luminance(rgba: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let i = 0; i + 3 < rgba.length; i += 4) out.push(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]);
  return out;
}

export function hamming(a: string, b: string): number {
  if (a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i += 2) {
    let x = parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

type DupPage = {
  text: string;
  imageHash?: string;
  suggestedTitle?: string;
  suggestedAuthor?: string;
  verbatim?: boolean;
  id?: string;
  projectId?: string | null;
  kindleLocation?: [number, number];
  /** The file the page came from. */
  sourceName?: string;
  /** The section heading the page sits under (in a code file, part of what the page is). */
  heading?: string;
  /** The printed page number. */
  pageNumber?: number;
  /** The book as its source named it at import (see `bookOf`), kept when Sort renames the group. */
  sourceBook?: string;
};

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

const stems = (text: string) => new Set(tokens(text).map((t) => t.stem));

export function isDuplicate(a: DupPage, b: DupPage): boolean {
  const ka = normalizeLookup(a.text);
  if (ka && ka === normalizeLookup(b.text) && wordCount(a.text) >= 8) return true;
  if (!a.imageHash || !b.imageHash || hamming(a.imageHash, b.imageHash) > NEAR_DUPLICATE_BITS) return false;
  if (wordCount(a.text) < 8 && wordCount(b.text) < 8) return true;
  return jaccard(stems(a.text), stems(b.text)) >= 0.6;
}

const spaced = (s: string) => s.replace(/\s+/g, " ").trim();
/** A book's identity: its title and author, punctuation kept ("C" and "C++" are two books). */
export const bookKey = (title: string, author?: string) => `${spaced(title).toLowerCase()}\u0000${spaced(author ?? "").toLowerCase()}`;
/**
 * The book a page was saved from: the one its source named at import (`sourceBook`: a Kindle file's
 * pages, and any book page saved since), so renaming the group on Sort ("Dune" to "Dune excerpts") does
 * not make the same highlights new again; otherwise a quote's title and author (Books excerpts). A
 * titled note of your own is not a book page: it keeps the 8-word rule (spec 10.3).
 */
export const bookOf = (p: DupPage) => p.sourceBook || ((p.verbatim === true || Array.isArray(p.kindleLocation)) && p.suggestedTitle?.trim() ? bookKey(p.suggestedTitle, p.suggestedAuthor) : null);
/** A page about to be saved, with the book its source names kept on it (spec 25). */
export function keepSourceBook<T extends DupPage>(p: T): T {
  const book = bookOf(p);
  return book && !p.sourceBook ? { ...p, sourceBook: book } : p;
}
/** Word for word, punctuation and case kept: "a <- b" and "a > b", "pH" and "PH" are different notes. */
const exact = spaced;
/**
 * Operators, brackets, minus signs and punctuation inside numbers that change what a line means ("x > 0"
 * and "x < 0", "x[1]" and "x[-1]", "c(1.5)" and "c(1, 5)", "1.5" and "15"). A "!" is an operator only
 * before a name, a bracket or "=" ("!is.na(x)", "!="), never at the end of a sentence.
 */
const SYMBOLS = /[<>=&|+*/%^~$@[\](){}\\`]|![=\p{L}\p{N}(!]|(?<!\p{L})-|\p{N}[.,:]\p{N}/u;
/** Strings in code: straight quotes and backticks (an apostrophe inside a word, as in "don't", opens none). */
const STRINGS = /"(?:[^"\\\n]|\\.)*"|(?<![\p{L}\p{N}])'(?:[^'\\\n]|\\.)*'|`[^`\n]*`/gu;
/** Punctuation that ends a word or a sentence (". ", "! ", "!”", ", ") and curly quotes: prose, not meaning. */
const prose = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[.,;:!?]+(?=[)\]"']*(?:\s|$))/g, "");
/**
 * Character for character, spacing inside lines kept (`" "` and `"  "` in code are two strings); line ends,
 * trailing spaces, curly quotes and the punctuation that ends a word or sentence aside, except inside a
 * string, where every character counts (`paste("Hello! world")` and `paste("Hello. world")` are two pages).
 */
const verbatim = (s: string) => {
  const t = s.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
  const strings: string[] = [];
  const masked = t.replace(STRINGS, (m) => `\u0001${strings.push(m) - 1}\u0002`);
  return prose(masked).replace(/\u0001(\d+)\u0002/g, (_, i: string) => strings[Number(i)]);
};
/** Pages from an R script, R Markdown or Quarto file are code: "Demand-Supply" and "demand-supply" are two. */
const CODE_FILE = /\.(?:r|rmd|qmd)$/i;
/** Code exactly as written, trailing spaces too (they can sit inside a string); only line endings and blank lines at either end aside. */
const asWritten = (s: string) => s.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "");
const codeFile = (p: DupPage) => CODE_FILE.test(p.sourceName ?? "");
/**
 * Pages compared by their text alone: 8 words or more, or any section of a code file. A short section
 * ("x <- read.csv(...)") is compared only within its own file, so importing the file again adds nothing
 * while another script with the same one-line setup keeps its own.
 */
const keyed = (p: DupPage) => wordCount(p.text) >= 8 || codeFile(p);
/**
 * The same words whatever the punctuation, unless symbols carry meaning (then character for character)
 * or the page is from a code file (then exactly as written, with its section heading).
 */
const longKey = (p: DupPage) =>
  // In a code file the same instructions under two headings ("Logistic regression", "Poisson regression") are two pages.
  codeFile(p)
    ? `\u0004${(p.heading ?? "").trim()}\u0005${asWritten(p.text)}${wordCount(p.text) < 8 ? `\u0007${(p.sourceName ?? "").trim()}` : ""}`
    : symbolic(p.text)
      ? `\u0003${verbatim(p.text)}`
      : normalizeLookup(p.text);
/** Symbols that carry meaning, once the punctuation of the prose around them is set aside ("station!" has none). */
const symbolic = (text: string) => SYMBOLS.test(verbatim(text));
const LETTER = /[\p{L}\p{N}]/u;
/** `long` holds `short` as whole words: "unsatisfiable" does not hold "satisfiable". */
export function holdsWords(long: string, short: string): boolean {
  if (!short || short.length > long.length) return false;
  for (let i = long.indexOf(short); i >= 0; i = long.indexOf(short, i + 1)) {
    const before = long[i - 1];
    const after = long[i + short.length];
    const left = !before || !LETTER.test(before) || !LETTER.test(short[0]);
    const right = !after || !LETTER.test(after) || !LETTER.test(short[short.length - 1]);
    if (left && right) return true;
  }
  return false;
}
/** A quote from the book, or the reader's own note: the same words as both are two pages. */
const voice = (p: DupPage) => (p.verbatim === false ? "note" : "quote");
// Kindle highlights and notes are compared only with pages whose locations overlap, found by bucket.
const BUCKET = 64;
const MAX_BUCKETS = 64;
const bucketsOf = (loc: [number, number]) => {
  const out: number[] = [];
  const first = Math.floor(loc[0] / BUCKET);
  for (let b = first; b <= Math.floor(loc[1] / BUCKET) && b < first + MAX_BUCKETS; b++) out.push(b);
  return out;
};
const overlaps = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1];
const located = (p: DupPage) => (Array.isArray(p.kindleLocation) ? p.kindleLocation : undefined);
const printed = (p: DupPage) => (typeof p.pageNumber === "number" ? p.pageNumber : undefined);
/**
 * Keys a saved book page is found under, `said` being its book, voice and words: anywhere ("said"),
 * with no location ("u", then "u:-" with no printed page or "u:p:N" with one), and by printed page
 * ("p:N", or "nopage").
 */
const placeKeys = (said: string, p: DupPage): string[] => {
  const page = printed(p);
  const out = [said, page === undefined ? `${said}\u0002nopage` : `${said}\u0002p:${page}`];
  if (!located(p)) out.push(`${said}\u0002u`, page === undefined ? `${said}\u0002u:-` : `${said}\u0002u:p:${page}`);
  return out;
};
/**
 * Where an incoming page's twin (the same words, nothing saying it is elsewhere) would be found. Located
 * pages are also compared by overlapping location, below. Two printed pages, or two locations, are two places.
 */
const twinKeys = (said: string, p: DupPage): string[] => {
  const page = printed(p);
  if (!located(p)) return page === undefined ? [said] : [`${said}\u0002p:${page}`, `${said}\u0002nopage`];
  return page === undefined ? [`${said}\u0002u`] : [`${said}\u0002u:-`, `${said}\u0002u:p:${page}`];
};

export type Extension<T> = { id: string; page: T };

/**
 * New pages that are not duplicates of the library or of each other (spec 10.3, 25).
 *
 * A page saved from a book (Kindle, Books excerpts) is a duplicate only of the same text, word for word
 * with punctuation and case kept, from the same book (title and author) and of the same kind (a quote or the
 * reader's own note), however short: a Kindle file imported again adds only what is new, the same
 * sentence in two books is kept in each, and a note that repeats its highlight is kept. Other pages
 * of 8 words or more are duplicates of the same text from anywhere (punctuation aside, unless the text
 * has operators such as "<" or "=", which are compared too). A shorter section of a code file is a
 * duplicate of the same section from the same file.
 *
 * A Kindle highlight is extended by highlighting again, longer, at an overlapping location. A new
 * highlight that a saved one from the same book holds (as whole words), at an overlapping location, is
 * a duplicate. One
 * that holds an inbox highlight from the same book at an overlapping location extends it: `extended`
 * lists it with the page to take its text from, and the caller updates that page in place (same id),
 * so nothing is deleted. A highlight already filed into a set is never changed; the longer one is new.
 */
export function dropDuplicates<T extends DupPage>(existing: DupPage[], incoming: T[]): { fresh: T[]; duplicates: number; extended: Extension<T>[] } {
  const keys = new Set<string>();
  const hashed: DupPage[] = [];
  type Spot = { id?: string; t: string; loc: [number, number]; page?: number; inbox: boolean };
  const spots = new Map<string, Spot[]>();
  const place = (book: string, q: Spot) => {
    for (const b of bucketsOf(q.loc)) {
      const k = `${book}\u0000${b}`;
      const list = spots.get(k);
      if (!list) spots.set(k, [q]);
      else if (!list.includes(q)) list.push(q);
    }
  };
  // The same section more than once in one code file (an "Exercise" under two chapters) is kept each
  // time: the n-th copy is a duplicate only of an n-th copy already saved.
  const copiesSaved = new Map<string, number>();
  const copiesNew = new Map<string, number>();
  const nth = (p: DupPage, counts: Map<string, number>) => {
    const base = longKey(p);
    if (!base.startsWith("\u0004")) return base;
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    return `${base}\u0006${n}`;
  };
  const remember = (p: DupPage, book: string | null, existingPage: boolean, long?: string) => {
    if (keyed(p)) keys.add(long ?? nth(p, copiesSaved));
    const loc = located(p);
    if (book) for (const k of placeKeys(`${book}\u0002${voice(p)}\u0002${exact(p.text)}`, p)) keys.add(k);
    if (p.imageHash) hashed.push(p);
    if (book && loc) place(`${book}\u0002${voice(p)}`, { id: p.id, t: exact(p.text), loc, page: p.pageNumber, inbox: existingPage && !p.projectId && !!p.id && voice(p) === "quote" });
  };
  for (const e of existing) remember(e, bookOf(e), true);
  const fresh: T[] = [];
  const extended: Extension<T>[] = [];
  let duplicates = 0;
  for (const p of incoming) {
    const book = bookOf(p);
    if (!book) {
      const long = keyed(p) ? nth(p, copiesNew) : undefined;
      const dup = (long !== undefined && keys.has(long)) || (!!p.imageHash && hashed.some((h) => isDuplicate(p, h)));
      if (dup) duplicates++;
      else {
        fresh.push(p);
        remember(p, null, false, long);
      }
      continue;
    }
    const t = exact(p.text);
    const loc = located(p);
    const said = `${book}\u0002${voice(p)}\u0002${t}`;
    // The same words at another location or on another printed page are another highlight ("Never give
    // up." on pages 12 and 65); a page that says nothing about where it is matches them anywhere in the book.
    if (twinKeys(said, p).some((k) => keys.has(k))) {
      duplicates++;
      continue;
    }
    if (loc) {
      const shelf = `${book}\u0002${voice(p)}`;
      // Overlapping locations on two different printed pages are two places.
      const near = [...new Set(bucketsOf(loc).flatMap((b) => spots.get(`${shelf}\u0000${b}`) ?? []))].filter(
        (q) => overlaps(q.loc, loc) && (q.page === undefined || p.pageNumber === undefined || q.page === p.pageNumber),
      );
      // Already saved here: the same words, or (for a quote) a longer highlight holding them.
      if (near.some((q) => q.t === t || (voice(p) === "quote" && q.t.length > t.length && holdsWords(q.t, t)))) {
        duplicates++;
        continue;
      }
      const host = voice(p) === "quote" ? near.find((q) => q.inbox && q.t.length < t.length && holdsWords(t, q.t)) : undefined;
      if (host) {
        extended.push({ id: host.id!, page: p });
        for (const k of placeKeys(said, p)) keys.add(k);
        if (wordCount(p.text) >= 8) keys.add(longKey(p));
        host.t = t;
        host.loc = [Math.min(host.loc[0], loc[0]), Math.max(host.loc[1], loc[1])];
        host.page ??= p.pageNumber;
        place(shelf, host);
        continue;
      }
    }
    fresh.push(p);
    remember(p, book, false);
  }
  return { fresh, duplicates, extended };
}
