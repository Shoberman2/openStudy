// Triage for a big inbox (spec 23): which suggested study sets are sure enough to file in one
// action, and which need a look first. Wraps `groupPages` without changing how it groups.
import type { BuildResult } from "./builder";
import { FILE_KINDS, findCourseCode, groupPages, LOOSE_NOTES, normalizeKey, pageAuthor, UNSORTED, type GroupPage } from "./grouping";
import { authorsConflict, nameKey, titlesMatch } from "./identity";
import { asidePages } from "./importance";
import type { IdeaChoice, LaterHold, Library, Page, WebStudy } from "./types";

export type TriageGroup = { key: string; title: string; author?: string; pageIds: string[] };

/**
 * Why a set needs a look: `unsorted` (no name), `photos` (a pile of photos by time taken), `guess`
 * (some pages joined by their wording, not by a name, file, note or shared header), `author`
 * (the matching study set has another author), `several` (more than one study set could take it),
 * `mixed` (its pages name different authors, or different course codes in their headers).
 */
export type TriageReason = "unsorted" | "photos" | "guess" | "author" | "several" | "mixed";
export type Triage = { strength: "strong" } | { strength: "uncertain"; reason: TriageReason };

/** The group each page would form from its own unit (its file or note, or itself) with nothing else around. */
function soloGroups(pages: GroupPage[]): Map<string, { key: string; title: string }> {
  const units = new Map<string, GroupPage[]>();
  for (const p of pages) {
    const k = p.noteId ? `n:${p.noteId}` : p.sourceName && p.kind && FILE_KINDS.has(p.kind) ? `f:${p.sourceName}` : `p:${p.id}`;
    const u = units.get(k) ?? [];
    u.push(p);
    units.set(k, u);
  }
  const out = new Map<string, { key: string; title: string }>();
  for (const u of units.values()) for (const g of groupPages(u)) for (const id of g.pageIds) out.set(id, { key: g.key, title: g.title });
  return out;
}

/** Sort each suggested set into sure (filed in one action) or needing a look. */
export function triageGroups(groups: TriageGroup[], pagesById: Map<string, GroupPage>, projects: { title: string; author?: string }[]): Map<string, Triage> {
  const all = groups.flatMap((g) => g.pageIds.map((id) => pagesById.get(id)).filter((p): p is GroupPage => !!p));
  const solo = soloGroups(all);
  const out = new Map<string, Triage>();
  for (const g of groups) {
    const title = g.title.trim();
    // By its title: a set the learner renamed on Sort is judged by its pages, not its first suggestion.
    if (!title || title === UNSORTED || title === LOOSE_NOTES) {
      out.set(g.key, { strength: "uncertain", reason: "unsorted" });
      continue;
    }
    const pages = g.pageIds.map((id) => pagesById.get(id)).filter((p): p is GroupPage => !!p);
    // A photo pile, unless the learner has named its pages since (renamed on Sort).
    if (g.key.startsWith("p:") && !(pages.length && pages.every((p) => p.suggestedTitle && titlesMatch(p.suggestedTitle, title)))) {
      out.set(g.key, { strength: "uncertain", reason: "photos" });
      continue;
    }
    const headers = new Map<string, number>();
    for (const p of pages) {
      const k = normalizeKey(p.header);
      if (k) headers.set(k, (headers.get(k) ?? 0) + 1);
    }
    const named = (p: GroupPage) => {
      const s = solo.get(p.id);
      if (!s) return false;
      if (s.key === g.key) return true;
      // Merged with a same-named set (spec 10.4), or renamed on Sort: its own name still matches.
      if (s.key !== "unsorted" && !s.key.startsWith("p:") && titlesMatch(s.title, title)) return true;
      const h = normalizeKey(p.header);
      // Screenshots grouped by a running header that at least two of them share.
      return !!h && (headers.get(h) ?? 0) >= 2 && g.key === `t:${h}`;
    };
    if (!pages.length || !pages.every(named)) {
      out.set(g.key, { strength: "uncertain", reason: "guess" });
      continue;
    }
    // Same title, different books or courses: "Atomic Habits" by two authors, or "BIO 101" and "BIO 102"
    // headers (header keys drop digits, since page numbers vary).
    const authors = [...new Set(pages.map(pageAuthor).filter((a): a is string => !!a))];
    const codes = new Set(pages.map((p) => (p.header ? findCourseCode(p.header)?.code : undefined)).filter(Boolean));
    if (codes.size > 1 || authors.some((a, i) => authors.slice(i + 1).some((b) => authorsConflict(a, b)))) {
      out.set(g.key, { strength: "uncertain", reason: "mixed" });
      continue;
    }
    // A set named by a folder or album is filed only into a study set of exactly its name (spec 47).
    const byName = pages.some((p) => p.setFrom);
    const sameTitle = projects.filter((p) => (byName ? nameKey(p.title) === nameKey(title) : titlesMatch(p.title, title)));
    const fits = byName ? sameTitle : sameTitle.filter((p) => !authorsConflict(p.author, g.author));
    if (fits.length > 1) out.set(g.key, { strength: "uncertain", reason: "several" });
    else if (sameTitle.length && !fits.length) out.set(g.key, { strength: "uncertain", reason: "author" });
    else out.set(g.key, { strength: "strong" });
  }
  return out;
}

