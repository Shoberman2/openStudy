// Kindle highlights (spec 25): "My Clippings.txt" from a Kindle's documents folder. Pure: text in,
// page drafts out. Each highlight is an exact quote from its book; a note is the reader's own words.
import { bookKey, holdsWords, sameText } from "./dedupe";
import type { PageDraft } from "./formats";

export type Clipping = {
  title: string;
  author?: string;
  type: "highlight" | "note" | "bookmark";
  page?: number;
  /** Kindle location range, start to end (a note has one location). */
  location?: [number, number];
  text: string;
};

// Only the line itself: the blank lines around a ten-"=" line inside a note stay with the note.
const SEPARATOR = /^={10}[ \t]*$/m;
const BOM = /﻿/g;
// The line under each title: "- Your Highlight on page 12 | Location 345-348 | Added on Monday, 3 June
// 2024 08:15:02", or the same in German, French, Spanish, Italian, Portuguese or Dutch. It starts with
// the Kindle's own words for the entry ("Your Highlight", "Deine Markierung", "La subrayado", "Votre
// signet") and ends with when it was added, with its year, after a "|", so Markdown list lines such as
// "- Pros | Cons" or "- Sampling protocol | Added June 2024" are not one.
const KIND = /^-\s*(?:your\s+(?:highlight|note|bookmark|clip)|highlight|note|bookmark|(?:ihre?|deine?)\s+(?:markierung|notiz|lesezeichen)|votre\s+(?:surlignement|note|signet|marque-page)|(?:tu|la|el)\s+(?:subrayado|nota|marcador)|la\s+tua\s+(?:evidenziazione|nota)|il\s+tuo\s+segnalibro|(?:o\s+)?seu\s+(?:destaque|marcador)|(?:a\s+)?sua\s+nota|uw\s+(?:markering|notitie|bladwijzer))\b/i;
const ADDED = /\|\s*(?:added|hinzugef[uü]gt|ajout[ée]|a[nñ]adido|agregado|aggiunto|adicionado|toegevoegd)[^|]*\b\d{4}\b/i;
const isMeta = (line: string) => KIND.test(line) && ADDED.test(line);
/**
 * Inside a file already read as Kindle clippings: an entry line in a language not listed above
 * ("- ... | ... 2024 ..."), so the entry is kept as its own page and never joined to the one before.
 */
const ENTRY_LINE = /^-\s+[^|]*\S[^|]*\|.*\b\d{4}\b[^|]*$/;
/**
 * Kindle's own notice in place of a highlight past the clipping limit: a sentence in angle brackets that
 * tells you that you have reached a limit ("<You have reached the clipping limit for this item>", "<Has
 * alcanzado el límite de recortes ...>"). Never markup such as "<limit>", an instruction such as "<Enter the
 * pressure limit in kPa>", or a sentence such as "<When the pressure limit is reached, close the valve>".
 */
