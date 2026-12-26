// Removing what was added (spec 51): a whole study set, and the facts an assistant saved and then
// removed again.
import { logEvent } from "./library";
import { LOOKED_UP_ID } from "./lookup";
import { inboxCardId, takeRemembered, type InboxRow } from "./remember";
import type { Library } from "./types";

/**
 * Deletes a study set with its pages, topics and cards, as the iPhone's Delete does. Looked Up is never
 * deleted (its facts are deleted one at a time). Returns the library unchanged when there is no such set.
 * The images of the removed pages are the caller's to delete (`orphanImages`).
 */
export function deleteSet(lib: Library, projectId: string, now: Date = new Date()): Library {
  if (projectId === LOOKED_UP_ID) return lib;
  const project = lib.projects.find((p) => p.id === projectId);
  if (!project) return lib;
  const lessonIds = new Set(lib.lessons.filter((l) => l.projectId === projectId).map((l) => l.id));
  const pageIds = new Set(lib.pages.filter((p) => p.projectId === projectId).map((p) => p.id));
  // A connection goes with either of its two sets (spec 54), and so does its question on the other one.
  const kept = lib.lessons.filter((l) => l.projectId !== projectId);
  const cut = new Set(kept.flatMap((l) => (l.links ?? []).filter((k) => lessonIds.has(k.lessonId)).map((k) => k.id)));
  const cards = lib.cards.filter((c) => c.projectId !== projectId && !lessonIds.has(c.lessonId) && !(c.linkId && cut.has(c.linkId)));
  let webStudy = lib.webStudy;
  if (webStudy?.unbuilt) {
    const unbuilt = Object.fromEntries(Object.entries(webStudy.unbuilt).filter(([pageId, u]) => u.projectId !== projectId && !pageIds.has(pageId)));
    webStudy = { ...webStudy, unbuilt };
  }
  const next: Library = {
    ...lib,
    projects: lib.projects.filter((p) => p.id !== projectId),
    lessons: cut.size ? kept.map((l) => (l.links?.some((k) => cut.has(k.id)) ? { ...l, links: l.links.filter((k) => !cut.has(k.id)) } : l)) : kept,
    cards,
    pages: lib.pages.filter((p) => p.projectId !== projectId),
    ...(webStudy ? { webStudy } : {}),
  };
  return logEvent(next, "set_deleted", { type: project.type ?? "book", pages: pageIds.size, cards: lib.cards.length - cards.length }, now);
}

/** The images `before` had that `after` no longer uses: safe to delete from the device. */
export function orphanImages(before: Library, after: Library): string[] {
  const kept = new Set(after.pages.map((p) => p.image).filter((k): k is string => !!k));
  return [...new Set(before.pages.map((p) => p.image).filter((k): k is string => !!k && !kept.has(k)))];
}

/**
 * Takes out the facts whose inbox rows were removed (from the app on another device, or by an
 * assistant), wherever this device already added them. No event: the removal was counted where it
 * happened.
 */
export function dropForgotten(lib: Library, rowIds: string[]): Library {
  if (!rowIds.length) return lib;
  const gone = new Set(rowIds.map(inboxCardId));
  if (!lib.cards.some((c) => gone.has(c.id))) return lib;
  return { ...lib, cards: lib.cards.filter((c) => !gone.has(c.id)) };
}

/**
 * One inbox read applied: the new facts added, except removed ones, which are never added even for a
 * moment (no Looked Up made for them, no `fact_remembered`), then every removed fact taken out.
 * Returns the library unchanged when nothing changes.
 */
export function takeInbox(lib: Library, rows: InboxRow[], forgotten: string[]): Library {
  const removed = new Set(forgotten);
  const fresh = rows.filter((r) => !removed.has(r.id));
  return dropForgotten(fresh.length ? takeRemembered(lib, fresh).lib : lib, forgotten);
}
