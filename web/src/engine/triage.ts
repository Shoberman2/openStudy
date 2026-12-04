// Triage for a big inbox (spec 23): which suggested study sets are sure enough to file in one
// action, and which need a look first. Wraps `groupPages` without changing how it groups.
import { FILE_KINDS, groupPages, LOOSE_NOTES, normalizeKey, UNSORTED, type GroupPage } from "./grouping";
import { authorsConflict, titlesMatch } from "./identity";
import type { IdeaChoice, LaterHold, Library, WebStudy } from "./types";

export type TriageGroup = { key: string; title: string; author?: string; pageIds: string[] };

/**
 * Why a set needs a look: `unsorted` (no name), `photos` (a pile of photos by time taken), `guess`
 * (some pages joined by their wording, not by a name, file, note or shared header), `author`
 * (the matching study set has another author), `several` (more than one study set could take it).
 */
export type TriageReason = "unsorted" | "photos" | "guess" | "author" | "several";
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
    if (!title || title === UNSORTED || title === LOOSE_NOTES || g.key === "unsorted") {
      out.set(g.key, { strength: "uncertain", reason: "unsorted" });
      continue;
    }
    if (g.key.startsWith("p:")) {
      out.set(g.key, { strength: "uncertain", reason: "photos" });
      continue;
    }
    const pages = g.pageIds.map((id) => pagesById.get(id)).filter((p): p is GroupPage => !!p);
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
    const sameTitle = projects.filter((p) => titlesMatch(p.title, title));
    const fits = sameTitle.filter((p) => !authorsConflict(p.author, g.author));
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
};

/** Pages a large set is first built from; the rest wait for Find more ideas. */
export const STARTER_PAGES = 12;

/** The starter bite of a set: pages holding starred ideas first, then the rest in reading order. */
export function starterPageIds(pageIds: string[], starredPages: Set<string> = new Set(), limit = STARTER_PAGES): string[] {
  if (pageIds.length <= limit) return pageIds.slice();
  const first = pageIds.filter((id) => starredPages.has(id));
  const rest = pageIds.filter((id) => !starredPages.has(id));
  const picked = new Set([...first, ...rest].slice(0, limit));
  // Kept in reading order, so lessons follow the source.
  return pageIds.filter((id) => picked.has(id));
}

/** The page an idea key belongs to (`<pageId>:<target>`). */
export const ideaPage = (key: string) => key.slice(0, key.indexOf(":"));

const web = (lib: Library): WebStudy => lib.webStudy ?? { schema: 1 };

/** Star, Skip or clear (Undo) an idea. Never touches a card or its schedule. */
export function decideIdea(lib: Library, key: string, d: IdeaChoice["d"] | null, now: Date = new Date()): Library {
  const choices = { ...(web(lib).choices ?? {}) };
  if (d) choices[key] = { d, at: now.toISOString() };
  else if (key in choices) delete choices[key];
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
  const add = pageIds.filter((id) => inbox.has(id) && !web(lib).later?.[id]);
  if (!add.length) return lib;
  const hold: LaterHold = { at: now.toISOString() };
  const later = { ...(web(lib).later ?? {}) };
  for (const id of add) later[id] = hold;
  return { ...lib, webStudy: { ...web(lib), schema: 1, later } };
}

/** Back to the inbox: every saved page, or the ones given. Entries for pages that are gone are cleared too. */
export function restoreToInbox(lib: Library, pageIds?: string[]): Library {
  const current = web(lib).later ?? {};
  const keys = pageIds ?? Object.keys(current);
  const later = { ...current };
  let changed = false;
  for (const id of keys)
    if (id in later) {
      delete later[id];
      changed = true;
    }
  return changed ? { ...lib, webStudy: { ...web(lib), schema: 1, later } } : lib;
}

/** Inbox pages still to sort: unassigned and not saved for later. */
export function sortablePages(lib: Library) {
  const later = web(lib).later ?? {};
  return lib.pages.filter((p) => p.projectId === null && !later[p.id]);
}

/** Saved-for-later pages that are still in the inbox. */
export function savedPages(lib: Library) {
  const later = web(lib).later ?? {};
  return lib.pages.filter((p) => p.projectId === null && !!later[p.id]);
}

/** Filed pages a set has not been built from yet (spec 23): its next bites. */
export function unbuiltPageIds(lib: Library, projectId: string): string[] {
  const waiting = web(lib).unbuilt ?? {};
  return lib.pages.filter((p) => p.projectId === projectId && waiting[p.id]?.projectId === projectId).map((p) => p.id);
}

/** Records the pages a set was filed with but not built from. */
export function markUnbuilt(lib: Library, projectId: string, pageIds: string[], now: Date = new Date()): Library {
  if (!pageIds.length) return lib;
  const unbuilt = { ...(web(lib).unbuilt ?? {}) };
  for (const id of pageIds) unbuilt[id] = { projectId, at: now.toISOString() };
  return { ...lib, webStudy: { ...web(lib), schema: 1, unbuilt } };
}

/** Clears pages from the waiting list once they are built (or gone). */
export function markBuilt(lib: Library, pageIds: string[]): Library {
  const current = web(lib).unbuilt ?? {};
  const unbuilt = { ...current };
  let changed = false;
  for (const id of pageIds)
    if (id in unbuilt) {
      delete unbuilt[id];
      changed = true;
    }
  return changed ? { ...lib, webStudy: { ...web(lib), schema: 1, unbuilt } } : lib;
}