/** What a learner reads for a set that needs a look. */
export const REASON_COPY: Record<TriageReason, string> = {
  unsorted: "These pages have no clear name yet.",
  photos: "Photos grouped by when they were taken.",
  guess: "Some pages were matched by their wording, not by a name.",
  author: "A study set with this title has a different author.",
  several: "More than one study set could take these pages.",
  mixed: "These pages name different authors or courses.",
};

/** Pages a large set is first built from; the rest wait for Find more ideas. */
export const STARTER_PAGES = 12;

/**
 * The starter bite of a set: a book's pages with its ideas before the pages around them (`aside`:
 * contents, notes, index, spec 44), and within each, pages holding starred ideas first (spec 23).
 */
export function starterPageIds(pageIds: string[], starredPages: Set<string> = new Set(), limit = STARTER_PAGES, aside: Set<string> = new Set()): string[] {
  if (pageIds.length <= limit) return pageIds.slice();
  const tier = (id: string) => (aside.has(id) ? 2 : 0) + (starredPages.has(id) ? 0 : 1);
  const picked = new Set(
    pageIds
      .map((id, i) => ({ id, i }))
      .sort((a, b) => tier(a.id) - tier(b.id) || a.i - b.i)
      .slice(0, limit)
      .map((x) => x.id),
  );
  // Kept in reading order, so lessons follow the source.
  return pageIds.filter((id) => picked.has(id));
}

/** The page an idea key belongs to (`<pageId>:<target>`). */
export const ideaPage = (key: string) => key.slice(0, key.indexOf(":"));

const web = (lib: Library): WebStudy => lib.webStudy ?? { schema: 1 };

/** Maps keyed by page id read and write own entries only: "constructor" or "__proto__" is an id like any other. */
const has = (m: object | undefined, k: string) => !!m && Object.prototype.hasOwnProperty.call(m, k);
const get = <V>(m: Record<string, V> | undefined, k: string): V | undefined => (has(m, k) ? m![k] : undefined);
const put = <V>(m: Record<string, V>, k: string, v: V) => Object.defineProperty(m, k, { value: v, enumerable: true, writable: true, configurable: true });

/** Star, Skip or clear (Undo) an idea. Never touches a card or its schedule. */
export function decideIdea(lib: Library, key: string, d: IdeaChoice["d"] | null, now: Date = new Date()): Library {
  const choices = { ...(web(lib).choices ?? {}) };
  if (d) put(choices, key, { d, at: now.toISOString() });
  else if (has(choices, key)) delete choices[key];
  else return lib;
  return { ...lib, webStudy: { ...web(lib), schema: 1, choices } };
}

/** Pages put aside with Save for later. */
export function laterPageIds(lib: Library): Set<string> {
  return new Set(Object.keys(web(lib).later ?? {}));
}

/** Save inbox pages for later. Pages already filed into a set are left alone. */
export function saveForLater(lib: Library, pageIds: string[], now: Date = new Date()): Library {
  const inbox = new Set(lib.pages.filter((p) => p.projectId === null).map((p) => p.id));
  const add = pageIds.filter((id) => inbox.has(id) && !has(web(lib).later, id));
  if (!add.length) return lib;
  const hold: LaterHold = { at: now.toISOString() };
  const later = { ...(web(lib).later ?? {}) };
  for (const id of add) put(later, id, hold);
  return { ...lib, webStudy: { ...web(lib), schema: 1, later } };
}

/** Back to the inbox: every saved page, or the ones given. Entries for pages that are gone are cleared too. */
export function restoreToInbox(lib: Library, pageIds?: string[]): Library {
  const current = web(lib).later ?? {};
  const keys = pageIds ?? Object.keys(current);
  const later = { ...current };
  let changed = false;
  for (const id of keys)
    if (has(later, id)) {
      delete later[id];
      changed = true;
    }
  return changed ? { ...lib, webStudy: { ...web(lib), schema: 1, later } } : lib;
}

/** Inbox pages still to sort: unassigned and not saved for later. */
export function sortablePages(lib: Library) {
  const later = web(lib).later ?? {};
  return lib.pages.filter((p) => p.projectId === null && !has(later, p.id));
}

