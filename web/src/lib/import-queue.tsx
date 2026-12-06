"use client";

// The import queue for the whole app (spec 21): an import keeps going when you leave Add notes for
// another app screen, and Add notes picks it back up. The heavy readers load on the first file.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { typesSummary } from "@/engine/events";
import { alreadyImported } from "@/engine/imports";
import { logEvent } from "@/engine/library";
import { appendPilotEvent } from "@/engine/pilot";
import { newId } from "@/engine/util";
import type { Library } from "@/engine/types";
import { fileFolders } from "./folder-files";
import type { FileStatus, Importer } from "./importer";
import { useLibrary } from "./store";

const MARK_KEY = "openstudy.importBatch";
/**
 * `folder`: files still waiting came from a chosen or dropped folder (spec 47), so the import is finished by
 * choosing the folder again; `loose`: files chosen on their own are waiting too.
 */
type Mark = { total: number; finished: number; folder?: boolean; loose?: boolean };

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
  currentBatch: () => string | undefined;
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
    if (!m || typeof m.total !== "number" || typeof m.finished !== "number") return null;
    return { total: m.total, finished: m.finished, ...(m.folder === true ? { folder: true } : {}), ...(m.folder === true && m.loose === true ? { loose: true } : {}) };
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

/** File counts by kind for the pilot (names themselves are never kept). */
export function kindCounts(names: string[]): Record<string, number> {
  const out = { pdf: 0, images: 0, slides: 0, docs: 0, other: 0 };
  for (const n of names) {
    const ext = n.toLowerCase().split(".").pop() ?? "";
    if (ext === "pdf") out.pdf++;
    else if (["png", "jpg", "jpeg", "heic", "heif", "webp", "gif"].includes(ext)) out.images++;
    else if (["pptx", "key", "ppt"].includes(ext)) out.slides++;
    else if (["docx", "doc", "txt", "md", "rtf", "html", "json", "csv"].includes(ext)) out.docs++;
    else out.other++;
  }
  return out;
}

