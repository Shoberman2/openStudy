import { describe, expect, it, vi } from "vitest";
import { OcrPool, READER_FAILED, startWorker } from "./ocr";

// tesseract.js stand-in for the pool test: each worker start waits until the test lets it finish.
const tess = vi.hoisted(() => ({ waiting: [] as (() => void)[], created: 0, live: 0, peak: 0 }));
vi.mock("tesseract.js", () => ({
  createWorker: () => {
    tess.created++;
    return new Promise((resolve) =>
      tess.waiting.push(() => {
        tess.live++;
        tess.peak = Math.max(tess.peak, tess.live);
        resolve({
          terminate: async () => void tess.live--,
          recognize: async () => ({ data: { blocks: [] } }),
        });
      }),
    );
  },
}));

type Opts = { errorHandler?: (e: unknown) => void };
// Stands in for tesseract.js createWorker; each case decides how the start goes.
const fake = (run: (opts: Opts) => Promise<unknown>) => ((_l: string, _o: number, opts: Opts) => run(opts)) as unknown as Parameters<typeof startWorker>[0];

describe("startWorker (spec 21)", () => {
  it("fails when the language data cannot be fetched, which tesseract.js only reports to errorHandler", async () => {
    const create = fake((opts) => {
      setTimeout(() => opts.errorHandler?.(new Error("Network error while fetching eng.traineddata")), 1);
      return new Promise(() => undefined);
    });
    await expect(startWorker(create, 1000, () => undefined)).rejects.toThrow("traineddata");
  });

  it("gives up on a start that never finishes", async () => {
    const create = fake(() => new Promise(() => undefined));
    await expect(startWorker(create, 10, () => undefined)).rejects.toThrow(READER_FAILED);
  });

  it("closes a worker that arrives after the start gave up", async () => {
    const terminate = vi.fn(async () => undefined);
    const create = fake(() => new Promise((r) => setTimeout(() => r({ terminate }), 30)));
    await expect(startWorker(create, 5, () => undefined)).rejects.toThrow(READER_FAILED);
    await new Promise((r) => setTimeout(r, 50));
    expect(terminate).toHaveBeenCalledOnce();
  });

  it("returns the worker when it starts", async () => {
    const worker = { terminate: async () => undefined };
    await expect(startWorker(fake(async () => worker), 1000, () => undefined)).resolves.toBe(worker);
  });
});

describe("OcrPool (spec 21)", () => {
  it("a new pool waits for a stopped pool's workers that were still starting, so at most two run", async () => {
    const canvas = { width: 10, height: 10 } as HTMLCanvasElement;
    const first = new OcrPool(2);
    void first.recognize(canvas).catch(() => undefined);
    await vi.waitFor(() => expect(tess.created).toBe(2));
    await first.dispose();
    const second = new OcrPool(2);
    const read = second.recognize(canvas);
    await new Promise((r) => setTimeout(r, 20));
    expect(tess.created).toBe(2);
    tess.waiting.splice(0).forEach((go) => go());
    await vi.waitFor(() => expect(tess.created).toBe(4));
    tess.waiting.splice(0).forEach((go) => go());
    await read;
    expect(tess.peak).toBe(2);
    await second.dispose();
  });
});

