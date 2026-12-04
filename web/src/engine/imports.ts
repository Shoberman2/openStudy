// Committing imported pages (spec 21): duplicates are checked against what is stored at that
// moment, and a file's hash is remembered with the pages it produced.
import { dropDuplicates, keepSourceBook } from "./dedupe";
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
export type CommitResult = {
  lib: Library;
  added: Page[];
  /** Inbox highlights made longer in place by this save (spec 25). */
  extended?: number;
  duplicates: number;
  already: boolean;
  /** Pages skipped because an earlier, unfinished import of this file saved those positions. */
  resumed: number;
  /** This file's pages in the library after the save (0 without a hash). */
  recorded: number;
};

/** Thrown when a Reset (in any tab) happened after an import started: it stops instead of saving. */
export const IMPORT_STOPPED = "Import stopped";

/**
 * Adds pages that are not duplicates of the library or of each other. A save is skipped whole when
 * the same bytes already finished importing and their pages are still here (another tab got there
 * first); the caller then stops reading the file. Kept pages are recorded under the file's hash; the
 * record stays partial until the last save, and a later attempt at a half-read file skips the page
 * positions already saved instead of saving them twice.
 */
export function commitPages(lib: Library, pages: Page[], src: ImportSource = {}, now: Date = new Date()): CommitResult {
  const { hash, final = true } = src;
  const text = pages.filter((p) => p.text.trim());
  if (hash && alreadyImported(lib, hash)) return { lib, added: [], duplicates: text.length, already: true, resumed: 0, recorded: 0 };
  const rec = hash ? lib.webStudy?.imports?.[hash] : undefined;
  // A finished record whose pages were all deleted is stale; an unfinished one is picked up.
  const live = new Set(lib.pages.map((p) => p.id));
  const prior = rec?.partial ? rec.pageIds.filter((id) => live.has(id)) : [];
  const priorSet = new Set(prior);
  const savedAt = new Set(lib.pages.filter((p) => priorSet.has(p.id) && p.sourceIndex !== undefined).map((p) => p.sourceIndex));
  const incoming = text.filter((p) => p.sourceIndex === undefined || !savedAt.has(p.sourceIndex));
  const dropped = dropDuplicates(lib.pages, incoming);
  const { duplicates, extended } = dropped;
  // Each new page keeps the book its source named, so renaming the group on Sort does not make the
  // same highlights new on the next import (spec 25).
  const fresh = dropped.fresh.map(keepSourceBook);
  // An inbox highlight that a new one extends takes its text in place (spec 25): same page, same id,
  // so whatever was decided about it (Save for later) still holds.
  const longer = new Map(extended.map((e) => [e.id, e.page]));
  const stored = longer.size
    ? lib.pages.map((p) => {
        const n = longer.get(p.id);
        return n ? { ...p, text: n.text, kindleLocation: n.kindleLocation, pageNumber: n.pageNumber ?? p.pageNumber } : p;
      })
    : lib.pages;
  let next: Library = fresh.length || longer.size ? { ...lib, pages: [...stored, ...fresh] } : lib;
  const pageIds = [...new Set([...prior, ...fresh.map((p) => p.id), ...longer.keys()])];
  if (hash && (pageIds.length || rec)) {
    const imports = { ...(next.webStudy?.imports ?? {}) };
    if (pageIds.length) imports[hash] = { pageIds, at: now.toISOString(), ...(final ? {} : { partial: true as const }) };
    else delete imports[hash];
    next = { ...next, webStudy: { schema: 1, ...(next.webStudy ?? {}), imports } };
  }
  return { lib: next, added: fresh, extended: longer.size, duplicates, already: false, resumed: text.length - incoming.length, recorded: hash ? pageIds.length : 0 };
}
