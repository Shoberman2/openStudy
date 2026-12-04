"use client";

// The library saved to the account (spec 29): saved about 20 seconds after a change (at least once a
// minute while it keeps changing) and when the tab is hidden; brought in once on each device the account
// signs in on, and on request from Profile.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { bringIn, broughtInLine, saveCopy, type AccountStore, type BroughtIn, type LastSave } from "@/engine/backup";
import { logEvent, normalizeLibrary } from "@/engine/library";
import type { Library } from "@/engine/types";
import { authConfigured, supabase } from "./auth";
import { useLibrary } from "./store";

const SAVE_AFTER_MS = 20_000;
const SAVE_WITHIN_MS = 60_000;
const TABLE = "library_backups";

export type BackupStatus = "saved" | "too_large" | "failed";
/** This device's record for one account (localStorage, shared by its tabs). */
type DeviceState = {
  /** The account's copy was brought in on this device. */
  linked?: boolean;
  /** `library_saved` was logged on this device. */
  logged?: boolean;
  last?: LastSave;
  savedAt?: string;
  status?: BackupStatus;
};

const stateKey = (userId: string) => `openstudy.backup.${userId}`;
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

const broughtInEvent = (lib: Library, added: BroughtIn, kind: "first" | "again"): Library =>
  logEvent(lib, "library_brought_in", { kind, pages: added.pages, projects: added.projects, lessons: added.lessons, count: added.cards });

/** Profile's "Bring in from your account": adds what the account's copy has that this device does not. */
export async function bringInFromAccount(userId: string, update: (fn: (lib: Library) => Library) => void): Promise<string> {
  try {
    const read = await accountStore(userId).read();
    if (!read) return "Nothing is saved to your account yet.";
    let added: BroughtIn = { projects: 0, pages: 0, lessons: 0, cards: 0 };
    update((l) => {
      const b = bringIn(l, read.library);
      added = b.added;
      return broughtInEvent(b.lib, b.added, "again");
    });
    return broughtInLine(added);
  } catch {
    return "We could not reach your account. Try again in a moment.";
  }
}

/** The signed-in account's id, following sign in and sign out (null when signed out or accounts are off). */
function useUserId(): string | null {
  const [userId, setUserId] = useState<string | null>(null);
  useEffect(() => {
    if (!authConfigured()) return;
    let alive = true;
    let unsubscribe = () => {};
    void supabase().then(async (sb) => {
      if (!sb || !alive) return;
      const sub = sb.auth.onAuthStateChange((_event, session) => {
        if (alive) setUserId(session?.user.id ?? null);
      });
      unsubscribe = () => sub.data.subscription.unsubscribe();
      const { data } = await sb.auth.getSession();
      if (alive) setUserId(data.session?.user.id ?? null);
      else unsubscribe();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  return userId;
}

/** Saves the library to the account while signed in (spec 29). Mounted once in the app layout. */
export function AccountBackup() {
  const { lib, ready, update } = useLibrary();
  const userId = useUserId();
  const latest = useRef(lib);
  // The copy this tab saved or read last: a save reads the account's copy again only when another
  // device or tab saved since.
  const cached = useRef<{ userId: string; version: number; copy: Library } | null>(null);
  const kick = useRef<() => void>(() => {});
  const dirtySince = useRef<number | null>(null);

  useEffect(() => {
    latest.current = lib;
  }, [lib]);

  useEffect(() => {
    if (!ready || !userId) return;
    let alive = true;
    let running = false;
    let again = false;
    const store = accountStore(userId);

    const once = async () => {
      // The first sign-in on this device brings in what the account's copy has.
      if (!readState(userId).linked) {
        const read = await store.read();
        if (read) cached.current = { userId, version: read.version, copy: read.library };
        if (!alive) return;
        if (!readState(userId).linked) {
          writeState(userId, { linked: true });
          if (read)
            update((l) => {
              const b = bringIn(l, read.library);
              return broughtInEvent(b.lib, b.added, "first");
            });
        }
      }
      const c = cached.current?.userId === userId ? cached.current : null;
      const r = await saveCopy(store, latest.current, readState(userId).last ?? null, c);
      if (r.kind === "saved") {
        cached.current = { userId, version: r.save.version, copy: r.copy };
        writeState(userId, { last: r.save, savedAt: new Date().toISOString(), status: "saved" });
        if (alive && !readState(userId).logged) {
          writeState(userId, { logged: true });
          update((l) => logEvent(l, "library_saved", { kind: "first" }));
        }
      } else writeState(userId, { status: r.kind === "same" ? "saved" : r.kind === "too_large" ? "too_large" : "failed" });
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
            await once();
          } catch {
            writeState(userId, { status: "failed" });
          }
        } while (again && alive);
      } finally {
        running = false;
      }
    };

    kick.current = () => void run();
    if (!readState(userId).linked) void run();
    const onHide = () => {
      if (document.visibilityState === "hidden") void run();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      alive = false;
      kick.current = () => {};
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [ready, userId, update]);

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
