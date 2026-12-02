"use client";

// The import queue for the whole app (spec 21): an import keeps going when you leave Add notes for
// another app screen, and Add notes picks it back up. The heavy readers load on the first file.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { typesSummary } from "@/engine/events";
import { alreadyImported } from "@/engine/imports";
import { logEvent } from "@/engine/library";
import type { Library } from "@/engine/types";
import type { FileStatus, Importer } from "./importer";
import { useLibrary } from "./store";

const MARK_KEY = "openstudy.importBatch";
type Mark = { total: number; finished: number };

export type ImportCounts = {
  total: number;
  finished: number;
  /** Pages saved in this batch. */
  pages: number;
  /** Files that failed, had no readable text or were not book pages. */
  attention: number;
  failed: number;
  /** Pages (or whole files) that were already in the library. */
  duplicates: number;
};

type Ctx = {
  items: FileStatus[];
  counts: ImportCounts;
  reading: boolean;
  paused: boolean;
  worker: string;
  /** A batch this tab was reading when the page closed (spec 21). */
  interrupted: Mark | null;
  add: (files: File[]) => Promise<void>;
  pause: () => void;
  resume: () => void;
  retryFailed: () => void;
  fileFor: (id: string) => File | undefined;
  dismissInterrupted: () => void;
};

const FINAL = new Set<FileStatus["status"]>(["done", "empty", "skipped", "duplicate", "error"]);
const final = (s: FileStatus) => FINAL.has(s.status);

export function countItems(items: FileStatus[]): ImportCounts {
  let finished = 0;
  let pages = 0;
  let attention = 0;
  let failed = 0;
  let duplicates = 0;
  for (const i of items) {
    if (final(i)) finished++;
    pages += i.pages;
    duplicates += i.duplicates ?? 0;
    if (i.status === "duplicate" && !i.duplicates) duplicates++;
    if (i.status === "error") failed++;
    if (i.status === "error" || i.status === "empty" || i.status === "skipped") attention++;
  }
  return { total: items.length, finished, pages, attention, failed, duplicates };
}

function readMark(): Mark | null {
  try {
    const raw = sessionStorage.getItem(MARK_KEY);
    const m = raw ? (JSON.parse(raw) as Partial<Mark>) : null;
    return m && typeof m.total === "number" && typeof m.finished === "number" ? { total: m.total, finished: m.finished } : null;
  } catch {
    return null;
  }
}

function writeMark(m: Mark | null) {
  try {
    if (m) sessionStorage.setItem(MARK_KEY, JSON.stringify(m));
    else sessionStorage.removeItem(MARK_KEY);
  } catch {
    /* private mode */
  }
}

const QueueContext = createContext<Ctx | null>(null);

export function ImportQueueProvider({ children }: { children: ReactNode }) {
  const { lib, update, commitImport } = useLibrary();
  const [items, setItems] = useState<Record<string, FileStatus>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [worker, setWorker] = useState("");
  const [paused, setPaused] = useState(false);
  const [interrupted, setInterrupted] = useState<Mark | null>(null);
  const importer = useRef<Importer | null>(null);
  const libRef = useRef<Library>(lib);
  const names = useRef<string[]>([]);
  const logged = useRef(true);

  useEffect(() => {
    libRef.current = lib;
  }, [lib]);

  // A mark left in this tab's session means the page closed mid-import.
  useEffect(() => {
    const m = readMark();
    writeMark(null);
    // Reading this tab's session once, after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (m && m.finished < m.total) setInterrupted(m);
  }, []);

  useEffect(() => () => void importer.current?.dispose(), []);

  const list = useMemo(() => order.map((id) => items[id]).filter(Boolean), [order, items]);
  const counts = useMemo(() => countItems(list), [list]);
  const reading = counts.total > counts.finished;

  // Keep the session mark current while reading; log the batch once when it ends.
  useEffect(() => {
    if (!counts.total) return;
    if (reading) {
      writeMark({ total: counts.total, finished: counts.finished });
      return;
    }
    writeMark(null);
    if (logged.current) return;
    logged.current = true;
    const n = names.current;
    update((l) => logEvent(l, "import", { kind: "files", count: counts.pages, skipped: counts.attention, files: counts.total, duplicates: counts.duplicates, types: typesSummary(n) }));
  }, [counts, reading, update]);

  const onStatus = useCallback((st: FileStatus) => setItems((prev) => ({ ...prev, [st.id]: st })), []);

  const add = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      setInterrupted(null);
      if (!importer.current) {
        const { Importer } = await import("./importer");
        importer.current = new Importer({
          onStatus,
          onWorker: setWorker,
          known: (hash) => alreadyImported(libRef.current, hash),
          commit: (pages, src) => commitImport(pages, src),
        });
      }
      // A new batch starts once the last one is finished.
      if (logged.current) {
        names.current = [];
        setItems({});
        setOrder([]);
      }
      logged.current = false;
      names.current.push(...files.map((f) => f.name));
      const added = importer.current.add(files);
      setOrder((o) => [...o, ...added.map((a) => a.id)]);
    },
    [onStatus, commitImport],
  );

  const pause = useCallback(() => {
    importer.current?.pause();
    setPaused(true);
  }, []);
  const resume = useCallback(() => {
    importer.current?.resume();
    setPaused(false);
  }, []);
  const retryFailed = useCallback(() => {
    const ids = order.filter((id) => items[id]?.status === "error");
    if (!ids.length) return;
    logged.current = false;
    importer.current?.retry(ids);
  }, [order, items]);
  const fileFor = useCallback((id: string) => importer.current?.file(id), []);
  const dismissInterrupted = useCallback(() => setInterrupted(null), []);

  const value = useMemo(
    () => ({ items: list, counts, reading, paused, worker, interrupted, add, pause, resume, retryFailed, fileFor, dismissInterrupted }),
    [list, counts, reading, paused, worker, interrupted, add, pause, resume, retryFailed, fileFor, dismissInterrupted],
  );
  return <QueueContext.Provider value={value}>{children}</QueueContext.Provider>;
}

export function useImportQueue(): Ctx {
  const c = useContext(QueueContext);
  if (!c) throw new Error("useImportQueue outside ImportQueueProvider");
  return c;
}
