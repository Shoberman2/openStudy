"use client";

// One importer for every format (spec 8.2 / 21). Each file becomes one or more inbox pages that stay
// together. A file counts as done only after its pages are saved; at most two files are read at once.
import { fileKind, readDocx, readPptx, readTextFile, type FileKind, type PageDraft } from "@/engine/formats";
import { IMPORT_STOPPED, type ImportSource } from "@/engine/imports";
import { titleInFolder } from "@/engine/folders";
import { cleanOcr, type OcrLine } from "@/engine/ocr-clean";
import { wordCount } from "@/engine/text";
import type { Page } from "@/engine/types";
import { newId } from "@/engine/util";
import { readImageSmart } from "./ai";
import { fileFolders } from "./folder-files";
import { deleteImage, imageHash, makeThumbnail, saveImage } from "./images";
import { parseWordList, wordListText } from "@/engine/words";
import { OcrPool, releaseCanvas, toCanvas } from "./ocr";

export type FileStatus = {
  id: string;
  name: string;
  kind: FileKind;
  status: "queued" | "reading" | "done" | "empty" | "skipped" | "duplicate" | "error";
  progress: number;
  /** Pages saved from this file. */
  pages: number;
  /** Pages from this file that were already in the library. */
  duplicates?: number;
  note?: string;
};

export const FINAL_STATUSES: FileStatus["status"][] = ["done", "empty", "skipped", "duplicate", "error"];
export const isFinal = (s: FileStatus) => FINAL_STATUSES.includes(s.status);

export type SaveResult = { added: Page[]; extended?: number; duplicates: number; already: boolean; resumed?: number; recorded?: number };

type Callbacks = {
  onStatus: (s: FileStatus) => void;
  /** Saves pages against what is stored now; rejects when storage fails. */
  commit: (pages: Page[], src: ImportSource) => Promise<SaveResult>;
  /** The same bytes were imported before and their pages are still there. */
  known?: (hash: string) => boolean;
  onWorker?: (s: string) => void;
};

export const SAVE_FAILED = "Could not save. Storage may be full.";

const PDF_CHUNK = 25;
const MAX_HASH_BYTES = 64 * 1024 * 1024;

/** Phone-shaped portrait screenshots get the Apple Books header/footer rules (spec 3.1). */
const isPhoneScreenshot = (w: number, h: number) => h / w >= 1.85;

