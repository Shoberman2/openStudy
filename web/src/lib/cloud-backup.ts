"use client";

// The library saved to the account (spec 29), kept in step with the account's copy on every device
// (spec 52): synced right after sign-in, when the tab comes into view, every 2 minutes while it is in
// view, about 20 seconds after a change (at least once a minute while it keeps changing) and when the tab
// is hidden. Profile can still bring the account's copy in by hand.
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { bringInto, broughtInLine, syncLibrary, type AccountStore, type BroughtIn, type LastSave } from "@/engine/backup";
import { orphanImages } from "@/engine/remove";
import { logEvent, normalizeLibrary } from "@/engine/library";
import type { Library } from "@/engine/types";
import { authConfigured, supabase } from "./auth";
import { deleteImage } from "./images";
import { CHANGE_STOPPED } from "./library-sync";
import { useLibrary } from "./store";

const SAVE_AFTER_MS = 20_000;
const SAVE_WITHIN_MS = 60_000;
/** How often an open tab in view checks for another device's newer copy (spec 52). */
const CHECK_EVERY_MS = 2 * 60_000;
const TABLE = "library_backups";

export type BackupStatus = "saved" | "too_large" | "failed";
/** This device's record for one account (localStorage, shared by its tabs). */
type DeviceState = {
  /** The account's copy was brought in on this device. */
  linked?: boolean;
  /** `library_saved` was logged on this device. */
  logged?: boolean;
  /** The last step in sync with the account (spec 52): the copy's version and this library's fingerprint then. */
  last?: LastSave;
  /**
   * `last` was recorded by live sync. A save from before it (spec 29) kept what only the account's copy had,
   * so its step is no common ground: this device merges with the copy first, and never writes over it.
   */
  live?: boolean;
  savedAt?: string;
  status?: BackupStatus;
  /**
   * Reset everything ran here (its time): the next sync writes the cleared library over the account's copy
   * (spec 52). Only the sync that began after it clears it, so an older save still on its way cannot.
   */
  resetPending?: number;
};

const stateKey = (userId: string) => `openstudy.backup.${userId}`;
/**
 * The account this browser last synced with. A step counts only for it: after a Reset made while signed
 * out, or a library another account left here, the library is no common ground with any account's copy,
 * so the next sync merges with the copy instead of writing over it.
 */
const OWNER_KEY = "openstudy.sync.owner";

function syncOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

function setSyncOwner(userId: string | null) {
  // A Reset still waiting for any other account is dropped: the library here is not the one it cleared
  // any more, and must never be written over that account.
  dropPendingResets(userId);
  try {
    if (userId) localStorage.setItem(OWNER_KEY, userId);
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    /* storage unavailable: the next sync merges */
  }
  window.dispatchEvent(new Event(CHANGED));
}

function dropPendingResets(keep: string | null) {
  let ids: string[] = [];
  try {
    const prefix = stateKey("");
    ids = Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  } catch {
    return;
  }
  for (const id of ids) if (id !== keep && readState(id).resetPending) writeState(id, { resetPending: undefined });
}

/** This browser's last step with the account, when it still is one (spec 52). */
function stepOf(userId: string, s: DeviceState, owner: string | null): LastSave | null {
  return s.live && s.last && owner === userId ? s.last : null;
}

/** Reset everything while signed out (spec 52): the library is this browser's alone, so no account's step holds. */
export function forgetSyncSteps() {
  setSyncOwner(null);
}

/** The account signed in now, as the auth listener last heard (undefined until it has). */
let signedInAs: string | null | undefined;
/** How many components follow the account: it is unknown again only when none does. */
let following = 0;
const ACCOUNT_CHANGED = "account_changed";
const CHANGED = "openstudy-backup";

function readState(userId: string): DeviceState {
  try {
    const raw = localStorage.getItem(stateKey(userId));
    return raw ? (JSON.parse(raw) as DeviceState) : {};
  } catch {
    return {};
  }
}

function writeState(userId: string, patch: DeviceState) {
  try {
    localStorage.setItem(stateKey(userId), JSON.stringify({ ...readState(userId), ...patch }));
  } catch {
    /* storage unavailable: this device saves again next time */
  }
  window.dispatchEvent(new Event(CHANGED));
}

/** The account's copy in Supabase; every failure throws. */
function accountStore(userId: string): AccountStore {
  const client = async () => {
    const sb = await supabase();
    if (!sb) throw new Error("accounts are off");
    return sb;
  };
  return {
    async version() {
      const { data, error } = await (await client()).from(TABLE).select("version").eq("user_id", userId).maybeSingle();
      if (error) throw error;
      return data ? Number(data.version) : null;
    },
    async read() {
      const { data, error } = await (await client()).from(TABLE).select("library, version").eq("user_id", userId).maybeSingle();
      if (error) throw error;
      return data ? { library: normalizeLibrary(data.library), version: Number(data.version) } : null;
    },
    async write(copy, prev) {
      const sb = await client();
      const row = { library: copy, pages: copy.pages.length, saved_at: new Date().toISOString(), version: (prev ?? 0) + 1 };
      if (prev === null) {
        const { error } = await sb.from(TABLE).insert({ user_id: userId, ...row });
        // Another device saved the first copy a moment earlier.
        if (error?.code === "23505") return false;
        if (error) throw error;
        return true;
      }
      const { data, error } = await sb.from(TABLE).update(row).eq("user_id", userId).eq("version", prev).select("version");
      if (error) throw error;
      return !!data?.length;
    },
  };
}

