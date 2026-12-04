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
  pageNumber?: number;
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

/** The book a page was saved from (Kindle, Apple Books): its title and author; null for other pages. */
const bookOf = (p: DupPage) => (p.suggestedTitle?.trim() ? `${normalizeLookup(p.suggestedTitle)}\u0000${normalizeLookup(p.suggestedAuthor ?? "")}` : null);
/** Word for word, punctuation kept: "a <- b" and "a > b" are different notes. */
const exact = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const END_WORDS = 4;
/** Where a highlight is filed: its first and its last four words (all of it when shorter). */
const ends = (t: string) => {
  const w = t.split(" ");
  const n = Math.min(END_WORDS, w.length);
  return [`^${w.slice(0, n).join(" ")}`, `$${w.slice(-n).join(" ")}`];
};
/** Where to look for highlights that share an end with `t`: shorter ones are filed under its first or last one to four words. */
const endsToSearch = (t: string) => {
  const w = t.split(" ");
  const out: string[] = [];
  for (let n = 1; n <= Math.min(END_WORDS, w.length); n++) out.push(`^${w.slice(0, n).join(" ")}`, `$${w.slice(-n).join(" ")}`);
  return out;
};
/** Two highlights more than a page apart are not one highlight made twice. */
const pagesApart = (a?: number, b?: number) => a !== undefined && b !== undefined && Math.abs(a - b) > 1;

/**
 * New pages that are not duplicates of the library or of each other (spec 10.3, 25). A page saved
 * from a book is a duplicate only of the same text from the same book (title and author): word for
 * word for a short one, so a Kindle file imported again adds only what is new, and the same sentence
 * in two books is kept in each. Other pages of 8 words or more are duplicates of the same text from
 * anywhere. A Kindle highlight is extended by making it again, longer: a highlight that one already
 * saved from the same book holds is a duplicate, and `superseded` lists the inbox highlights from the
 * same book that a new one holds. The caller removes those, so the library keeps the longer version.
 */
export function dropDuplicates<T extends DupPage>(existing: DupPage[], incoming: T[]): { fresh: T[]; duplicates: number; superseded: string[] } {
  const keys = new Set<string>();
  const hashed: DupPage[] = [];
  // Highlights by book and by their first and last four words (one end stays put when a highlight is
  // extended), so a long library is not searched end to end for each new one.
  type Quote = { id?: string; t: string; inbox: boolean; page?: number };
  const quotes = new Map<string, Quote[]>();
  // Also by their first and last one to three words, for a new highlight of fewer than four words.
  const shortEnds = new Map<string, Quote[]>();
  const file = (m: Map<string, Quote[]>, k: string, q: Quote) => {
    const list = m.get(k);
    if (list) list.push(q);
    else m.set(k, [q]);
  };
  const remember = (p: DupPage) => {
    const book = bookOf(p);
    if (wordCount(p.text) >= 8) {
      keys.add(normalizeLookup(p.text));
      if (book) keys.add(`${book}\u0001${normalizeLookup(p.text)}`);
    }
    if (book) keys.add(`${book}\u0002${exact(p.text)}`);
    if (p.imageHash) hashed.push(p);
    if (book && p.verbatim === true) {
      const q: Quote = { id: p.id, t: exact(p.text), inbox: !p.projectId, page: p.pageNumber };
      for (const k of ends(q.t)) file(quotes, `${book}\u0000${k}`, q);
      const w = q.t.split(" ");
      for (let n = 1; n < Math.min(END_WORDS, w.length); n++) {
        file(shortEnds, `${book}\u0000^${w.slice(0, n).join(" ")}`, q);
        file(shortEnds, `${book}\u0000$${w.slice(-n).join(" ")}`, q);
      }
    }
  };
  existing.forEach(remember);
  const known = new Set(existing.map((e) => e.id).filter(Boolean));
  const fresh: T[] = [];
  const superseded = new Set<string>();
  let duplicates = 0;
  for (const p of incoming) {
    const book = bookOf(p);
    const long = wordCount(p.text) >= 8;
    const t = book && p.verbatim === true ? exact(p.text) : "";
    const longer = t && t.split(" ").length < END_WORDS ? ends(t).flatMap((k) => shortEnds.get(`${book}\u0000${k}`) ?? []) : [];
    const near = t
      ? [...new Set([...endsToSearch(t).flatMap((k) => quotes.get(`${book}\u0000${k}`) ?? []), ...longer])].filter((q) => !pagesApart(q.page, p.pageNumber))
      : [];
    const dup = book
      ? keys.has(`${book}\u0002${exact(p.text)}`) || (long && keys.has(`${book}\u0001${normalizeLookup(p.text)}`)) || near.some((q) => q.t.length > t.length && q.t.includes(t))
      : (long && keys.has(normalizeLookup(p.text))) || (!!p.imageHash && hashed.some((h) => isDuplicate(p, h)));
    if (dup) {
      duplicates++;
      continue;
    }
    for (const q of near) if (q.inbox && q.id && known.has(q.id) && q.t.length < t.length && t.includes(q.t)) superseded.add(q.id);
    fresh.push(p);
    remember(p);
  }
  return { fresh, duplicates, superseded: [...superseded] };
}