const KINDLE_MESSAGE =
  /^<\s*(?:you(?: have|'ve|’ve) reached|sie haben|du hast|vous avez atteint|tu as atteint|has alcanzado|ha alcanzado|hai raggiunto|ha raggiunto|voc[eê] atingiu|voc[eê] alcan[çc]ou|u hebt|u heeft|je hebt)\s[^<>="'/]*\b(?:limit|limite|límite|limiet)\b[^<>="'/]*>$/iu;
const isKindleMessage = (text: string) => KINDLE_MESSAGE.test(text);

const normalize = (raw: string) => raw.replace(BOM, "").replace(/\r\n?/g, "\n");
/** Entries in order; a file cut off before its last separator still has its entries. */
const blocksOf = (text: string) => text.split(SEPARATOR);
const entryLines = (block: string) => {
  const lines = block.split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  return lines;
};

/** Looks like a Kindle clippings file: its first entry is a title, then a Kindle "- Your ... | ..." line. */
export function isKindleClippings(text: string): boolean {
  const first = blocksOf(normalize(text)).find((b) => b.trim());
  if (!first) return false;
  const lines = entryLines(first);
  return lines.length >= 2 && !!lines[0].trim() && isMeta(lines[1].trim());
}

/** Words that start a surname of more than one word ("Le Guin", "van Gogh", "de la Cruz"). */
const PARTICLE = /^(?:le|la|les|de|del|della|der|den|des|di|da|du|dos|das|van|von|ten|ter|st\.?|saint|al|el|bin|ibn)\s/i;
/** "Jr." after a comma is part of the name, not a first name. */
const SUFFIX = /^(?:jr|sr|ii|iii|iv|phd|md)\.?$/i;
/** A first name: one word, with or without initials ("Ursula K.", "J. R. R."). */
const firstName = (s: string) => !SUFFIX.test(s) && s.split(/\s+/).filter((w) => !/^(?:\p{L}\.)+$/u.test(w)).length <= 1;

/**
 * "Clear, James" -> "James Clear", "Le Guin, Ursula K." -> "Ursula K. Le Guin"; several authors ("A;B")
 * are each read that way. Two full names joined by a comma ("Brené Brown, Tarana Burke") are kept.
 */
function authorName(raw: string): string {
  const one = (a: string) => {
    const parts = a.split(",").map((s) => s.trim());
    if (parts.length !== 2 || !parts[0] || !parts[1] || SUFFIX.test(parts[1])) return a.trim();
    const surname = !/\s/.test(parts[0]) || PARTICLE.test(parts[0]) || firstName(parts[1]);
    return surname ? `${parts[1]} ${parts[0]}` : a.trim();
  };
  return raw
    .split(";")
    .map(one)
    .filter(Boolean)
    .join(", ");
}

/** A parenthesis that names an edition or a series is part of the title, not its author. */
const EDITION = /\b(?:edition|ed\.|illustrated|annotated|unabridged|abridged|revised|expanded|deluxe|anniversary|reprint|translated|translation|classics?|kindle|vol(?:ume)?\.?\s*\d+|book\s+\d+|part\s+\d+|series)\b/i;

function kindOf(meta: string): Clipping["type"] {
  // English first; the other words are what Kindles in German, French, Spanish, Italian and Portuguese write.
  if (/bookmark|lesezeichen|signet|marcador|segnalibro|bladwijzer/i.test(meta)) return "bookmark";
  if (/\bnote\b|notiz|\bnota\b|remarque|notitie/i.test(meta)) return "note";
  return "highlight";
}

/** Far beyond any real book (a Kindle location is about 128 bytes); larger numbers are not a location. */
const MAX_LOCATION = 10_000_000;

/** "345-48" is Kindle shorthand for 345 to 348. */
function locationOf(meta: string): [number, number] | undefined {
  const m = meta.match(/(?:location|loc\.?|\bpos\.|position|posici[oó]n|posizione|posi[cç][aã]o|emplacement|locatie|位置\s*No\.?)\s*(\d+)(?:\s*-\s*(\d+))?/i);
  if (!m) return undefined;
  const start = Number(m[1]);
  let end = m[2] ? Number(m[2]) : start;
  if (m[2] && end < start && m[2].length < m[1].length) end = Number(m[1].slice(0, m[1].length - m[2].length) + m[2]);
  if (start > MAX_LOCATION || end > MAX_LOCATION) return undefined;
  return [start, Math.max(start, end)];
}

/** An entry's text: trailing spaces on its lines and blank lines at either end aside. */
const cleanBody = (s: string) => s.replace(/[ \t]+\n/g, "\n").trim();

export function parseKindleClippings(raw: string): Clipping[] {
  const out: Clipping[] = [];
  // Each entry's body as written, so a ten-"=" line inside a note is put back with its blank lines.
  const bodies: string[] = [];
  const blocks = blocksOf(normalize(raw));
  blocks.forEach((block, i) => {
    const lines = entryLines(block);
    const second = lines.length < 2 ? "" : lines[1].trim();
    if (!second || !(isMeta(second) || (out.length > 0 && ENTRY_LINE.test(second)))) {
      // A line of ten "=" inside a note splits it: the rest belongs to the entry before. Nothing between
      // two separators (before the end of the file) is such a line at the end of the note.
      const prev = out[out.length - 1];
      if (prev && (block.trim() || i < blocks.length - 1)) {
        bodies[out.length - 1] += `==========${block}`;
        prev.text = cleanBody(bodies[out.length - 1]);
      }
      return;
    }
    const head = lines[0].trim();
    const meta = lines[1].trim();
    const written = lines.slice(2).join("\n");
    const body = cleanBody(written);
    const m = head.match(/^(.*\S)\s*\(([^()]*)\)\s*$/);
    const byline = m && m[2].trim() && !EDITION.test(m[2]) ? m : null;
    const page = meta.match(/\b(?:page|seite|p[aá]gina|pagina)\s+(\d+)/i);
    out.push({
      title: (byline ? byline[1] : head).trim(),
      author: byline ? authorName(byline[2]) : undefined,
      type: kindOf(meta),
      page: page ? Number(page[1]) : undefined,
      location: locationOf(meta),
      text: body,
    });
    bodies.push(written);
  });
  return out;
}

const overlaps = (a?: [number, number], b?: [number, number]) => !!a && !!b && a[0] <= b[1] && b[0] <= a[1];
/** Two books are the same only with the same title and author. */
const bookOf = (c: Clipping) => `${c.title}\u0000${c.author ?? ""}`;
// Locations are bucketed so a highlight is compared only with highlights near it (a file can hold
// thousands; comparing each with all of them took seconds).
const BUCKET = 64;
const MAX_BUCKETS = 64;
const bucketsOf = (loc: [number, number]) => {
  const out: number[] = [];
  const first = Math.floor(loc[0] / BUCKET);
  for (let b = first; b <= Math.floor(loc[1] / BUCKET) && b < first + MAX_BUCKETS; b++) out.push(b);
  return out;
};
/** A book's highlights by exact text, by location bucket, and (with no location, as in a PDF) by page. */
type BookIndex = { exact: Map<string, number[]>; near: Map<number, number[]>; byPage: Map<number, number[]> };
/** Two printed pages say two places; a missing page says nothing. */
const pageAgrees = (a: Clipping, b: Clipping) => a.page === undefined || b.page === undefined || a.page === b.page;
/** Nothing says two highlights are in different places: overlapping locations on the same printed page, or the same page, or neither given. */
const samePlace = (a: Clipping, b: Clipping) => (a.location && b.location ? overlaps(a.location, b.location) && pageAgrees(a, b) : a.page !== undefined && b.page !== undefined ? a.page === b.page : true);
const addTo = (m: Map<number, number[]>, k: number, i: number) => {
  const list = m.get(k);
  if (!list) m.set(k, [i]);
  else if (!list.includes(i)) list.push(i);
};

/**
 * Pages for the clippings: one per highlight (exact wording, so it can be learned as a quote) and one
 * per note (the reader's own words, never a quote), titled by book. Bookmarks and empty entries are
 * left out. A highlight that was extended or re-made keeps only its longest version, and a note
 * follows the highlight at its location.
 */
export function clippingsToPages(clippings: Clipping[]): PageDraft[] {
  const highlights: Clipping[] = [];
  const squashed: string[] = [];
  const books = new Map<string, BookIndex>();
  const notes: Clipping[] = [];
  const noteKeys = new Set<string>();
  // Shorter highlights that a longer one made later holds, beyond the one it replaced.
  const gone = new Set<number>();
  for (const c of clippings) {
    if (c.type === "bookmark" || !c.text || (c.type === "highlight" && isKindleMessage(c.text.trim()))) continue;
    const book = bookOf(c);
    // Compared as the importer compares them: spacing kept where symbols carry meaning (spec 25).
    const t = sameText(c.text);
    if (c.type === "note") {
      // The same note at another location, or on another printed page, is another note.
      const key = `${book}\u0000${t}\u0000${c.location?.[0] ?? ""}\u0000${c.page ?? ""}`;
      if (!noteKeys.has(key)) {
        noteKeys.add(key);
        notes.push(c);
      }
      continue;
    }
    let idx = books.get(book);
    if (!idx) books.set(book, (idx = { exact: new Map(), near: new Map(), byPage: new Map() }));
    const page = c.page;
    // The same words are the same highlight only in the same place ("Never give up." on two pages is two).
    let i = (idx.exact.get(t) ?? []).find((j) => samePlace(highlights[j], c));
    if (i === undefined) {
      // Extended (one holds the other) where the locations overlap, or with no locations, on one printed
      // page. With neither, nothing says where it is, so only the exact same text is the same highlight.
      const candidates = c.location ? [...new Set(bucketsOf(c.location).flatMap((b) => idx!.near.get(b) ?? []))] : page !== undefined ? (idx.byPage.get(page) ?? []) : [];
      const here = candidates.filter((j) => {
        const h = highlights[j];
        return !gone.has(j) && ((overlaps(h.location, c.location) && pageAgrees(h, c)) || (!h.location && !c.location && page !== undefined && h.page === page));
      });
      // Already held by a saved highlight; otherwise it may hold several shorter ones (two separate
      // highlights, then one selection over both): it replaces the first and the others go.
      i = here.find((j) => holdsWords(squashed[j], t));
      if (i === undefined) {
        const held = here.filter((j) => holdsWords(t, squashed[j])).sort((a, b) => a - b);
        i = held[0];
        for (const j of held.slice(1)) {
          gone.add(j);
          const rest = (idx.exact.get(squashed[j]) ?? []).filter((x) => x !== j);
          if (rest.length) idx.exact.set(squashed[j], rest);
          else idx.exact.delete(squashed[j]);
        }
      }
    }
    if (i === undefined) {
      i = highlights.push(c) - 1;
      squashed.push(t);
    } else if (t.length > squashed[i].length) {
      const old = squashed[i];
      const rest = (idx.exact.get(old) ?? []).filter((j) => j !== i);
      if (rest.length) idx.exact.set(old, rest);
      else idx.exact.delete(old);
      highlights[i] = c;
      squashed[i] = t;
    } else continue;
    const same = idx.exact.get(t);
    if (!same) idx.exact.set(t, [i]);
    else if (!same.includes(i)) same.push(i);
    if (c.location) for (const b of bucketsOf(c.location)) addTo(idx.near, b, i);
    else if (page !== undefined) addTo(idx.byPage, page, i);
  }
  // Each note goes after the first highlight of its book whose locations hold it, or with no locations
  // (a PDF), the first highlight on its printed page.
  const after = new Map<number, Clipping[]>();
  const loose: Clipping[] = [];
  for (const n of notes) {
    const idx = books.get(bookOf(n));
    const at = n.location?.[0];
    const host =
      idx && at !== undefined
        ? (idx.near.get(Math.floor(at / BUCKET)) ?? [])
            .filter((j) => {
              const loc = highlights[j].location;
              return !gone.has(j) && !!loc && at >= loc[0] && at <= loc[1] && pageAgrees(highlights[j], n);
            })
            .sort((a, b) => a - b)[0]
        : idx && n.page !== undefined
          ? (idx.byPage.get(n.page) ?? []).filter((j) => !gone.has(j) && !highlights[j].location).sort((a, b) => a - b)[0]
          : undefined;
    if (host === undefined) loose.push(n);
    else after.set(host, [...(after.get(host) ?? []), n]);
  }
  const ordered: Clipping[] = [];
  highlights.forEach((h, i) => {
    if (!gone.has(i)) ordered.push(h, ...(after.get(i) ?? []));
  });
  ordered.push(...loose);
  return ordered.map((c, i) => ({
    kind: "note",
    text: c.text,
    suggestedTitle: c.title,
    suggestedAuthor: c.author,
    verbatim: c.type === "highlight",
    pageNumber: c.page,
    kindleLocation: c.location,
    // Every page of a Kindle file is from a book, notes too: its identity for import duplicates (spec 25).
    sourceBook: bookKey(c.title, c.author),
    sourceIndex: i + 1,
  }));
}
