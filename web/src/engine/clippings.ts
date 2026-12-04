// Kindle highlights (spec 25): "My Clippings.txt" from a Kindle's documents folder. Pure: text in,
// page drafts out. Each highlight is an exact quote from its book; a note is the reader's own words.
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

const SEPARATOR = /^={10}\s*$/m;
const META = /^-\s/;
const BOM = /﻿/g;

/** Looks like a Kindle clippings file: entries separated by ten equals signs, each with a "- Your ..." line. */
export function isKindleClippings(text: string): boolean {
  if (!SEPARATOR.test(text)) return false;
  const first = text.replace(BOM, "").replace(/\r\n?/g, "\n").split(/^={10}\s*$/m)[0];
  const lines = first.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.length >= 2 && META.test(lines[1]) && /\|/.test(lines[1]);
}

/** "Clear, James" -> "James Clear"; anything else is kept as written. */
function authorName(raw: string): string {
  const parts = raw.split(",").map((s) => s.trim());
  return parts.length === 2 && parts[0] && parts[1] && !/\s/.test(parts[0]) ? `${parts[1]} ${parts[0]}` : raw.trim();
}

function kindOf(meta: string): Clipping["type"] {
  // English first; the other words are what Kindles in German, French, Spanish, Italian and Portuguese write.
  if (/bookmark|lesezeichen|signet|marcador|segnalibro/i.test(meta)) return "bookmark";
  if (/\bnote\b|notiz|\bnota\b|remarque/i.test(meta)) return "note";
  return "highlight";
}

/** "345-48" is Kindle shorthand for 345 to 348. */
function locationOf(meta: string): [number, number] | undefined {
  const m = meta.match(/(?:location|loc\.?|position|posici[oó]n|posizione|posi[cç][aã]o)\s*(\d+)(?:\s*-\s*(\d+))?/i);
  if (!m) return undefined;
  const start = Number(m[1]);
  let end = m[2] ? Number(m[2]) : start;
  if (m[2] && end < start && m[2].length < m[1].length) end = Number(m[1].slice(0, m[1].length - m[2].length) + m[2]);
  return [start, Math.max(start, end)];
}

export function parseKindleClippings(raw: string): Clipping[] {
  const text = raw.replace(BOM, "").replace(/\r\n?/g, "\n");
  const out: Clipping[] = [];
  for (const block of text.split(/^={10}\s*$/m)) {
    const lines = block.split("\n");
    while (lines.length && !lines[0].trim()) lines.shift();
    if (lines.length < 2 || !META.test(lines[1].trim())) continue;
    const head = lines[0].trim();
    const meta = lines[1].trim();
    const body = lines
      .slice(2)
      .join("\n")
      .replace(/[ \t]+\n/g, "\n")
      .trim();
    const m = head.match(/^(.*\S)\s*\(([^()]*)\)\s*$/);
    const page = meta.match(/\b(?:page|seite|p[aá]gina|pagina)\s+(\d+)/i);
    out.push({
      title: (m ? m[1] : head).trim(),
      author: m && m[2].trim() ? authorName(m[2]) : undefined,
      type: kindOf(meta),
      page: page ? Number(page[1]) : undefined,
      location: locationOf(meta),
      text: body,
    });
  }
  return out;
}

const overlaps = (a?: [number, number], b?: [number, number]) => !!a && !!b && a[0] <= b[1] && b[0] <= a[1];
const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Pages for the clippings: one per highlight (exact wording, so it can be learned as a quote) and one
 * per note (the reader's own words), titled by book. Bookmarks and empty entries are left out. A
 * highlight that was extended or re-made keeps only its longest version, and a note follows the
 * highlight at its location.
 */
export function clippingsToPages(clippings: Clipping[]): PageDraft[] {
  const highlights: Clipping[] = [];
  const notes: Clipping[] = [];
  for (const c of clippings) {
    if (c.type === "bookmark" || !c.text) continue;
    if (c.type === "note") {
      if (!notes.some((n) => n.title === c.title && squash(n.text) === squash(c.text) && n.location?.[0] === c.location?.[0])) notes.push(c);
      continue;
    }
    const t = squash(c.text);
    const i = highlights.findIndex((h) => {
      if (h.title !== c.title) return false;
      const k = squash(h.text);
      if (k === t) return true;
      // Extended (one holds the other) where the locations overlap, or with no locations to compare.
      return (k.includes(t) || t.includes(k)) && (overlaps(h.location, c.location) || (!h.location && !c.location));
    });
    if (i < 0) highlights.push(c);
    else if (squash(c.text).length > squash(highlights[i].text).length) highlights[i] = c;
  }
  const ordered: Clipping[] = [];
  const placed = new Set<Clipping>();
  for (const h of highlights) {
    ordered.push(h);
    for (const n of notes)
      if (!placed.has(n) && n.title === h.title && n.location && h.location && n.location[0] >= h.location[0] && n.location[0] <= h.location[1]) {
        ordered.push(n);
        placed.add(n);
      }
  }
  for (const n of notes) if (!placed.has(n)) ordered.push(n);
  return ordered.map((c, i) => ({
    kind: "note",
    text: c.text,
    suggestedTitle: c.title,
    suggestedAuthor: c.author,
    verbatim: c.type === "highlight" ? true : undefined,
    pageNumber: c.page,
    sourceIndex: i + 1,
  }));
}
