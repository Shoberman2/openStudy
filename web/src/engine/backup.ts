// The library's copy in the account (spec 29). Pure.
import { exportLibrary, logEvent, mergeLibrary } from "./library";
import type { Library } from "./types";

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