/** Saved-for-later pages that are still in the inbox. */
export function savedPages(lib: Library) {
  const later = web(lib).later ?? {};
  return lib.pages.filter((p) => p.projectId === null && has(later, p.id));
}

/** Filed pages a set has not been built from yet (spec 23): its next bites. */
export function unbuiltPageIds(lib: Library, projectId: string): string[] {
  const waiting = web(lib).unbuilt ?? {};
  // A page an assistant has read gave its themes already (spec 54): the app's rules never build from it after.
  const read = new Set(lib.projects.find((p) => p.id === projectId)?.written ?? []);
  return lib.pages.filter((p) => p.projectId === projectId && get(waiting, p.id)?.projectId === projectId && !read.has(p.id)).map((p) => p.id);
}

/** Records the pages a set was filed with but not built from. */
export function markUnbuilt(lib: Library, projectId: string, pageIds: string[], now: Date = new Date()): Library {
  if (!pageIds.length) return lib;
  const unbuilt = { ...(web(lib).unbuilt ?? {}) };
  for (const id of pageIds) put(unbuilt, id, { projectId, at: now.toISOString() });
  return { ...lib, webStudy: { ...web(lib), schema: 1, unbuilt } };
}

/** Clears pages from the waiting list once they are built (or gone). */
export function markBuilt(lib: Library, pageIds: string[]): Library {
  const current = web(lib).unbuilt ?? {};
  const unbuilt = { ...current };
  let changed = false;
  for (const id of pageIds)
    if (has(unbuilt, id)) {
      delete unbuilt[id];
      changed = true;
    }
  return changed ? { ...lib, webStudy: { ...web(lib), schema: 1, unbuilt } } : lib;
}

/**
 * Which of a set's pages can still be filed, read from the stored library when the change is made
 * (spec 23): pages another tab filed, saved for later or deleted meanwhile are left out. Null when
 * none are left. `whole` says every page of the starter bite is still free.
 */
export function freeToFile(lib: Library, pageIds: string[], starter: string[]): { ids: string[]; bite: Set<string>; rest: string[]; whole: boolean } | null {
  const free = new Set(sortablePages(lib).map((p) => p.id));
  const ids = pageIds.filter((id) => free.has(id));
  if (!ids.length) return null;
  const bite = new Set(starter.filter((id) => free.has(id)));
  // Every page it was built from was filed, moved or deleted meanwhile: there is nothing to file it with.
  if (!bite.size) return null;
  return { ids, bite, rest: ids.filter((id) => !bite.has(id)), whole: bite.size === starter.length };
}

/** A build keeps only what came from pages it may use; with part of the bite gone, drafts with no page go too. */
export function restrictBuild(result: BuildResult, keep: Set<string>, whole: boolean): BuildResult {
  const ok = (id?: string) => (id ? keep.has(id) : whole);
  if (whole && result.lessons.every((l) => isTopic(l) && l.cards.every((c) => ok(c.pageId)) && (l.pictures ?? []).every((p) => ok(p.pageId))) && result.quotes.every((q) => ok(q.pageId)))
    return result;
  return {
    lessons: result.lessons
      .map((l) => ({ ...l, cards: l.cards.filter((c) => ok(c.pageId)), pictures: l.pictures?.filter((p) => ok(p.pageId)) }))
      .filter((l) => l.cards.length || l.pictures?.length),
    quotes: result.quotes.filter((q) => ok(q.pageId)),
  };
}

/** A lesson draft that makes a topic: one with cards or pictures to study (an empty one is dropped). */
export const isTopic = (l: BuildResult["lessons"][number]) => l.cards.length > 0 || (l.pictures?.length ?? 0) > 0;

/**
 * Builds a set's starter bite (spec 23). A bite whose pages give no topic doubles, starred pages still
 * first, until one does or it holds the whole set: a set never opens empty while its pages hold usable
 * notes, and a thin start costs only a few more builds.
 */
export async function buildStarter<R extends { result: BuildResult }>(
  pageIds: string[],
  starredPages: Set<string>,
  build: (ids: string[]) => Promise<R>,
  limit = STARTER_PAGES,
  aside: Set<string> = new Set(),
): Promise<R & { ids: string[] }> {
  for (let n = limit; ; n *= 2) {
    const ids = starterPageIds(pageIds, starredPages, n, aside);
    const r = await build(ids);
    if (r.result.lessons.some(isTopic) || ids.length >= pageIds.length) return { ...r, ids };
  }
}