type CommitChange = (fn: (stored: Library) => Library, since: string | undefined) => Promise<Library>;

/**
 * Brings the account's copy into the stored library in one storage transaction (spec 29): only while
 * the same account is still signed in (ACCOUNT_CHANGED), and only if nothing was Reset since `since`,
 * the reset id read before the copy was (CHANGE_STOPPED). Resolves once it is written.
 */
async function bringInStored(userId: string, copy: Library, kind: "first" | "again", commitChange: CommitChange, since: string | undefined): Promise<BroughtIn> {
  let added: BroughtIn = { projects: 0, pages: 0, lessons: 0, cards: 0 };
  await commitChange((stored) => {
    if (signedInAs !== userId) throw new Error(ACCOUNT_CHANGED);
    const b = bringInto(stored, copy, kind);
    added = b.added;
    return b.lib;
  }, since);
  return added;
}

/** Profile's "Bring in from your account": adds what the account's copy has that this device does not. */
export async function bringInFromAccount(userId: string, commitChange: CommitChange, since: string | undefined): Promise<string> {
  try {
    const read = await accountStore(userId).read();
    if (!read) return "Nothing is saved to your account yet.";
    return broughtInLine(await bringInStored(userId, read.library, "again", commitChange, since));
  } catch (e) {
    const why = e instanceof Error ? e.message : "";
    if (why === CHANGE_STOPPED) return "Your library was reset, so nothing was brought in.";
    if (why === ACCOUNT_CHANGED) return "You signed in to another account, so nothing was brought in.";
    return "We could not reach your account. Try again in a moment.";
  }
}

/** The signed-in account's id, following sign in and sign out (null when signed out or accounts are off). */
export function useUserId(): string | null {
  const [userId, setUserId] = useState<string | null>(null);
  useEffect(() => {
    if (!authConfigured()) return;
    following++;
    let alive = true;
    let heard = false;
    let unsubscribe = () => {};
    void supabase().then(async (sb) => {
      if (!sb || !alive) return;
      const sub = sb.auth.onAuthStateChange((_event, session) => {
        if (!alive) return;
        heard = true;
        signedInAs = session?.user.id ?? null;
        setUserId(signedInAs);
      });
      unsubscribe = () => sub.data.subscription.unsubscribe();
      const { data } = await sb.auth.getSession();
      if (!alive) return unsubscribe();
      // An auth event heard while the session was read is newer than it.
      if (heard) return;
      signedInAs = data.session?.user.id ?? null;
      setUserId(signedInAs);
    });
    return () => {
      alive = false;
      // Unknown again once nothing follows the account (leaving one page must not stop the app's sync):
      // a bring-in still on its way then writes nothing.
      if (--following === 0) signedInAs = undefined;
      unsubscribe();
    };
  }, []);
  return userId;
}

/** A drill keeps the questions it began with: what others wrote or changed meanwhile comes in when it is over (spec 54.4). */
export const inDrill = (path: string) => /^\/app\/(learn|practice|test)(\/|$)/.test(path);

