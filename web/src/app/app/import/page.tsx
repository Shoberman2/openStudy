"use client";

import { CircleAlert, CircleCheck, FileText, FolderOpen, Image as ImageIcon, LoaderCircle, NotebookText, Presentation, Upload } from "lucide-react";
import Link from "next/link";
import { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { hasBridgeMarker, importNotes, isNotesExport, notesSummary, parseBridgeText, type AppleNote } from "@/engine/applenotes";
import { logEvent } from "@/engine/library";
import { parseNotes, stripHtml } from "@/engine/notes";
import { dropDuplicates, keepSourceBook } from "@/engine/dedupe";
import { parseWordList, wordListText } from "@/engine/words";
import type { Library, Page as LibPage } from "@/engine/types";
import { localDay, newId } from "@/engine/util";
import { exportPilotRun, latestRun, openRun, prunePilot, startPilot, stopPilot } from "@/engine/pilot";
import { fileKind, type FileKind } from "@/engine/formats";
import { byPath, folderSetName, isHiddenPath } from "@/engine/folders";
import { canPickFolders, droppedEntries, fileFolders, pickedFolderFiles, readDropped, type FolderRead } from "@/lib/folder-files";
import type { FileStatus } from "@/lib/importer";
import { useImportQueue } from "@/lib/import-queue";
import { fetchLocalNotes, localNotesOn } from "@/lib/ai";
import { useLibrary } from "@/lib/store";
import { sortablePages } from "@/engine/triage";
import { BackHeader, Loading, Page } from "@/components/app/AppChrome";
import { ProgressBar } from "@/components/ui/basics";

type Mode = "files" | "notes";

/** Adds pages, dropping duplicates of the library and of each other (spec 10.3). */
function addPages(lib: Library, pages: LibPage[]): { lib: Library; added: number; duplicates: number } {
  const { fresh, duplicates } = dropDuplicates(lib.pages, pages.filter((p) => p.text.trim()));
  return { lib: { ...lib, pages: [...lib.pages, ...fresh.map(keepSourceBook)] }, added: fresh.length, duplicates };
}

const dupLine = (n: number) => (n ? ` ${n} ${n === 1 ? "was a duplicate" : "were duplicates"}.` : "");

/** Apple Notes (export file, local route or Shortcut text) into the inbox (spec 9.3). */
function addNotes(lib: Library, notes: AppleNote[], source: string): { lib: Library; summary: string } {
  const known = new Set(lib.pages.map((p) => p.noteId).filter((x): x is string => !!x));
  const r = importNotes(notes, known);
  const added = addPages(lib, r.pages);
  let next = logEvent(added.lib, "import", { kind: "notes_app", count: added.added, skipped: r.empty + r.already, duplicates: added.duplicates });
  next = logEvent(next, "library_scan", { source, checked: notes.length, found: r.notes });
  return { lib: next, summary: notesSummary({ ...r, pages: r.pages.slice(0, added.added) }) + dupLine(added.duplicates) };
}

export default function ImportPage() {
  return (
    <Suspense fallback={<Loading />}>
      <ImportInner />
    </Suspense>
  );
}

function ImportInner() {
  const { lib, ready, update } = useLibrary();
  const params = useSearchParams();
  const [mode, setMode] = useState<Mode>(params.get("mode") === "notes" ? "notes" : "files");

  if (!ready) return <Loading />;
  const inbox = sortablePages(lib).length;

  return (
    <>
      <BackHeader href="/app" title="Add notes" />
      <Page>
        <div className="grid grid-cols-2 gap-2 rounded-[16px] bg-shelf p-1.5" role="tablist">
          {(["files", "notes"] as const).map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={`h-11 rounded-[12px] font-extrabold transition-colors ${mode === m ? "bg-paper text-ink shadow-[0_2px_0_var(--line)]" : "text-muted"}`}
            >
              {m === "files" ? "Files and photos" : "Paste text"}
            </button>
          ))}
        </div>
        <Link href="/app/excerpt" className="mt-4 inline-block text-[16px] font-extrabold text-blue hover:underline">
          Save from Apple Books
        </Link>
        <AppleNotes update={update} />
        <div className="mt-6">{mode === "files" ? <Files update={update} /> : <Notes update={update} />}</div>
        {inbox > 0 && (
          <div className="mt-8 flex items-center justify-between gap-3 rounded-[16px] bg-shelf p-4">
            <p className="font-bold">
              {inbox} page{inbox === 1 ? "" : "s"} ready to sort
            </p>
            <Link href="/app/sort" className="btn btn-sm">
              Sort pages
            </Link>
          </div>
        )}
        <PilotFooter lib={lib} update={update} join={params.get("pilot") === "join"} />
      </Page>
    </>
  );
}