/** SHA-256 of the file's bytes (spec 21), or undefined when it cannot be hashed. */
export async function fingerprintFile(file: Blob): Promise<string | undefined> {
  if (typeof crypto === "undefined" || !crypto.subtle || file.size > MAX_HASH_BYTES) return undefined;
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

function photoText(lines: OcrLine[]): { text: string; heading?: string } {
  // Keep line structure (bullets on a whiteboard); a big vertical gap starts a new paragraph.
  const sorted = lines.filter((l) => l.text.trim().length >= 2).sort((a, b) => a.top - b.top);
  const out: string[] = [];
  let prevBottom = -Infinity;
  let lineH = 0;
  for (const l of sorted) {
    const h = l.bottom - l.top;
    lineH = lineH ? (lineH + h) / 2 : h;
    if (out.length && l.top - prevBottom > lineH * 1.2) out.push("");
    out.push(l.text.trim());
    prevBottom = l.bottom;
  }
  const first = out.find(Boolean);
  const heading = first && first.length < 60 && !/[.]$/.test(first) && wordCount(first) <= 8 ? first : undefined;
  const body = heading ? out.slice(out.indexOf(first!) + 1) : out;
  return { text: body.join("\n").replace(/\n{3,}/g, "\n\n").trim(), heading };
}

type Draft = PageDraft & { image?: Blob };

/** Thrown to stop reading a file whose import another tab finished first. */
class AlreadyAdded extends Error {}

/** One file's reading: its hash, saves so far and what it found. */
class FileJob {
  hash?: string;
  chunk = 0;
  saved = 0;
  duplicates = 0;
  /** A retry: pages an earlier attempt saved count for this file again. */
  retry = false;
  already = false;
  lostPicture = false;
  constructor(
    readonly file: File,
    readonly status: FileStatus,
  ) {}
}

export class Importer {
  private pool: OcrPool;
  private queue: FileJob[] = [];
  private files = new Map<string, File>();
  private jobs = new Map<string, FileJob>();
  private running = 0;
  private paused = false;
  private stopped = false;
  private lastEmit = new Map<string, { at: number; progress: number }>();

  constructor(
    private cb: Callbacks,
    private concurrency = 2,
  ) {
    this.pool = new OcrPool(2, cb.onWorker);
  }

  get isPaused() {
    return this.paused;
  }

  /** Files still waiting or being read. */
  get active() {
    return this.queue.length + this.running;
  }

  add(files: File[]): FileStatus[] {
    if (this.stopped) return [];
    const added = files.map((file) => {
      const status: FileStatus = { id: newId(), name: file.name, kind: fileKind(file.name, file.type), status: "queued", progress: 0, pages: 0 };
      const job = new FileJob(file, status);
      this.files.set(status.id, file);
      this.jobs.set(status.id, job);
      this.queue.push(job);
      this.cb.onStatus({ ...status });
      return status;
    });
    this.pump();
    return added;
  }

  /** Files already started finish; nothing new starts until resume. */
  pause() {
    this.paused = true;
  }

  resume() {
    if (this.stopped) return;
    this.paused = false;
    this.pump();
  }

  /** Reads failed files again (they stay in memory for this). */
  retry(ids: string[]) {
    if (this.stopped) return;
    for (const id of ids) {
      const file = this.files.get(id);
      if (!file) continue;
      // Pages a half-read PDF already saved still count for this file.
      const before = this.jobs.get(id)?.saved ?? 0;
      const status: FileStatus = { id, name: file.name, kind: fileKind(file.name, file.type), status: "queued", progress: 0, pages: before };
      const job = new FileJob(file, status);
      job.saved = before;
      job.retry = true;
      this.jobs.set(id, job);
      this.queue.push(job);
      this.cb.onStatus({ ...status });
    }
    this.pump();
  }

  /** The original file, for a preview row or a retry. */
  file(id: string): File | undefined {
    return this.files.get(id);
  }

  private pump() {
    while (!this.paused && this.running < this.concurrency && this.queue.length) {
      const job = this.queue.shift()!;
      this.running++;
      void this.run(job).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private update(s: FileStatus, patch: Partial<FileStatus>) {
    Object.assign(s, patch);
    if (this.stopped) return;
    // Progress ticks are rate-limited; every other change goes out at once.
    const now = Date.now();
    const last = this.lastEmit.get(s.id);
    const progressOnly = Object.keys(patch).every((k) => k === "progress");
    if (progressOnly && last && now - last.at < 200 && Math.abs(s.progress - last.progress) < 0.1) return;
    this.lastEmit.set(s.id, { at: now, progress: s.progress });
    this.cb.onStatus({ ...s });
  }

  private async run(job: FileJob) {
    const s = job.status;
    this.update(s, { status: "reading" });
    try {
      job.hash = await fingerprintFile(job.file);
      if (this.stopped) throw new Error(IMPORT_STOPPED);
      if (job.hash && this.cb.known?.(job.hash)) {
        job.already = true;
        return this.finish(job);
      }
      switch (s.kind) {
        case "image":
          await this.readImage(job);
          break;
        case "pdf":
          await this.readPdfFile(job);
          break;
        case "pptx": {
          const r = await readPptx(await job.file.arrayBuffer());
          await this.save(job, r.pages, r.sourceTitle);
          break;
        }
        case "docx": {
          const r = await readDocx(await job.file.arrayBuffer());
          await this.save(job, r.pages, r.sourceTitle);
          break;
        }
        case "text": {
          const r = readTextFile(job.file.name, await job.file.text());
          // An R Markdown or Quarto file's front matter title names it (spec 25).
          await this.save(job, r.pages, r.sourceTitle);
          break;
        }
        default:
          return this.update(s, { status: "error", progress: 1, note: "Not a supported file" });
      }
      if (s.status === "reading") this.finish(job);
    } catch (e) {
      if (e instanceof AlreadyAdded) return this.finish(job);
      const msg = e instanceof Error ? e.message : "";
      this.update(s, { status: "error", progress: 1, note: msg === SAVE_FAILED || (msg && msg.length < 70) ? msg : "Could not read this file" });
    } finally {
      this.lastEmit.delete(s.id);
    }
  }

  /** Saves a chunk of a file: pictures first, then the pages in one step. Only saved pages count. */
  private async save(job: FileJob, drafts: Draft[], sourceTitle?: string, final = true) {
    // An empty last save of a chunked file still marks its import complete.
    if (!drafts.length && !(final && job.chunk > 0 && job.hash)) return;
    const now = new Date().toISOString();
    const photoTime = new Date(job.file.lastModified || Date.now()).toISOString();
    const pages: Page[] = drafts.map((d) => {
      const id = newId();
      return {
        id,
        projectId: null,
        kind: d.kind,
        text: d.text,
        heading: d.heading,
        header: d.kind === "screenshot" ? d.heading : undefined,
        sourceName: d.kind === "screenshot" ? undefined : job.file.name,
        sourceIndex: d.sourceIndex,
        sourceTitle,
        verbatim: d.verbatim,
        suggestedTitle: titleInFolder(d, fileFolders.get(job.file)),
        suggestedAuthor: d.suggestedAuthor,
        words: d.words,
        pageNumber: d.pageNumber,
        kindleLocation: d.kindleLocation,
        sourceBook: d.sourceBook,
        imageHash: d.imageHash,
        image: d.image ? `img:${id}` : undefined,
        createdAt: d.kind === "photo" ? photoTime : now,
      };
    });
    await Promise.all(
      pages.map(async (p, i) => {
        const blob = drafts[i].image;
        if (!blob || !p.image) return;
        try {
          await saveImage(p.image, blob);
        } catch {
          // Keep the text; the row says the picture was not saved.
          job.lostPicture = true;
          delete p.image;
        }
      }),
    );
    const dropImages = (list: Page[]) => Promise.all(list.map((p) => (p.image ? deleteImage(p.image).catch(() => undefined) : undefined)));
    // Reset (or leaving the app) stopped the import: nothing more is saved.
    if (this.stopped) {
      await dropImages(pages);
      throw new Error(IMPORT_STOPPED);
    }
    let r: SaveResult;
    try {
      r = await this.cb.commit(pages, { hash: job.hash, chunk: job.chunk, final });
    } catch (e) {
      await dropImages(pages);
      throw new Error(e instanceof Error && e.message === IMPORT_STOPPED ? IMPORT_STOPPED : SAVE_FAILED);
    }
    job.chunk++;
    const kept = new Set(r.added.map((p) => p.id));
    void dropImages(pages.filter((p) => !kept.has(p.id)));
    // A retry counts the file's pages as they now stand (some may have been deleted meanwhile).
    // A highlight made longer in place counts as saved: its longer version is in the library now.
    job.saved = job.retry && job.hash && r.recorded !== undefined ? r.recorded : job.saved + r.added.length + (r.extended ?? 0);
    // Positions an unfinished earlier import saved: already counted on a retry, otherwise not new.
    job.duplicates += r.duplicates + (job.retry ? 0 : (r.resumed ?? 0));
    this.update(job.status, { pages: job.saved, duplicates: job.duplicates });
    if (r.already) {
      job.already = true;
      throw new AlreadyAdded();
    }
  }

  private finish(job: FileJob, note?: string) {
    const s = job.status;
    const dup = job.duplicates ? `${job.duplicates} already in your library` : "";
    if (job.saved)
      return this.update(s, { status: "done", progress: 1, pages: job.saved, note: [job.lostPicture ? "Saved without the picture" : "", note ?? "", dup].filter(Boolean).join(", ") || undefined });
    if (job.already || job.duplicates) return this.update(s, { status: "duplicate", progress: 1, pages: 0, note: job.already ? "Already added" : "Already in your library" });
    this.update(s, { status: "empty", progress: 1, pages: 0, note: "No readable text" });
  }

  private async readImage(job: FileJob) {
    const s = job.status;
    const canvas = await toCanvas(job.file);
    try {
      const bitmap = await createImageBitmap(canvas);
      const thumb = await makeThumbnail(bitmap);
      bitmap.close();
      const phone = isPhoneScreenshot(canvas.width, canvas.height);
      const hash = imageHash(canvas);
      const kind = phone ? "screenshot" : "photo";
      // A photo of a vocabulary list is one word-list page (spec 10.2).
      const wordPage = (text: string) => {
        const wl = parseWordList(text, job.file.name);
        return wl.isWordList ? ({ kind, text: wordListText(text), words: wl.words, heading: "Words", sourceIndex: 1, image: thumb, imageHash: hash } as const) : null;
      };

      // Smart organize reads handwriting and diagrams far better; local OCR is the fallback.
      const smart = await readImageSmart(canvas).catch(() => null);
      if (this.stopped) throw new Error(IMPORT_STOPPED);
      if (smart && wordCount(smart.text) >= 5) {
        const wp = wordPage([smart.heading ?? "", smart.text].join("\n"));
        return this.save(job, [wp ?? { kind, text: smart.text, heading: smart.heading, sourceIndex: 1, image: thumb, imageHash: hash }]);
      }

      const out = await this.pool.recognize(canvas, (p) => this.update(s, { progress: p }));
      if (phone) {
        const cleaned = cleanOcr(out.lines, out.height);
        const wp = wordPage(cleaned.lines.join("\n"));
        if (wp) return this.save(job, [wp]);
        if (!cleaned.skipped)
          return this.save(job, [{ kind: "screenshot", text: cleaned.text, heading: cleaned.header, sourceIndex: 1, image: thumb, imageHash: hash, pageNumber: cleaned.pageNumber }]);
        return this.update(s, { status: "skipped", progress: 1, note: "Not a book page" });
      }
      const p = photoText(out.lines);
      const wp = wordPage([p.heading ?? "", p.text].join("\n"));
      if (wp) return this.save(job, [wp]);
      if (wordCount([p.heading ?? "", p.text].join(" ")) < 5) return this.update(s, { status: "empty", progress: 1, note: "No readable text" });
      return this.save(job, [{ kind: "photo", text: p.text || p.heading || "", heading: p.text ? p.heading : undefined, sourceIndex: 1, image: thumb, imageHash: hash }]);
    } finally {
      releaseCanvas(canvas);
    }
  }

  private async readPdfFile(job: FileJob) {
    const s = job.status;
    const { readPdfPages } = await import("./pdf");
    let drafts: Draft[] = [];
    let scanned = 0;
    let title: string | undefined;
    // Long PDFs save every 25 pages, so a reload keeps what was read.
    const flush = async (final: boolean) => {
      const chunk = drafts;
      drafts = [];
      await this.save(job, chunk, title, final);
    };
    await readPdfPages(await job.file.arrayBuffer(), async (pg, n, t) => {
      if (this.stopped) throw new Error(IMPORT_STOPPED);
      title = t;
      this.update(s, { progress: (pg.index - 1) / n, note: pg.scan ? `Reading scanned page ${pg.index}` : `Page ${pg.index} of ${n}` });
      if (pg.scan) {
        scanned++;
        const smart = await readImageSmart(pg.scan).catch(() => null);
        if (this.stopped) throw new Error(IMPORT_STOPPED);
        let text: string;
        let heading: string | undefined;
        if (smart) ({ text, heading } = smart);
        else {
          const out = await this.pool.recognize(pg.scan);
          ({ text, heading } = photoText(out.lines));
        }
        const bitmap = await createImageBitmap(pg.scan);
        const thumb = await makeThumbnail(bitmap);
        bitmap.close();
        if (wordCount([heading ?? "", text].join(" ")) >= 5) drafts.push({ kind: "pdf", text, heading, sourceIndex: pg.index, image: thumb });
      } else if (wordCount(pg.text) >= 3) drafts.push({ kind: "pdf", text: pg.text, heading: pg.heading, sourceIndex: pg.index });
      if (drafts.length >= PDF_CHUNK) await flush(false);
    });
    await flush(true);
    this.finish(job, scanned ? `${scanned} scanned page${scanned === 1 ? "" : "s"} read` : undefined);
  }

  /** Stops for good: nothing queued starts, and files being read save nothing more. */
  async dispose() {
    this.stopped = true;
    this.queue = [];
    this.paused = true;
    await this.pool.dispose();
  }
}