/** Saves the library to the account while signed in (spec 29). Mounted once in the app layout. */
export function AccountBackup() {
  const { lib, ready, update, commitChange, resetEpoch, readStored } = useLibrary();
  const userId = useUserId();
  const drilling = inDrill(usePathname() ?? "");
  const held = useRef(drilling);
  const kick = useRef<() => void>(() => {});
  const dirtySince = useRef<number | null>(null);

  useEffect(() => {
    if (!ready || !userId) return;
    let alive = true;
    let running = false;
    let again = false;
    const store = accountStore(userId);

    const once = async () => {
      if (!alive) return;
      // The Reset this sync writes, if one is waiting: a Reset made while it runs is the next sync's.
      const resetMark = readState(userId).resetPending;
      // The library as stored, with every tab's changes, read again on each try. After a Reset in any tab
      // the read stops this sync (CHANGE_STOPPED); the next one goes on from the cleared library.
      const since = resetEpoch();
      const r = await syncLibrary(store, {
        read: () => readStored(since),
        apply: async (fn) => {
          const seen: { before?: Library } = {};
          const after = await commitChange((stored) => {
            if (signedInAs !== userId) throw new Error(ACCOUNT_CHANGED);
            seen.before = stored;
            return fn(stored);
          }, since);
          // Pictures of pages another device deleted go too.
          if (seen.before) for (const key of orphanImages(seen.before, after)) void deleteImage(key);
          return after;
        },
        last: () => stepOf(userId, readState(userId), syncOwner()),
        record: (step) => {
          // Signed out, or Reset, while this sync was on its way: its step is not this library's.
          if (signedInAs !== userId || resetEpoch() !== since) return;
          // Another tab may have recorded a newer step meanwhile: an older one changes nothing.
          const prev = stepOf(userId, readState(userId), syncOwner());
          if (!prev || step.version >= prev.version) {
            writeState(userId, { last: step, live: true, linked: true, savedAt: new Date().toISOString(), status: "saved" });
            setSyncOwner(userId);
          }
        },
        resetPending: () => !!readState(userId).resetPending,
        broughtIn: () => !!readState(userId).linked,
        hold: () => held.current,
      });
      if (r.kind === "saved") {
        if (resetMark && readState(userId).resetPending === resetMark) writeState(userId, { resetPending: undefined });
        if (alive && !readState(userId).logged) {
          writeState(userId, { logged: true });
          update((l) => logEvent(l, "library_saved", { kind: "first" }));
        }
      } else if (r.kind === "same" || r.kind === "took") writeState(userId, { status: "saved" });
      else if (r.kind !== "held") writeState(userId, { status: r.kind === "too_large" ? "too_large" : "failed" });
    };

    // One save at a time; a change during a save is saved right after it.
    const run = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          try {
            // One tab syncs at a time: two tabs taking or writing the same copy would only repeat each other.
            const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
            if (locks) await locks.request(`openstudy.sync.${userId}`, () => once());
            else await once();
          } catch (e) {
            // A Reset stopped this sync, or the account changed; the next one goes on from there.
            const why = e instanceof Error ? e.message : "";
            if (why !== CHANGE_STOPPED && why !== ACCOUNT_CHANGED) writeState(userId, { status: "failed" });
          }
        } while (again && alive);
      } finally {
        running = false;
      }
    };

    kick.current = () => void run();
    // Right after sign-in or opening, then whenever the tab comes into view or goes out of it, and every
    // 2 minutes while it is in view (spec 52).
    void run();
    const onVisibility = () => void run();
    document.addEventListener("visibilitychange", onVisibility);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void run();
    }, CHECK_EVERY_MS);
    return () => {
      alive = false;
      kick.current = () => {};
      document.removeEventListener("visibilitychange", onVisibility);
      clearInterval(timer);
    };
  }, [ready, userId, update, commitChange, resetEpoch, readStored]);

  useEffect(() => {
    held.current = drilling;
    if (!drilling) kick.current();
  }, [drilling]);

  // About 20 seconds after a change, and at least once a minute while changes keep coming.
  useEffect(() => {
    if (!ready || !userId) return;
    const now = Date.now();
    dirtySince.current ??= now;
    const wait = Math.max(0, Math.min(SAVE_AFTER_MS, dirtySince.current + SAVE_WITHIN_MS - now));
    const timer = setTimeout(() => {
      dirtySince.current = null;
      kick.current();
    }, wait);
    return () => clearTimeout(timer);
  }, [lib, ready, userId]);

  return null;
}

const subscribe = (cb: () => void) => {
  window.addEventListener(CHANGED, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(CHANGED, cb);
    window.removeEventListener("storage", cb);
  };
};

/**
 * Reset everything while signed in (spec 52): the next sync writes the cleared library over the account's
 * copy, whatever it holds, so the Reset reaches every device instead of being filled back from the account.
 */
export function markResetEverywhere(userId: string) {
  writeState(userId, { resetPending: Date.now() });
}

/**
 * Whether this device has been in step with the account at least once (spec 52), or tried and could not:
 * until then, onboarding waits for the account's library, which may already hold the answers.
 */
export function useFirstSyncDone(userId: string | null): boolean {
  // Whether this browser's step is for this account (1 or 0), then its record.
  const raw = useSyncExternalStore(
    subscribe,
    () => (userId ? `${syncOwner() === userId ? 1 : 0}${localStorage.getItem(stateKey(userId)) ?? ""}` : ""),
    () => "",
  );
  if (!userId) return true;
  try {
    const s = (raw.length > 1 ? JSON.parse(raw.slice(1)) : {}) as DeviceState;
    // A save from before live sync is not a step: until the first sync, the account's answers may still come.
    return !!stepOf(userId, s, raw[0] === "1" ? userId : null) || s.status === "failed" || s.status === "too_large";
  } catch {
    return true;
  }
}

/** This device's last save to the account, for Profile; follows saves in every tab. */
export function useBackupStatus(userId: string | undefined): { status?: BackupStatus; savedAt?: string } {
  const raw = useSyncExternalStore(
    subscribe,
    () => (userId ? (localStorage.getItem(stateKey(userId)) ?? "") : ""),
    () => "",
  );
  if (!raw) return {};
  try {
    const s = JSON.parse(raw) as DeviceState;
    return { status: s.status, savedAt: s.savedAt };
  } catch {
    return {};
  }
}