export function ImportQueueProvider({ children }: { children: ReactNode }) {
  const { lib, update, commitImport, onReset } = useLibrary();
  const [items, setItems] = useState<Record<string, FileStatus>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [worker, setWorker] = useState("");
  const [paused, setPaused] = useState(false);
  const [interrupted, setInterrupted] = useState<Mark | null>(null);
  const importer = useRef<Importer | null>(null);
  // One importer per run of the queue: the first files start loading it and later drops wait for
  // the same load. Reset and unmount end the run, so a load that finishes late is thrown away.
  const loading = useRef<Promise<Importer | null> | null>(null);
  const run = useRef(0);
  const libRef = useRef<Library>(lib);
  const names = useRef<string[]>([]);
  const logged = useRef(true);
  // The pilot's id for this tab's current batch and when it was chosen (spec 23). `open` until the batch is logged as finished.
  const batch = useRef<{ id: string; at: number; open: boolean } | null>(null);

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

  const onStatus = useCallback((st: FileStatus) => setItems((prev) => ({ ...prev, [st.id]: st })), []);

  const stop = useCallback(() => {
    run.current++;
    loading.current = null;
    const old = importer.current;
    importer.current = null;
    void old?.dispose();
  }, []);

  useEffect(() => stop, [stop]);

  // Reset clears the library: the import stops and its list goes with it.
  useEffect(
    () =>
      onReset(() => {
        stop();
        names.current = [];
        logged.current = true;
        batch.current = null;
        writeMark(null);
        setItems({});
        setOrder([]);
        setPaused(false);
        setWorker("");
        setInterrupted(null);
      }),
    [onReset, stop],
  );

  const getImporter = useCallback((): Promise<Importer | null> => {
    if (importer.current) return Promise.resolve(importer.current);
    if (loading.current) return loading.current;
    const mine = run.current;
    const load = import("./importer").then(({ Importer }) => {
      if (mine !== run.current) return null;
      importer.current = new Importer({
        onStatus,
        onWorker: setWorker,
        known: (hash) => alreadyImported(libRef.current, hash),
        commit: (pages, src) => commitImport(pages, src),
      });
      return importer.current;
    });
    loading.current = load;
    // A failed load (offline before the reader was cached) can be tried again by the next drop.
    load.catch(() => {
      if (loading.current === load) loading.current = null;
    });
    return load;
  }, [onStatus, commitImport]);

  const list = useMemo(() => order.map((id) => items[id]).filter(Boolean), [order, items]);
  const counts = useMemo(() => countItems(list), [list]);
  const reading = counts.total > counts.finished;

  // Keep the session mark current while reading; log the batch once when it ends.
  useEffect(() => {
    if (!counts.total) return;
    if (reading) {
      // What is still waiting decides how to finish after a reload: a folder's files by choosing the folder again.
      const waiting = list.filter((i) => !final(i)).map((i) => importer.current?.file(i.id));
      const folder = waiting.some((f) => !!f && fileFolders.has(f));
      const loose = waiting.some((f) => !f || !fileFolders.has(f));
      writeMark({ total: counts.total, finished: counts.finished, ...(folder ? { folder: true } : {}), ...(folder && loose ? { loose: true } : {}) });
      return;
    }
    writeMark(null);
    if (logged.current) return;
    logged.current = true;
    const n = names.current;
    const b = batch.current;
    if (b) b.open = false;
    update((l) => {
      const next = logEvent(l, "import", { kind: "files", count: counts.pages, skipped: counts.attention, files: counts.total, duplicates: counts.duplicates, types: typesSummary(n) });
      if (!b) return next;
      const props = { batch: b.id, files: counts.total, added: counts.pages, duplicates: counts.duplicates, attention: counts.attention, failed: counts.failed, ms: Date.now() - b.at };
      return appendPilotEvent(next, "capture_finished", props, new Date(), `${b.id}:finished:${counts.total}:${counts.pages}:${counts.attention}`);
    });
  }, [counts, reading, update, list]);

  const add = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      setInterrupted(null);
      // Logged before the reader loads or any file is read: the selection itself, by kind of file.
      if (!batch.current?.open) batch.current = { id: newId(), at: Date.now(), open: true };
      const b = batch.current;
      update((l) => appendPilotEvent(l, "capture_selected", { batch: b.id, files: files.length, ...kindCounts(files.map((f) => f.name)) }));
      const mine = run.current;
      const imp = await getImporter();
      // Reset (or unmount) while the reader loaded: these files belong to the stopped run.
      if (!imp || mine !== run.current) return;
      // A new batch starts once the last one is finished.
      if (logged.current) {
        names.current = [];
        setItems({});
        setOrder([]);
      }
      logged.current = false;
      names.current.push(...files.map((f) => f.name));
      const added = imp.add(files);
      setOrder((o) => [...o, ...added.map((a) => a.id)]);
    },
    [getImporter, update],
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
    // A retry belongs to the batch it retries: files chosen meanwhile join it, as they share its list.
    if (batch.current) batch.current.open = true;
    importer.current?.retry(ids);
  }, [order, items]);
  const fileFor = useCallback((id: string) => importer.current?.file(id), []);
  const dismissInterrupted = useCallback(() => setInterrupted(null), []);
  /** This tab's latest import batch, so a shortlist is linked only to files chosen here (spec 23). */
  const currentBatch = useCallback(() => batch.current?.id, []);

  const value = useMemo(
    () => ({ items: list, counts, reading, paused, worker, interrupted, add, pause, resume, retryFailed, fileFor, dismissInterrupted, currentBatch }),
    [list, counts, reading, paused, worker, interrupted, add, pause, resume, retryFailed, fileFor, dismissInterrupted, currentBatch],
  );
  return <QueueContext.Provider value={value}>{children}</QueueContext.Provider>;
}

export function useImportQueue(): Ctx {
  const c = useContext(QueueContext);
  if (!c) throw new Error("useImportQueue outside ImportQueueProvider");
  return c;
}
