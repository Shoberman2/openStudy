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
/** The book a page was saved from (Kindle, Apple Books): its title and author, punctuation kept ("C" and "C++" are two books); null for other pages. */
const bookNamed = (p: DupPage) => (p.suggestedTitle?.trim() ? `${spaced(p.suggestedTitle).toLowerCase()}\u0000${spaced(p.suggestedAuthor ?? "").toLowerCase()}` : null);
/**
 * A saved page's book is the one its source named when it was imported, so renaming the group on Sort
 * ("Dune" to "Dune excerpts") does not make the same highlights new again; a new page's is its title now.
 */
export const bookOf = (p: DupPage) => p.sourceBook || bookNamed(p);
/** A page about to be saved, with the book its source names kept on it (spec 25). */
export function keepSourceBook<T extends DupPage>(p: T): T {
  const book = bookOf(p);
  return book && !p.sourceBook ? { ...p, sourceBook: book } : p;
}
/** Word for word, punctuation and case kept: "a <- b" and "a > b", "pH" and "PH" are different notes. */
const exact = spaced;
/**
 * Operators, brackets, minus signs and punctuation inside numbers that change what a line means ("x > 0"
 * and "x < 0", "x[1]" and "x[-1]", "c(1.5)" and "c(1, 5)", "1.5" and "15").
 */
const SYMBOLS = /[<>=!&|+*/%^~$@[\](){}\\`]|(?<!\p{L})-|\p{N}[.,:]\p{N}/u;
/** Character for character, spacing inside lines kept (`" "` and `"  "` in code are two strings); line ends and trailing spaces aside. */
const verbatim = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
/** Pages from an R script, R Markdown or Quarto file are code: "Demand-Supply" and "demand-supply" are two. */
const CODE_FILE = /\.(?:r|rmd|qmd)$/i;
/**
 * Other pages of 8 words or more: the same words whatever the punctuation, unless symbols carry meaning
 * or the page is from a code file; those are compared character for character.
 */
const longKey = (p: DupPage) => (SYMBOLS.test(p.text) || CODE_FILE.test(p.sourceName ?? "") ? `\u0003${verbatim(p.text)}` : normalizeLookup(p.text));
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
// Kindle highlights are compared only with highlights whose locations overlap, found by bucket.
const BUCKET = 64;
const MAX_BUCKETS = 64;
const bucketsOf = (loc: [number, number]) => {
  const out: number[] = [];
  const first = Math.floor(loc[0] / BUCKET);
  for (let b = first; b <= Math.floor(loc[1] / BUCKET) && b < first + MAX_BUCKETS; b++) out.push(b);
  return out;
};
const overlaps = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1];
const located = (p: DupPage) => (p.verbatim === true && Array.isArray(p.kindleLocation) ? p.kindleLocation : undefined);

export type Extension<T> = { id: string; page: T };

/**
 * New pages that are not duplicates of the library or of each other (spec 10.3, 25).
 *
 * A page saved from a book (Kindle, Books excerpts) is a duplicate only of the same text, word for word
 * with punctuation and case kept, from the same book (title and author) and of the same kind (a quote or the
 * reader's own note), however short: a Kindle file imported again adds only what is new, the same
 * sentence in two books is kept in each, and a note that repeats its highlight is kept. Other pages
 * of 8 words or more are duplicates of the same text from anywhere (punctuation aside, unless the text
 * has operators such as "<" or "=", which are compared too).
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
  type Spot = { id?: string; t: string; loc: [number, number]; inbox: boolean };
  const spots = new Map<string, Spot[]>();
  const place = (book: string, q: Spot) => {
    for (const b of bucketsOf(q.loc)) {
      const k = `${book}\u0000${b}`;
      const list = spots.get(k);
      if (!list) spots.set(k, [q]);
      else if (!list.includes(q)) list.push(q);
    }
  };
  const remember = (p: DupPage, book: string | null, existingPage: boolean) => {
    if (wordCount(p.text) >= 8) keys.add(longKey(p));
    if (book) keys.add(`${book}\u0002${voice(p)}\u0002${exact(p.text)}`);
    if (p.imageHash) hashed.push(p);
    const loc = located(p);
    if (book && loc) place(book, { id: p.id, t: exact(p.text), loc, inbox: existingPage && !p.projectId && !!p.id });
  };
  for (const e of existing) remember(e, bookOf(e), true);
  const fresh: T[] = [];
  const extended: Extension<T>[] = [];
  let duplicates = 0;
  for (const p of incoming) {
    const book = bookOf(p);
    if (!book) {
      const dup = (wordCount(p.text) >= 8 && keys.has(longKey(p))) || (!!p.imageHash && hashed.some((h) => isDuplicate(p, h)));
      if (dup) duplicates++;
      else {
        fresh.push(p);
        remember(p, null, false);
      }
      continue;
    }
    if (keys.has(`${book}\u0002${voice(p)}\u0002${exact(p.text)}`)) {
      duplicates++;
      continue;
    }
    const loc = located(p);
    if (loc) {
      const t = exact(p.text);
      const near = [...new Set(bucketsOf(loc).flatMap((b) => spots.get(`${book}\u0000${b}`) ?? []))].filter((q) => overlaps(q.loc, loc));
      if (near.some((q) => q.t.length > t.length && holdsWords(q.t, t))) {
        duplicates++;
        continue;
      }
      const host = near.find((q) => q.inbox && q.t.length < t.length && holdsWords(t, q.t));
      if (host) {
        extended.push({ id: host.id!, page: p });
        keys.add(`${book}\u0002quote\u0002${t}`);
        if (wordCount(p.text) >= 8) keys.add(longKey(p));
        host.t = t;
        host.loc = [Math.min(host.loc[0], loc[0]), Math.max(host.loc[1], loc[1])];
        place(book, host);
        continue;
      }
    }
    fresh.push(p);
    remember(p, book, false);
  }
  return { fresh, duplicates, extended };
}
