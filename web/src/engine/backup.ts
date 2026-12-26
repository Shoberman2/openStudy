// The library's copy in the account (spec 29). Pure.
import { exportLibrary, logEvent, mergeLibrary } from "./library";
import { mergeNotes, mergeTheme } from "./study";
import type { Card, Lesson, Library } from "./types";
import { stamp } from "./util";

export type BroughtIn = { projects: number; pages: number; lessons: number; cards: number };

/** The account's copy over this size (bytes of JSON) is not saved. */
export const ACCOUNT_COPY_LIMIT = 8_000_000;

/**
 * What the other copy has that this library does not, added: sets, pages, topics and cards by id,
 * never replacing one this library has. XP and the days studied merge as a backup does (spec 27).
 * The other copy's events stay out: they belong to the device that made them, and usage data is sent
 * from each device's own events (spec 12.3).
 */
export function bringIn(lib: Library, other: Library): { lib: Library; added: BroughtIn } {
  const ids = (xs: { id: string }[]) => new Set(xs.map((x) => x.id));
  const projects = ids(lib.projects);
  const pages = ids(lib.pages);
  const lessons = ids(lib.lessons);
  const cards = ids(lib.cards);
  // A page still waiting to be built (spec 23) waits only if it is brought in: one this library has
  // was built here or is waiting here already.
  const unbuilt = Object.fromEntries(Object.entries(other.webStudy?.unbuilt ?? {}).filter(([pageId]) => !pages.has(pageId)));
  const { webStudy: _web, ...rest } = other;
  void _web;
  const only: Library = {
    ...rest,
    ...(Object.keys(unbuilt).length ? { webStudy: { schema: 1 as const, unbuilt } } : {}),
    projects: other.projects.filter((x) => !projects.has(x.id)),
    pages: other.pages.filter((x) => !pages.has(x.id)),
    lessons: other.lessons.filter((x) => !lessons.has(x.id)),
    cards: other.cards.filter((x) => !cards.has(x.id)),
    events: [],
  };
  return {
    lib: mergeLibrary(lib, only),
    added: { projects: only.projects.length, pages: only.pages.length, lessons: only.lessons.length, cards: only.cards.length },
  };
}

/**
 * The change that brings the account's copy into the stored library (spec 29), logged as
 * `library_brought_in`. Run it on the stored library (`commitChange`), never on a tab's own copy, so a
 * newer edit made in another tab is never replaced.
 */
export function bringInto(stored: Library, copy: Library, kind: "first" | "again"): { lib: Library; added: BroughtIn } {
  const { lib, added } = bringIn(stored, copy);
  return { lib: logEvent(lib, "library_brought_in", { kind, pages: added.pages, projects: added.projects, lessons: added.lessons, count: added.cards }), added };
}

/**
 * The copy to save to the account: this library's backup form, plus what only the account's copy has
 * (another device's sets and pages), so a save never drops them. This device's version wins where both
 * have the same record. The usage history is never in it: usage data leaves the device only as Settings
 * allows (spec 12.3).
 */
export function accountCopy(lib: Library, copy: Library | null): Library {
  const mine = { ...exportLibrary(lib), events: [] };
  return copy ? bringIn(mine, copy).lib : mine;
}