/** Pages that gained a card in a change: what was saved, after duplicates of existing cards were dropped. */
export function pagesGained(before: Library, after: Library): Set<string> {
  const had = new Set(before.cards.map((c) => c.id));
  return new Set(after.cards.filter((c) => !had.has(c.id) && c.pageId).map((c) => c.pageId!));
}

/** The pages a build has anything from: cards, pictures or quotes. */
export function pagesUsed(result: BuildResult): Set<string> {
  const ids = new Set<string>();
  for (const l of result.lessons) {
    for (const c of l.cards) if (c.pageId) ids.add(c.pageId);
    for (const p of l.pictures ?? []) if (p.pageId) ids.add(p.pageId);
  }
  for (const q of result.quotes) if (q.pageId) ids.add(q.pageId);
  return ids;
}

/** Reading order for a set's waiting pages: by file and its page order, then printed page number, then time added. */
export function readingOrder<T extends Pick<Page, "sourceName" | "sourceIndex" | "pageNumber" | "createdAt">>(pages: T[]): T[] {
  return pages
    .map((p, i) => ({ p, i }))
    .sort(
      (a, b) =>
        (a.p.sourceName ?? "").localeCompare(b.p.sourceName ?? "") ||
        (a.p.sourceIndex ?? 0) - (b.p.sourceIndex ?? 0) ||
        (a.p.pageNumber ?? 0) - (b.p.pageNumber ?? 0) ||
        a.p.createdAt.localeCompare(b.p.createdAt) ||
        a.i - b.i,
    )
    .map((x) => x.p);
}

/**
 * The next bite Find more ideas builds for a set: its waiting pages in reading order, at most 12. In a
 * book set, pages holding its ideas come before its contents, notes or index (spec 44).
 */
export function nextBite(lib: Library, projectId: string, limit = STARTER_PAGES): string[] {
  const waiting = new Set(unbuiltPageIds(lib, projectId));
  const ordered = readingOrder(lib.pages.filter((p) => waiting.has(p.id)));
  const type = lib.projects.find((p) => p.id === projectId)?.type;
  const aside = type === "class" ? new Set<string>() : asidePages(ordered);
  // The same order as the starter: ideas before the pages around them, starred first within each.
  const starred = new Set(
    Object.entries(web(lib).choices ?? {})
      .filter(([, c]) => c.d === "star")
      .map(([k]) => ideaPage(k)),
  );
  return starterPageIds(
    ordered.map((p) => p.id),
    starred,
    limit,
    aside,
  );
}

/**
 * Smart Organize's definitions (spec 10.2) written onto the pages as they are stored now: a word still
 * without a definition gets the one found, and nothing else on the page changes.
 */
export function fillDefinitions(lib: Library, defined: Page[]): { lib: Library; count: number } {
  const found = new Map<string, Map<string, string>>();
  for (const p of defined) {
    const defs = new Map<string, string>();
    for (const w of p.words ?? []) if (w.definition?.trim()) defs.set(w.term.toLowerCase(), w.definition);
    if (defs.size) found.set(p.id, defs);
  }
  let count = 0;
  const pages = lib.pages.map((p) => {
    const defs = found.get(p.id);
    if (!defs || !p.words?.some((w) => !w.definition && defs.has(w.term.toLowerCase()))) return p;
    const words = p.words.map((w) => {
      const d = w.definition ? undefined : defs.get(w.term.toLowerCase());
      if (!d) return w;
      count++;
      return { ...w, definition: d };
    });
    return { ...p, words };
  });
  return count ? { lib: { ...lib, pages }, count } : { lib, count: 0 };
}

/**
 * Sort's edits written onto the inbox pages of the sets they touched (suggestedTitle / suggestedAuthor,
 * which grouping reads first), so a reload rebuilds the sets the learner arranged (spec 23). Only what
 * changed is written: a new title keeps each page's own author, so pages naming different authors
 * still need a look; setting the author settles it for the whole set. `authorFor`: pages that take
 * their set's author anyway (a page moved into it).
 */
export function nameGroupPages(
  lib: Library,
  groups: { title: string; author: string; pageIds: string[] }[],
  fields: { title?: boolean; author?: boolean },
  authorFor: Set<string> = new Set(),
): Library {
  const assign = new Map<string, { title?: string; author?: string }>();
  for (const g of groups) for (const id of g.pageIds) assign.set(id, { title: g.title.trim() || undefined, author: g.author.trim() || undefined });
  return {
    ...lib,
    pages: lib.pages.map((p) => {
      const a = assign.get(p.id);
      if (!a || p.projectId !== null) return p;
      const out = { ...p };
      if (fields.title) out.suggestedTitle = a.title;
      if (fields.author || authorFor.has(p.id)) out.suggestedAuthor = a.author;
      return out;
    }),
  };
}
