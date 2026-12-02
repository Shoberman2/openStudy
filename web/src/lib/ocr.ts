"use client";

// Local OCR pool (spec 3.1 / 8.2 / 21). tesseract.js loads lazily, only when something needs reading,
// and its workers close after a minute with nothing to read.
import type { OcrLine } from "@/engine/ocr-clean";

type TWorker = Awaited<ReturnType<typeof import("tesseract.js")["createWorker"]>>;
type TBlock = { paragraphs: { lines: { text: string; bbox: { y0: number; y1: number } }[] }[] };

export type OcrOutput = { lines: OcrLine[]; height: number; width: number };
type Job = { canvas: HTMLCanvasElement; onProgress?: (p: number) => void; resolve: (o: OcrOutput) => void; reject: (e: unknown) => void };

const MAX_OCR_WIDTH = 1600;

export async function toCanvas(src: Blob | HTMLCanvasElement, maxWidth = MAX_OCR_WIDTH): Promise<HTMLCanvasElement> {
  if (src instanceof HTMLCanvasElement) return src;
  const bitmap = await createImageBitmap(src);
  const scale = Math.min(1, maxWidth / bitmap.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

/** Frees a canvas's pixels now instead of at garbage collection (iOS Safari caps canvas memory). */
export function releaseCanvas(c: HTMLCanvasElement | null | undefined) {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}

function linesFrom(blocks: TBlock[] | null): OcrLine[] {
  const out: OcrLine[] = [];
  for (const b of blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) out.push({ text: l.text.replace(/\n/g, " ").trim(), top: l.bbox.y0, bottom: l.bbox.y1 });
  return out;
}

export const READER_FAILED = "Could not load the text reader. Check your connection, then retry.";

/** The reader and its English data download once; past this the start counts as failed. */
const START_MS = 90_000;

type CreateWorker = (typeof import("tesseract.js"))["createWorker"];
type Logger = (m: { status: string; progress: number }) => void;

/**
 * tesseract.js 7 never settles `createWorker` when the language data fails to download (it only
 * reports that to `errorHandler`), so a failed start is caught there, and a start that hangs times
 * out. Later recognize errors reach their own promise; the handler keeps them from being thrown.
 */
export function startWorker(createWorker: CreateWorker, ms: number, logger: Logger): Promise<TWorker> {
  return new Promise<TWorker>((resolve, reject) => {
    let settled = false;
    const fail = (e: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e instanceof Error ? e : new Error(READER_FAILED));
    };
    const timer = setTimeout(() => fail(new Error(READER_FAILED)), ms);
    createWorker("eng", 1, { logger, errorHandler: (e: unknown) => fail(e) }).then((w) => {
      if (settled) return void w.terminate().catch(() => undefined);
      settled = true;
      clearTimeout(timer);
      resolve(w);
    }, fail);
  });
}

/** Workers of a stopped pool still starting; a new pool waits for them, so at most two run. */
let draining: Promise<unknown> = Promise.resolve();

export class OcrPool {
  private workers: TWorker[] = [];
  private busy: boolean[] = [];
  private current: (Job | null)[] = [];
  private starting: Promise<void> | null = null;
  private queue: Job[] = [];
  private idle: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  /** Disposed for good (the import stopped): nothing starts again. */
  private closed = false;

  constructor(
    private concurrency = 2,
    private onStatus?: (s: string) => void,
    private idleMs = 60_000,
    private startMs = START_MS,
  ) {}

  private start() {
    if (this.starting) return this.starting;
    const gen = this.generation;
    const starting = (async () => {
      this.onStatus?.("Loading the text reader");
      try {
        await draining;
        const { createWorker } = await import("tesseract.js");
        // Closed while the reader loaded (the import stopped): start nothing.
        if (gen !== this.generation) throw new Error(READER_FAILED);
        const made = await Promise.allSettled(
          Array.from({ length: this.concurrency }, (_, wi) =>
            startWorker(createWorker, this.startMs, (m) => {
              if (m.status === "recognizing text") this.current[wi]?.onProgress?.(m.progress);
            }),
          ),
        );
        const ok = made.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
        if (ok.length < made.length || gen !== this.generation) {
          await Promise.all(ok.map((w) => w.terminate().catch(() => undefined)));
          throw new Error(READER_FAILED);
        }
        this.workers = ok;
        this.busy = ok.map(() => false);
        this.current = ok.map(() => null);
      } finally {
        if (gen === this.generation) this.onStatus?.("");
      }
    })();
    this.starting = starting;
    // A failed start fails every waiting job; the next job tries again.
    starting.catch(() => {
      if (this.starting === starting) this.starting = null;
      for (const j of this.queue.splice(0)) j.reject(new Error(READER_FAILED));
    });
    return starting;
  }

  recognize(canvas: HTMLCanvasElement, onProgress?: (p: number) => void): Promise<OcrOutput> {
    if (this.closed) return Promise.reject(new Error("Import stopped"));
    return new Promise((resolve, reject) => {
      this.queue.push({ canvas, onProgress, resolve, reject });
      void this.pump();
    });
  }

  private async pump() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    try {
      await this.start();
    } catch {
      return;
    }
    for (let wi = 0; wi < this.workers.length; wi++) {
      if (this.busy[wi] || !this.queue.length) continue;
      const job = this.queue.shift()!;
      const worker = this.workers[wi];
      this.busy[wi] = true;
      this.current[wi] = job;
      worker
        .recognize(job.canvas, {}, { blocks: true, text: true })
        .then(({ data }) => job.resolve({ lines: linesFrom(data.blocks as unknown as TBlock[]), height: job.canvas.height, width: job.canvas.width }))
        .catch(job.reject)
        .finally(() => {
          if (this.workers[wi] !== worker) return;
          this.busy[wi] = false;
          this.current[wi] = null;
          void this.pump();
        });
    }
    if (!this.queue.length && !this.busy.some(Boolean) && this.workers.length) {
      this.idle = setTimeout(() => {
        if (!this.queue.length && !this.busy.some(Boolean)) void this.dispose(false);
      }, this.idleMs);
    }
  }

  /** Close the workers. `abort` also fails queued and running jobs (the import was stopped). */
  async dispose(abort = true) {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.generation++;
    const ws = this.workers;
    const running = this.current.filter((j): j is Job => !!j);
    const starting = this.starting;
    this.workers = [];
    this.busy = [];
    this.current = [];
    this.starting = null;
    const closing = Promise.all(ws.map((w) => w.terminate().catch(() => undefined)));
    if (abort) {
      this.closed = true;
      // A start in progress ends by closing its own workers (its generation is gone); the next pool
      // waits for that and for these workers to close.
      draining = Promise.all([draining, closing, starting?.catch(() => undefined)]);
      for (const j of [...this.queue.splice(0), ...running]) j.reject(new Error("Import stopped"));
    }
    await closing;
  }
}
