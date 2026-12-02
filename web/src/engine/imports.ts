// Committing imported pages (spec 21): duplicates are checked against what is stored at that
// moment, and a file's hash is remembered with the pages it produced.
import { dropDuplicates } from "./dedupe";
import type { Library, Page } from "./types";

/** A file finished importing before and at least one of its pages is still in the library. */
export function alreadyImported(lib: Library, hash: string): boolean {
  const rec = lib.webStudy?.imports?.[hash];
  if (!rec || rec.partial || !rec.pageIds.length) return false;
  const ids = new Set(rec.pageIds);
  return lib.pages.some((p) => ids.has(p.id));
}

export type ImportSource = {
  hash?: string;
  /** 0 for a file's first save; long PDFs save in chunks. */
  chunk?: number;
  /** The file's last save: the import is complete. Single-save files pass true. */
  final?: boolean;
};
export type CommitResult = { lib: Library; added: Page[]; duplicates: number; already: boolean };

/**
 * Adds pages that are not duplicates of the library or of each other. A save is skipped whole when
 * the same bytes already finished importing (another tab got there first); the caller then stops
 * reading the file. Kept pages are recorded under the file's hash; the record stays partial until
 * the last save, so a retry of a half-read PDF reads the rest instead of reporting it as added.
 */
export function commitPages(lib: Library, pages: Page[], src: ImportSource = {}, now: Date = new Date()): CommitResult {
  const { hash, chunk = 0, final = true } = src;
  const text = pages.filter((p) => p.text.trim());
  if (hash && chunk === 0 && alreadyImported(lib, hash)) return { lib, added: [], duplicates: text.length, already: true };
  // A later save of a long PDF whose import another tab finished in the meantime adds nothing more.
  const done = hash ? lib.webStudy?.imports?.[hash] : undefined;
  if (hash && chunk > 0 && done && !done.partial) return { lib, added: [], duplicates: text.length, already: true };
  const { fresh, duplicates } = dropDuplicates(lib.pages, text);
  let next: Library = fresh.length ? { ...lib, pages: [...lib.pages, ...fresh] } : lib;
  const rec = hash ? lib.webStudy?.imports?.[hash] : undefined;
  if (hash && (fresh.length || rec?.partial)) {
    const live = new Set(next.pages.map((p) => p.id));
    const pageIds = [...new Set([...(rec?.pageIds ?? []), ...fresh.map((p) => p.id)])].filter((id) => live.has(id));
    const imports = { ...(next.webStudy?.imports ?? {}) };
    if (pageIds.length) imports[hash] = { pageIds, at: now.toISOString(), ...(final ? {} : { partial: true as const }) };
    else delete imports[hash];
    next = { ...next, webStudy: { schema: 1, ...(next.webStudy ?? {}), imports } };
  }
  return { lib: next, added: fresh, duplicates, already: false };
}
