"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createStore, get, set, del } from "idb-keyval";
import { emptyLibrary, logEvent, normalizeLibrary } from "@/engine/library";
import type { CommitResult, ImportSource } from "@/engine/imports";
import type { LibraryDelta } from "@/engine/delta";
import { sendEvents } from "./events";
import { LibrarySync, type LibraryChannel, type LibraryStorage } from "./library-sync";
import type { Library, Page } from "@/engine/types";

const LIB_KEY = "library-v1";
let libStore: ReturnType<typeof createStore> | null = null;
function store() {
  if (!libStore) libStore = createStore("openstudy", "library");
  return libStore;
}

export async function loadLibrary(): Promise<Library> {
  try {
    const raw = await get(LIB_KEY, store());
    return raw ? normalizeLibrary(raw) : emptyLibrary();
  } catch {
    return emptyLibrary();
  }
}

export async function saveLibrary(lib: Library): Promise<void> {
  await set(LIB_KEY, lib, store());
}

export async function clearLibrary(): Promise<void> {
  await del(LIB_KEY, store());
}

type Updater = (lib: Library) => Library;
type Ctx = {
  lib: Library;
  ready: boolean;
  update: (fn: Updater) => void;
  replace: (lib: Library) => void;
  /** Save imported pages against what is stored now (spec 21); rejects when storage fails. */
  commitImport: (pages: Page[], src?: ImportSource) => Promise<CommitResult>;
};

const JOURNAL = "journal:";
const journalRange = () => IDBKeyRange.bound(JOURNAL, `${JOURNAL}\uffff`);
type StoredEntry = { at: number; deltas: LibraryDelta[] };

const idbStorage: LibraryStorage = {
  read: () => get(LIB_KEY, store()),
  journal: (key, deltas) => set(`${JOURNAL}${key}`, { at: Date.now(), deltas } satisfies StoredEntry, store()),
  journalSize: () => store()("readonly", (os) => promisifyRequest(os.count(journalRange()))),
  // One transaction: read the library and the journal, write the result, delete the folded entries.
  modify: (fn) =>
    store()("readwrite", (os) => {
      const libReq = os.get(LIB_KEY);
      const range = journalRange();
      const entriesReq = os.getAll(range);
      const keysReq = os.getAllKeys(range);
      return new Promise<{ lib: Library; folded: string[] }>((resolve, reject) => {
        let lib: Library = emptyLibrary();
        let folded: string[] = [];
        keysReq.onsuccess = () => {
          try {
            const entries = (entriesReq.result as StoredEntry[])
              .map((e, i) => ({ at: e.at, deltas: e.deltas, key: String(keysReq.result[i]).slice(JOURNAL.length) }))
              .sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
            const out = fn(libReq.result, entries);
            if (out) {
              os.put(out, LIB_KEY);
              for (const k of keysReq.result) os.delete(k);
              lib = out;
              folded = entries.map((e) => e.key);
            } else lib = libReq.result ? normalizeLibrary(libReq.result) : emptyLibrary();
          } catch (e) {
            reject(e);
            os.transaction.abort();
          }
        };
        os.transaction.oncomplete = () => resolve({ lib, folded });
        os.transaction.onerror = os.transaction.onabort = () => reject(os.transaction.error ?? new Error("Library write failed"));
      });
    }),
};

function promisifyRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Other tabs re-read when one writes (spec 21). */
function browserChannel(): LibraryChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const ch = new BroadcastChannel("openstudy-library");
  return {
    post: () => ch.postMessage("changed"),
    listen: (cb) => {
      ch.onmessage = () => cb();
      return () => ch.close();
    },
  };
}

const LibraryContext = createContext<Ctx | null>(null);

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [lib, setLib] = useState<Library>(emptyLibrary);
  const [ready, setReady] = useState(false);
  // Writes go out on the next microtask as record-level changes on top of what is stored, so the
  // IndexedDB transaction starts before any navigation can unload the page, and a second tab's
  // pages are never overwritten (spec 21).
  const [sync] = useState(() => new LibrarySync(idbStorage, setLib));

  useEffect(() => {
    let alive = true;
    void sync.load(browserChannel()).then((l) => {
      if (!alive) return;
      setLib(l);
      setReady(true);
    });
    return () => {
      alive = false;
      sync.close();
    };
  }, [sync]);

  const update = useCallback((fn: Updater) => sync.update(fn), [sync]);
  const replace = useCallback((l: Library) => void sync.replace(l), [sync]);
  const commitImport = useCallback((pages: Page[], src?: ImportSource) => sync.commitImport(pages, src), [sync]);

  // Usage data (spec 12.3): one app_open per page load, then events go out 3 seconds after they are
  // logged and when the tab is hidden.
  const opened = useRef(false);
  useEffect(() => {
    if (!ready || opened.current) return;
    opened.current = true;
    update((l) => logEvent(l, "app_open"));
  }, [ready, update]);
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => void sendEvents(sync.latest.events), 3000);
    return () => clearTimeout(timer);
  }, [ready, lib.events.length, sync]);
  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden" && void sendEvents(sync.latest.events, true);
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, [sync]);

  return <LibraryContext.Provider value={{ lib, ready, update, replace, commitImport }}>{children}</LibraryContext.Provider>;
}

export function useLibrary(): Ctx {
  const c = useContext(LibraryContext);
  if (!c) throw new Error("useLibrary outside LibraryProvider");
  return c;
}