/** What a manual "Bring in from your account" says (spec 29). */
export function broughtInLine(added: BroughtIn): string {
  const part = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : "");
  const parts = [
    part(added.pages, "page", "pages"),
    part(added.projects, "study set", "study sets"),
    part(added.lessons, "topic", "topics"),
    part(added.cards, "card", "cards"),
  ].filter(Boolean);
  if (!parts.length) return "Nothing new in your account.";
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Brought in ${list}.`;
}

/** FNV-1a: tells whether a library changed since it was last saved, without keeping it. */
export function fingerprint(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

/** Where the account's copy lives. Each copy has a version, one higher on every save. */
export type AccountStore = {
  /** The copy's version, or null when the account has none. */
  version(): Promise<number | null>;
  read(): Promise<{ library: Library; version: number } | null>;
  /** Saves the copy as the next version if the account's copy is still at `prev` (null: none yet); false when another save came first. */
  write(copy: Library, prev: number | null): Promise<boolean>;
};

/** This device's last save: the copy's version then, and the fingerprint of the library it saved. */
export type LastSave = { version: number; mine: string };
export type SaveResult = { kind: "saved"; save: LastSave; copy: Library } | { kind: "same" } | { kind: "too_large" } | { kind: "busy" };

/**
 * Saves the library to the account (spec 29), keeping what only the account's copy has. Nothing is sent
 * when the library has not changed since this device's last save (`last`, read again at each check),
 * whatever other devices saved since.
 * A save never replaces a copy it did not read: when another device or tab saved in between, it reads
 * that copy and tries again, up to `tries` times. `cached` is the copy this tab saved last, so an
 * unchanged copy is not read again.
 *
 * `library` reads the library as this device stores it. It is read after the account's copy on every
 * try: whatever another tab on this device saved by then came from this device's storage, so it is
 * already in what is read, and an older library never replaces it.
 */
export async function saveCopy(
  store: AccountStore,
  library: Library | (() => Promise<Library>),
  last: LastSave | null | (() => LastSave | null),
  cached: { version: number; copy: Library } | null = null,
  tries = 3,
): Promise<SaveResult> {
  const read = typeof library === "function" ? library : async () => library;
  // Read again at each check: another tab on this device may have saved meanwhile.
  const lastSave = typeof last === "function" ? last : () => last;
  const mineOf = (lib: Library) => fingerprint(JSON.stringify(accountCopy(lib, null)));
  const unchanged = (mine: string) => mine === lastSave()?.mine;
  if (unchanged(mineOf(await read()))) return { kind: "same" };
  for (let i = 0; i < tries; i++) {
    let at = await store.version();
    let base: Library | null = null;
    if (at !== null) {
      if (cached && cached.version === at) base = cached.copy;
      else {
        const stored = await store.read();
        base = stored?.library ?? null;
        at = stored?.version ?? null;
      }
    }
    const lib = await read();
    const mine = mineOf(lib);
    // An edit undone, or saved by another tab, while the copy was read: nothing to send.
    if (unchanged(mine)) return { kind: "same" };
    const copy = accountCopy(lib, base);
    if (new TextEncoder().encode(JSON.stringify(copy)).length > ACCOUNT_COPY_LIMIT) return { kind: "too_large" };
    if (await store.write(copy, at)) return { kind: "saved", save: { version: (at ?? 0) + 1, mine }, copy };
  }
  return { kind: "busy" };
}

// ---- One library on the iPhone and the web (spec 52) ----

/** The fingerprint of a library as the account keeps it: what tells whether it changed since a sync. */
export const syncPrint = (lib: Library): string => fingerprint(JSON.stringify(accountCopy(lib, null)));

/**
 * This device takes the account's copy (spec 52, step 2): its library was unchanged since it was last in
 * step, so the copy (another device's newer save) is the library now: new, changed and deleted records,
 * the profile and the stats. Only what never leaves a device stays: page pictures (by page id), the usage
 * history, the device's own study state (spec 21; the copy's waiting pages are taken) and the XP gain ids.
 */
export function takeCopy(local: Library, copy: Library): Library {
  const images = new Map(local.pages.flatMap((p) => (p.image ? [[p.id, p.image] as const] : [])));
  const { webStudy: copyWeb, events: _theirs, ...rest } = copy;
  void _theirs;
  const { unbuilt: _localUnbuilt, ...deviceOnly } = local.webStudy ?? { schema: 1 as const };
  void _localUnbuilt;
  const unbuilt = copyWeb?.unbuilt && Object.keys(copyWeb.unbuilt).length ? copyWeb.unbuilt : undefined;
  const webStudy = local.webStudy || unbuilt ? { ...deviceOnly, schema: 1 as const, ...(unbuilt ? { unbuilt } : {}) } : undefined;
  const { recentXP: _copyGains, ...stats } = copy.stats;
  void _copyGains;
  return {
    ...rest,
    stats: { ...stats, ...(local.stats.recentXP ? { recentXP: local.stats.recentXP } : {}) },
    pages: copy.pages.map((p) => {
      const image = images.get(p.id);
      return image ? { ...p, image } : p;
    }),
    events: local.events,
    ...(webStudy ? { webStudy } : {}),
  };
}

const reviews = (c: Card) => c.srs.reps + c.srs.lapses;

/**
 * The same card on both devices: the one answered last keeps its whole schedule, with the time of that answer
 * (`answered`, spec 54). A miss sets the count of reviews back, so counting alone would undo it. Cards with no
 * such time (what the app's rules built) and cards last answered at the same time go by more reviews. A question
 * turned down on either device stays turned down.
 */
function mergeCard(c: Card, t: Card): Card {
  const mine = stamp(c.answered);
  const other = stamp(t.answered);
  const theirs = mine === other ? reviews(t) > reviews(c) : other > mine;
  if (!theirs && (c.bad || !t.bad)) return c;
  const { answered, ...card } = c;
  const counted = theirs ? t.answered : answered;
  return { ...card, srs: theirs ? t.srs : c.srs, ...(counted ? { answered: counted } : {}), ...(t.bad ? { bad: true as const } : {}) };
}

/** What either device has of the same theme (spec 54): its pages, looked-up items, connections and newest text. */
function mergeKept(l: Lesson, t: Lesson): Lesson {
  const text = t.textAt ? { summary: t.summary, ...(t.idea ? { idea: t.idea } : {}), ...(t.teach ? { teach: t.teach } : {}), textAt: t.textAt } : undefined;
  const next = mergeTheme(l, { pageIds: t.pageIds, more: t.more, text });
  const ids = new Set((l.links ?? []).map((k) => k.id));
  const links = (t.links ?? []).filter((k) => !ids.has(k.id));
  return links.length ? { ...next, links: [...(l.links ?? []), ...links] } : next;
}

/**
 * Both this device and another changed the library since this one was last in step (spec 52, step 3):
 * what either has is kept (`bringIn`, which also merges the profile, XP and the days studied); the same
 * card keeps the newest answer's schedule, the same topic the higher level and session count, and the same
 * set what assistants read and said about it.
 */
export function mergeCopy(local: Library, copy: Library): { lib: Library; added: BroughtIn } {
  const { lib, added } = bringIn(local, copy);
  const theirCards = new Map(copy.cards.map((c) => [c.id, c]));
  const theirLessons = new Map(copy.lessons.map((l) => [l.id, l]));
  const theirProjects = new Map(copy.projects.map((p) => [p.id, p]));
  const merged: Library = {
    ...lib,
    projects: lib.projects.map((p) => mergeNotes(p, theirProjects.get(p.id) ?? {})),
    cards: lib.cards.map((c) => {
      const t = theirCards.get(c.id);
      return t ? mergeCard(c, t) : c;
    }),
    lessons: lib.lessons.map((mine) => {
      const t = theirLessons.get(mine.id);
      const l = t ? mergeKept(mine, t) : mine;
      if (!t || (t.level <= l.level && t.sessions <= l.sessions && (!t.conceptsWritten || l.conceptsWritten))) return l;
      return { ...l, level: Math.max(l.level, t.level), sessions: Math.max(l.sessions, t.sessions), ...(t.conceptsWritten || l.conceptsWritten ? { conceptsWritten: true } : {}) };
    }),
  };
  return { lib: merged, added };
}

export type SyncResult =
  | { kind: "same" }
  | { kind: "took"; step: LastSave }
  | { kind: "saved"; step: LastSave; copy: Library; merged: boolean; first: boolean }
  | { kind: "too_large" }
  | { kind: "busy" }
  /** Another device's copy waits until `hold` lets go. */
  | { kind: "held" };

export type SyncIO = {
  /** The library as this device stores it, with every tab's changes. */
  read: () => Promise<Library>;
  /** Changes the stored library in one storage transaction (`commitChange`); resolves with the result. */
  apply: (fn: (stored: Library) => Library) => Promise<Library>;
  /** This device's last step with the account (read again at each check: another tab may have synced). */
  last: () => LastSave | null;
  /** Records a new last step (the take is recorded before the sync goes on). */
  record: (step: LastSave) => void;
  /** Reset everything here: written over the account's copy whatever it holds, never merged with it. */
  resetPending?: () => boolean;
  /** This device brought the account's copy in before (spec 29), so a first merge is not its first bring-in. */
  broughtIn?: () => boolean;
  /** A drill is on: it keeps the questions it began with, so another device's copy comes in when it is over. */
  hold?: () => boolean;
};

/**
 * One sync with the account (spec 52): take a newer copy when this library is unchanged since its last
 * step, merge when both changed, and write this library as it is when it changed. A write only replaces
 * the version it read; when another device saved in between, it starts again, `tries` times at most.
 */
export async function syncLibrary(store: AccountStore, io: SyncIO, tries = 3): Promise<SyncResult> {
  let merged = false;
  let first = false;
  for (let i = 0; i < tries; i++) {
    let at = await store.version();
    const step = io.last();
    const reset = io.resetPending?.() ?? false;
    if (!reset && at !== null && step && at === step.version && syncPrint(await io.read()) === step.mine) return { kind: "same" };
    if (!reset && at !== null && at !== step?.version) {
      if (io.hold?.()) return { kind: "held" };
      const stored = await store.read();
      if (stored) {
        at = stored.version;
        // Set inside `apply` (the cast keeps TypeScript from narrowing them to their first values).
        let outcome = "none" as "none" | "stale" | "took" | "merged" | "held";
        // What the take stored. The library `apply` resolves with can also hold this tab's edits made
        // meanwhile, which are not in the copy: they must still look like a change.
        let taken = null as Library | null;
        const after = await io.apply((lib) => {
          // One that began while the copy was read.
          if (io.hold?.()) {
            outcome = "held";
            return lib;
          }
          const now = io.last();
          // Another tab took or wrote a newer copy since this one was read: start again from it.
          if (now && now.version > stored.version) {
            outcome = "stale";
            return lib;
          }
          const mine = syncPrint(lib);
          if (now && now.version === stored.version && now.mine === mine) {
            outcome = "none";
            return lib;
          }
          if (now && now.mine === mine) {
            outcome = "took";
            taken = logEvent(takeCopy(lib, stored.library), "library_synced", { kind: "took" });
            return taken;
          }
          outcome = "merged";
          first = !now && !(io.broughtIn?.() ?? false);
          const m = mergeCopy(lib, stored.library);
          let next = logEvent(m.lib, "library_synced", { kind: "merged" });
          // A device's first step with the account is still counted as its first bring-in (spec 29).
          if (first) next = logEvent(next, "library_brought_in", { kind: "first", pages: m.added.pages, projects: m.added.projects, lessons: m.added.lessons, count: m.added.cards });
          return next;
        });
        if (outcome === "held") return { kind: "held" };
        if (outcome === "stale") continue;
        if (outcome === "none") return { kind: "same" };
        if (outcome === "took") {
          const took = { version: stored.version, mine: syncPrint(taken ?? after) };
          io.record(took);
          return { kind: "took", step: took };
        }
        merged = true;
      } else at = null;
    }
    const lib = await io.read();
    const mine = syncPrint(lib);
    const now = io.last();
    // Unchanged since the last step and that step is the copy now: nothing to write.
    if (!reset && now && now.version === at && now.mine === mine) return { kind: "same" };
    const copy = accountCopy(lib, null);
    if (new TextEncoder().encode(JSON.stringify(copy)).length > ACCOUNT_COPY_LIMIT) return { kind: "too_large" };
    if (await store.write(copy, at)) {
      const saved = { version: (at ?? 0) + 1, mine };
      io.record(saved);
      return { kind: "saved", step: saved, copy, merged, first };
    }
  }
  return { kind: "busy" };
}

/** Profile's line about this device's last save to the account (spec 29). */
export function savedLine(status: "saved" | "too_large" | "failed" | undefined, savedAt: string | undefined, now: Date): string {
  if (status === "too_large") return "Your library is too large to save to your account (over 8 MB).";
  if (status === "failed") return "Your library is not saved to your account yet. It tries again after the next change.";
  const at = savedAt ? Date.parse(savedAt) : NaN;
  if (status !== "saved" || Number.isNaN(at)) return "Your library is saved to your account soon after each change.";
  const minutes = Math.floor((now.getTime() - at) / 60_000);
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  const when =
    minutes < 1
      ? "just now"
      : minutes < 60
        ? `${plural(minutes, "minute")} ago`
        : minutes < 24 * 60
          ? `${plural(Math.floor(minutes / 60), "hour")} ago`
          : `on ${new Date(at).toLocaleDateString("en-US", { month: "long", day: "numeric" })}`;
  return `Your library is saved to your account. Saved ${when}.`;
}
