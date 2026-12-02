import { describe, expect, it, vi } from "vitest";
import { READER_FAILED, startWorker } from "./ocr";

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
