// Save from Apple Books (spec 20): text shared or copied from Books becomes inbox pages,
// one per excerpt, grouped by the book named in its footer.
import { dropDuplicates, keepSourceBook } from "./dedupe";
import { logEvent } from "./library";
import { parseNotes } from "./notes";
import type { Library, Page } from "./types";
import { newId } from "./util";

/** Pages for a shared or pasted blob. Without a Books footer the whole text is one page. */
export function excerptPages(text: string, now: Date = new Date(), id: () => string = () => newId()): Page[] {
  const raw = text.replace(/\r\n?/g, "\n").trim();
  if (!raw) return [];
  const parsed = parseNotes(raw);
  const list = parsed.some((p) => p.verbatim) ? parsed : [{ text: raw.replace(/^[“"]+|[”"]+$/g, "").replace(/\s*\n\s*/g, " ").trim(), verbatim: false, suggestedTitle: undefined, suggestedAuthor: undefined }];
  return list
    .filter((p) => p.text.trim())
    .map((p) => ({
      id: id(),
      projectId: null,
      kind: "note" as const,
      text: p.text,
      suggestedTitle: p.suggestedTitle,
      suggestedAuthor: p.suggestedAuthor,
      verbatim: p.verbatim || undefined,
      createdAt: now.toISOString(),
    }));
}

export type SavedExcerpts = { lib: Library; added: Page[]; duplicates: number };

/** Add the excerpts to the inbox, skipping ones already saved (same dedupe as Add notes). */
export function saveExcerpts(lib: Library, text: string, via: "link" | "paste", now: Date = new Date()): SavedExcerpts {
  const pages = excerptPages(text, now);
  if (!pages.length) return { lib, added: [], duplicates: 0 };
  const dropped = dropDuplicates(lib.pages, pages);
  // The book it came from stays with the page, so renaming its group in Sort does not make a re-share new.
  const fresh = dropped.fresh.map(keepSourceBook);
  const duplicates = dropped.duplicates;
  const next = { ...lib, pages: [...lib.pages, ...fresh] };
  return { lib: logEvent(next, "import", { kind: "books_excerpt", via, count: fresh.length, duplicates }, now), added: fresh, duplicates };
}

/** The text a Shortcut put in the link: /app/excerpt#t=<encoded>. The fragment never reaches the server. */
export function excerptFromHash(hash: string): string | null {
  // Not URLSearchParams: it reads "+" as a space, which would break "C++" or "1 + 1".
  const m = hash.match(/^#?(?:.*&)?t=([^&]*)/);
  if (!m) return null;
  let t: string;
  try {
    t = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return t.trim() ? t : null;
}