/**
 * The pilot's own controls (spec 23). Hidden unless this device joined through the pilot link
 * (`/app/import?pilot=join`), so it is never shown to anyone as a feature.
 */
function PilotFooter({ lib, update, join }: { lib: Library; update: (fn: (l: Library) => Library) => void; join: boolean }) {
  const joined = useRef(false);
  useEffect(() => {
    if (!join || joined.current) return;
    joined.current = true;
    update((l) => startPilot(l));
    // Drop the parameter so a reload or a shared address does not join again.
    const url = new URL(window.location.href);
    url.searchParams.delete("pilot");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [join, update]);
  const run = latestRun(lib);
  const hasRun = !!run;
  // Old pilot data goes when the footer is seen, not only when something new is recorded.
  useEffect(() => {
    if (hasRun) update((l) => prunePilot(l));
  }, [hasRun, update]);
  if (!run) return null;
  const recording = !!openRun(lib);
  const download = () => {
    const data = exportPilotRun(lib);
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `openstudy-pilot-${localDay()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <section className="mt-10 rounded-[16px] bg-shelf p-4" aria-label="Pilot" data-testid="pilot-footer">
      <p className="font-extrabold">{recording ? "Pilot recording is on" : "Pilot recording is off"}</p>
      <p className="mt-1 text-[15px] text-muted">It keeps counts and times on this device. Never your pages, answers or name.</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button className="btn btn-sm btn-secondary" onClick={download}>
          Download pilot data
        </button>
        {recording && (
          <button className="btn btn-sm btn-secondary" onClick={() => update((l) => stopPilot(l))}>
            Stop recording
          </button>
        )}
      </div>
    </section>
  );
}

/** "Bring in Apple Notes": only when the web app runs locally on a Mac with `npm run dev:notes`. */
function AppleNotes({ update }: { update: (fn: (l: Library) => Library) => void }) {
  const [on, setOn] = useState(false);
  const [state, setState] = useState<"idle" | "reading" | "permission" | "failed">("idle");
  const [summary, setSummary] = useState("");
  useEffect(() => {
    void localNotesOn().then(setOn);
  }, []);
  if (!on) return null;

  const run = async () => {
    setState("reading");
    setSummary("");
    const res = await fetchLocalNotes();
    if (typeof res === "string") return setState(res);
    let text = "";
    update((l) => {
      const r = addNotes(l, res.notes, "notes");
      text = r.summary;
      return r.lib;
    });
    setSummary(text);
    setState("idle");
  };

  return (
    <section className="mb-6 flex flex-wrap items-center gap-4 rounded-[16px] bg-shelf p-4" data-testid="apple-notes">
      <span className="flex h-12 w-12 flex-none items-center justify-center rounded-[14px] bg-shelf text-blue">
        <NotebookText size={24} strokeWidth={2.5} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-extrabold">Apple Notes on this Mac</p>
        <p className="text-[14px] font-semibold text-muted">
          {state === "reading"
            ? "Reading your notes. macOS may ask to let OpenStudy control Notes."
            : state === "permission"
              ? "Notes access was blocked. Allow it in System Settings, Privacy & Security, Automation, then try again."
              : state === "failed"
                ? "Could not read Notes. Is the Notes app set up on this Mac?"
                : summary || "Every note, in every folder. Notes you already added are skipped."}
        </p>
      </div>
      <button className="btn btn-sm" onClick={() => void run()} disabled={state === "reading"}>
        {state === "reading" ? <LoaderCircle size={18} className="animate-spin" /> : <NotebookText size={18} strokeWidth={2.5} />} Bring in Apple Notes
      </button>
    </section>
  );
}

const noSubscribe = () => () => {};

const KIND_ICON: Record<FileKind, typeof FileText> = { image: ImageIcon, pdf: FileText, pptx: Presentation, docx: FileText, text: FileText, unknown: FileText };

/** Lists longer than this show the files still working and the ones that need attention (spec 21). */
const FULL_LIST = 12;

function Files({ update }: { update: (fn: (l: Library) => Library) => void }) {
  const queue = useImportQueue();
  const { items: list, counts, reading, paused, worker, interrupted } = queue;
  const [dragging, setDragging] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const [notesMsg, setNotesMsg] = useState("");
  const [leftOut, setLeftOut] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  // Only where a browser can pick a whole folder (not iPhone or iPad Safari); the server renders without it.
  const folders = useSyncExternalStore(noSubscribe, canPickFolders, () => false);
  const { onReset } = useLibrary();
  const addFiles = async (all: File[]) => {
    // Files chosen before a Reset (here or in another tab) are not added after it, even when this
    // screen has closed while they were read (spec 21).
    const chosen = { reset: false };
    const off = onReset(() => void (chosen.reset = true));
    try {
      // apple-notes.json from scripts/export-notes.mjs is read here, not by the file importer.
      const json = all.filter((f) => /\.json$/i.test(f.name) || f.type === "application/json");
      const files = all.filter((f) => !json.includes(f));
      for (const f of json) {
        let data: unknown = null;
        try {
          data = JSON.parse(await f.text());
        } catch {
          /* not JSON */
        }
        if (chosen.reset) return;
        if (!isNotesExport(data)) {
          setNotesMsg(`${f.name} is not an Apple Notes export.`);
          continue;
        }
        let text = "";
        update((l) => {
          const r = addNotes(l, data.notes, "notes");
          text = r.summary;
          return r.lib;
        });
        setNotesMsg(text);
      }
      if (files.length && !chosen.reset) await queue.add(files);
    } finally {
      off();
    }
  };

  /**
   * Whole folders (spec 47): every file that OpenStudy reads, in the folder's own order; each folder
   * becomes a study set named after it (the folder directly inside the chosen one, or the chosen one).
   */
  const addFolderFiles = async (picked: FolderRead | Promise<FolderRead>) => {
    // A Reset while a dropped folder is still being read (here or in another tab): nothing from it is added.
    const chosen = { reset: false };
    const off = onReset(() => void (chosen.reset = true));
    let found: FolderRead;
    try {
      found = await picked;
    } finally {
      off();
    }
    if (chosen.reset) return;
    const visible = found.files.filter((e) => !isHiddenPath(e.path));
    const readable = byPath(
      visible.filter((e) => fileKind(e.file.name, e.file.type) !== "unknown"),
      (e) => e.path,
    );
    const left = visible.length - readable.length;
    setLeftOut(
      [
        left ? `Left out ${left} file${left === 1 ? "" : "s"} that ${left === 1 ? "is not" : "are not"} notes, slides, documents or pictures.` : "",
        found.failed ? `Could not open ${found.failed} ${found.failed === 1 ? "item" : "items"} in the folder.` : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
    const sets = new Set<string>();
    for (const e of readable) {
      const name = folderSetName(e.path);
      if (name) {
        fileFolders.set(e.file, name);
        sets.add(name.toLowerCase());
      }
    }
    if (!readable.length) return;
    update((l) => logEvent(l, "folder_import", { files: readable.length, sets: sets.size, left, failed: found.failed }));
    await addFiles(readable.map((e) => e.file));
  };

  const { finished, pages, attention, failed, duplicates } = counts;
  const done = !reading;
  const empty = list.filter((i) => i.status === "empty").length;
  const skipped = list.filter((i) => i.status === "skipped").length;
  const overall = list.length ? list.reduce((s, i) => s + (i.status === "queued" ? 0 : i.progress), 0) / list.length : 0;
  const summary = [
    `Added ${pages} page${pages === 1 ? "" : "s"} from ${list.length} file${list.length === 1 ? "" : "s"}.`,
    empty ? `${empty} had no readable text.` : "",
    skipped ? `${skipped} skipped (not book pages).` : "",
    failed ? `${failed} could not be read or saved.` : "",
    dupLine(duplicates).trim(),
  ]
    .filter(Boolean)
    .join(" ");
  const shown = showAll || list.length <= FULL_LIST ? list : list.filter((i) => i.status === "reading" || i.status === "error" || i.status === "empty" || i.status === "skipped");

  return (
    <div>
      {interrupted && !list.length && (
        <section className="mb-6 rounded-[16px] bg-shelf p-4" role="status" data-testid="import-interrupted">
          <p className="font-extrabold">Import stopped before it finished.</p>
          <p className="mt-1 text-[16px] text-muted">
            {interrupted.finished} of {interrupted.total} files were done.{" "}
            {interrupted.folder && interrupted.loose
              ? "Choose the folder again, then the other files, to finish; ones already added are skipped."
              : interrupted.folder
                ? "Choose the folder again to finish, so every page keeps its folder's set; files already added are skipped."
                : "Choose the files again to finish; ones already added are skipped."}
          </p>
          <button className="mt-2 min-h-11 font-extrabold text-blue hover:underline" onClick={queue.dismissInterrupted}>
            Dismiss
          </button>
        </section>
      )}
      {/* The drop zone: a click anywhere opens the file picker; its two buttons are the controls a keyboard reaches. */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          // A dropped folder is read whole; the entries must be taken while the drop event lasts. Files
          // dropped beside it (an Apple Notes export too) go the usual way.
          const dropped = droppedEntries(e.dataTransfer);
          if (!dropped) return void addFiles([...e.dataTransfer.files]);
          if (dropped.loose.length) void addFiles(dropped.loose);
          void addFolderFiles(readDropped(dropped.folders));
        }}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest("button, input")) fileInput.current?.click();
        }}
        data-testid="drop-zone"
        className={`flex cursor-pointer flex-col items-center justify-center rounded-[20px] border-2 border-dashed px-5 py-10 text-center transition-colors ${dragging ? "border-blue bg-blue-soft" : "border-[var(--line-strong)] bg-shelf"}`}
      >
        <input
          ref={fileInput}
          type="file"
          multiple
          accept="image/*,.pdf,application/pdf,.pptx,.docx,.txt,.md,.markdown,.html,.htm,.r,.rmd,.qmd,text/plain,text/markdown,text/html,.json,application/json"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          data-testid="file-input"
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <span className="flex h-14 w-14 items-center justify-center rounded-[16px] bg-paper text-blue" style={{ boxShadow: "0 3px 0 var(--line)" }}>
          <Upload size={28} strokeWidth={2.5} />
        </span>
        <span className="mt-4 max-w-[420px] text-[20px] font-black leading-tight">Drop your notes, slides, PDFs, docs, photos or whole folders.</span>
        <span className="mt-2 max-w-[380px] text-[15px] text-muted">
          Each folder becomes its own study set. Read on this device. From Keynote or Google Slides, export to .pptx or .pdf first. For Kindle highlights, add My Clippings.txt from the Kindle&apos;s documents folder.
        </span>
        <span className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <button type="button" className="btn btn-sm" data-testid="choose-files" onClick={() => fileInput.current?.click()}>
            <Upload size={18} strokeWidth={2.5} /> Choose files
          </button>
          {folders && (
            <button type="button" className="btn btn-sm btn-secondary" data-testid="choose-folder" onClick={() => folderInput.current?.click()}>
              <FolderOpen size={18} strokeWidth={2.5} /> Choose a folder
            </button>
          )}
        </span>
      </div>

      <input
        ref={(el) => {
          folderInput.current = el;
          if (el) el.webkitdirectory = true;
        }}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid="folder-input"
        onChange={(e) => {
          void addFolderFiles({ files: pickedFolderFiles(e.target.files), failed: 0 });
          e.target.value = "";
        }}
      />
      {/* Always in the page, so a screen reader hears what a folder left out when it appears. */}
      <p role="status" className={leftOut ? "mt-4 text-[16px] font-bold text-muted" : "sr-only"}>
        {leftOut}
      </p>
      {notesMsg && (
        <p className="anim-fade mt-4 flex items-center gap-2 font-bold text-ink" aria-live="polite">
          <CircleCheck size={20} strokeWidth={2.75} className="text-green" /> {notesMsg}
        </p>
      )}
      {list.length > 0 && (
        <section className="mt-6" data-testid="import-batch">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1" aria-live="polite">
            <p className="font-extrabold">{done ? "Done reading" : paused ? `Paused at ${finished} of ${list.length}` : `Reading ${finished} of ${list.length}`}</p>
            <p className="text-[14px] font-bold text-muted">{worker || (done ? summary : `${pages} page${pages === 1 ? "" : "s"} saved`)}</p>
          </div>
          <ProgressBar value={done ? 1 : overall} label="Import progress" />
          {done && <p className="sr-only" data-testid="import-summary">{summary}</p>}
          {(attention > 0 || reading || failed > 0) && (
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              {attention > 0 && <p className="mr-auto text-[16px] font-bold text-muted">{attention} need{attention === 1 ? "s" : ""} attention</p>}
              {reading && pages >= 3 && (
                <Link href="/app/sort" className="btn btn-sm btn-secondary">
                  Practice now
                </Link>
              )}
              {reading && (
                <button className="min-h-11 font-extrabold text-blue hover:underline" onClick={paused ? queue.resume : queue.pause}>
                  {paused ? "Resume import" : "Pause import"}
                </button>
              )}
              {failed > 0 && (
                <button className="min-h-11 font-extrabold text-blue hover:underline" onClick={queue.retryFailed}>
                  Retry failed files
                </button>
              )}
            </div>
          )}
          <ul className="mt-4 grid grid-cols-1 gap-2.5">
            {shown.map((it) => (
              <FileRow key={it.id} it={it} file={it.kind === "image" ? queue.fileFor(it.id) : undefined} />
            ))}
          </ul>
          {shown.length < list.length && (
            <button className="mt-3 min-h-11 font-extrabold text-blue hover:underline" onClick={() => setShowAll(true)}>
              Show all {list.length} files
            </button>
          )}
        </section>
      )}
    </div>
  );
}

/** One file. A picture's preview exists only while its row is on screen (spec 21). */
function FileRow({ it, file }: { it: FileStatus; file?: File }) {
  const Icon = KIND_ICON[it.kind];
  const row = useRef<HTMLLIElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const el = row.current;
    if (!file || !el || typeof IntersectionObserver === "undefined") return;
    let made: string | null = null;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting && !made) {
        made = URL.createObjectURL(file);
        setUrl(made);
      } else if (!e.isIntersecting && made) {
        URL.revokeObjectURL(made);
        made = null;
        setUrl(null);
      }
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => {
      io.disconnect();
      if (made) URL.revokeObjectURL(made);
    };
  }, [file]);
  const dim = it.status === "skipped" || it.status === "empty" || it.status === "duplicate";
  return (
    <li ref={row} className="flex items-center gap-3 rounded-[14px] bg-shelf p-2.5" data-testid="import-item" data-status={it.status}>
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" decoding="async" className={`h-12 w-12 flex-none rounded-[10px] border-2 border-line object-cover ${dim ? "opacity-40" : ""}`} />
      ) : (
        <span className="flex h-12 w-12 flex-none items-center justify-center rounded-[10px] bg-shelf text-ink">
          <Icon size={22} strokeWidth={2.25} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate font-bold">{it.name}</p>
        <p className="truncate text-[13px] font-semibold text-muted">
          {it.status === "done"
            ? `${it.pages} page${it.pages === 1 ? "" : "s"}${it.note ? `, ${it.note}` : ""}`
            : it.status === "reading"
              ? it.note ?? (it.kind === "image" ? `Reading ${Math.round(it.progress * 100)}%` : "Reading")
              : it.status === "queued"
                ? "Waiting"
                : it.note}
        </p>
      </div>
      <span className="flex-none">
        {it.status === "done" && <CircleCheck size={20} strokeWidth={2.75} className="text-green" />}
        {it.status === "duplicate" && <CircleCheck size={20} strokeWidth={2.75} className="text-muted" />}
        {(it.status === "empty" || it.status === "skipped") && <CircleAlert size={20} strokeWidth={2.75} className="text-muted" />}
        {it.status === "error" && <CircleAlert size={20} strokeWidth={2.75} className="text-red" />}
        {(it.status === "reading" || it.status === "queued") && <LoaderCircle size={20} strokeWidth={2.75} className={`text-blue ${it.status === "reading" ? "animate-spin" : "opacity-40"}`} />}
      </span>
    </li>
  );
}

function Notes({ update }: { update: (fn: (l: Library) => Library) => void }) {
  const [text, setText] = useState("");
  const [added, setAdded] = useState<{ count: number; books: number; words?: number; duplicates: number } | null>(null);
  const bridge = useMemo(() => (hasBridgeMarker(text) ? parseBridgeText(text) : null), [text]);
  const wordList = useMemo(() => {
    if (!text.trim() || bridge || /Excerpt From/i.test(text)) return null;
    const wl = parseWordList(text);
    return wl.isWordList ? wl.words : null;
  }, [text, bridge]);
  const parsed = useMemo(() => (text.trim() && !bridge && !wordList ? parseNotes(text) : []), [text, bridge, wordList]);
  const books = new Set(parsed.map((p) => p.suggestedTitle ?? "")).size;

  const [bridgeMsg, setBridgeMsg] = useState("");
  const addBridge = () => {
    let msg = "";
    update((l) => {
      const r = addNotes(l, bridge ?? [], "shortcut");
      msg = r.summary;
      return r.lib;
    });
    setBridgeMsg(msg);
    setText("");
  };

  const add = () => {
    const now = new Date().toISOString();
    const pages: LibPage[] = wordList
      ? [{ id: newId(), projectId: null, kind: "note", text: wordListText(text), words: wordList, heading: "Words", createdAt: now }]
      : parsed.map((p) => ({
      id: newId(),
      projectId: null,
      kind: "note",
      text: p.text,
      suggestedTitle: p.suggestedTitle,
      suggestedAuthor: p.suggestedAuthor,
      verbatim: p.verbatim || undefined,
      createdAt: now,
    }));
    let count = 0;
    let duplicates = 0;
    update((l) => {
      const r = addPages(l, pages);
      count = r.added;
      duplicates = r.duplicates;
      return logEvent(r.lib, "import", { kind: wordList ? "words" : "paste", count: r.added, skipped: pages.length - r.added, duplicates: r.duplicates });
    });
    setAdded({ count, books, words: wordList?.length, duplicates });
    setText("");
  };

  const onFiles = async (files: FileList | null) => {
    const parts: string[] = [];
    for (const f of [...(files ?? [])]) {
      const raw = await f.text();
      parts.push(/\.html?$/i.test(f.name) || f.type === "text/html" ? stripHtml(raw) : raw);
    }
    if (parts.length) setText((t) => [t, ...parts].filter(Boolean).join("\n\n"));
  };

  return (
    <div>
      <p className="text-muted">
        Paste class notes, code or book excerpts.
      </p>
      <textarea
        className="input mt-4 min-h-[260px] !font-normal !text-[17px] leading-relaxed"
        placeholder={"head(df) returns the first six rows of a data frame.\nBinary search runs in O(log n) time on a sorted list."}
        value={text}
        aria-label="Pasted notes"
        onChange={(e) => {
          setText(e.target.value);
          setAdded(null);
        }}
      />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <label className="flex cursor-pointer items-center gap-2 text-[15px] font-bold text-blue hover:underline">
          <FileText size={18} strokeWidth={2.5} /> Open .txt, .md or .html
          <input type="file" accept=".txt,.md,.markdown,.html,.htm,text/plain,text/markdown,text/html" multiple className="sr-only" onChange={(e) => void onFiles(e.target.files)} />
        </label>
        <p className="text-[14px] font-bold text-muted">
          {wordList ? `A word list with ${wordList.length} word${wordList.length === 1 ? "" : "s"}` : parsed.length ? `${parsed.length} excerpt${parsed.length === 1 ? "" : "s"}${books > 1 || parsed[0]?.suggestedTitle ? ` from ${books} book${books === 1 ? "" : "s"}` : ""}` : ""}
        </p>
      </div>
      {bridge ? (
        <button className="btn btn-block mt-5" disabled={!bridge.length} onClick={addBridge}>
          Add {bridge.length} note{bridge.length === 1 ? "" : "s"}
        </button>
      ) : wordList ? (
        <button className="btn btn-block mt-5" onClick={add}>
          Add {wordList.length} word{wordList.length === 1 ? "" : "s"}
        </button>
      ) : (
        <button className="btn btn-block mt-5" disabled={!parsed.length} onClick={add}>
          {parsed.length ? `Add ${parsed.length} excerpt${parsed.length === 1 ? "" : "s"}` : "Add excerpts"}
        </button>
      )}
      {bridgeMsg && (
        <p className="anim-fade mt-4 flex items-center gap-2 font-bold text-green">
          <CircleCheck size={20} strokeWidth={2.75} /> {bridgeMsg}
        </p>
      )}
      {added && (
        <p className="anim-fade mt-4 flex items-center gap-2 font-bold text-green">
          <CircleCheck size={20} strokeWidth={2.75} />
          {added.words && added.count ? ` Added a word list with ${added.words} word${added.words === 1 ? "" : "s"}.` : ` Added ${added.count} page${added.count === 1 ? "" : "s"}.`}
          {dupLine(added.duplicates)}
        </p>
      )}
    </div>
  );
}
