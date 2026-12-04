import { afterEach, expect, it, vi } from "vitest";
import { commitPages } from "@/engine/imports";
import { emptyLibrary } from "@/engine/library";
import type { Library, Page } from "@/engine/types";
import { fingerprintFile, Importer, type FileStatus } from "./importer";

// Round-two review cases (GPT-6.2-Sol) for long PDFs, retries and stopping, with the PDF reader,
// OCR, smart reading and image storage replaced by controllable stand-ins.
const hooks = vi.hoisted(() => ({
  pages: 0,
  reads: 0,
  short: false,
  recognize: vi.fn(async () => ({ lines: [], height: 100, width: 100 })),
  smart: vi.fn(async () => null as null | { text: string }),
  saveImage: vi.fn(async () => undefined),
  deleteImage: vi.fn(async () => undefined),
}));
vi.mock("./pdf", () => ({
  readPdfPages: async (_: ArrayBuffer, onPage: (pg: { index: number; text: string }, n: number) => Promise<void>) => {
    hooks.reads = 0;
    for (let index = 1; index <= hooks.pages; index++) {
      hooks.reads++;
      await onPage({ index, text: hooks.short ? `concept ${index} has six vocabulary words` : "there is enough typed content for this page" }, hooks.pages);
    }
  },
}));
vi.mock("./ocr", () => ({
  OcrPool: class {
    dispose = async () => undefined;
    recognize = hooks.recognize;
  },
  toCanvas: async () => ({ width: 200, height: 100 }),
  releaseCanvas: () => undefined,
}));
vi.mock("./ai", () => ({ readImageSmart: hooks.smart }));
vi.mock("./images", () => ({ deleteImage: hooks.deleteImage, saveImage: hooks.saveImage, makeThumbnail: async () => new Blob(["thumb"]), imageHash: () => "image" }));

const idle = (imp: Importer) => vi.waitFor(() => expect(imp.active).toBe(0));
const pdf = () => new File(["sample"], "sample.pdf", { type: "application/pdf" });

afterEach(() => {
  hooks.short = false;
  vi.unstubAllGlobals();
});

it("stops a long PDF at the save that finds another tab finished it, and ends on a final status", async () => {
  hooks.pages = 80;
  let status!: FileStatus;
  const imp = new Importer({
    onStatus: (s) => (status = s),
    commit: async (pages, src) => (src.chunk === 0 ? { added: pages, duplicates: 0, already: false } : { added: [], duplicates: pages.length, already: true }),
  });
  imp.add([pdf()]);
  await idle(imp);
  expect(hooks.reads).toBe(50);
  expect(status).toMatchObject({ status: "done", pages: 25 });
  await imp.dispose();
});

it("a retry of a file another tab finished keeps the pages this file saved before", async () => {
  hooks.pages = 50;
  let status!: FileStatus;
  let finishedElsewhere = false;
  const imp = new Importer({
    onStatus: (s) => (status = s),
    known: () => finishedElsewhere,
    commit: async (pages, src) => {
      if (src.chunk! > 0) throw new Error("quota");
      return { added: pages, duplicates: 0, already: false };
    },
  });
  const [job] = imp.add([pdf()]);
  await idle(imp);
  expect(status).toMatchObject({ status: "error", pages: 25 });
  finishedElsewhere = true;
  imp.retry([job.id]);
  await idle(imp);
  expect(status).toMatchObject({ status: "done", pages: 25 });
  await imp.dispose();
});

it("finishes a file whose old finished record has no pages left, even when its first part is a duplicate", async () => {
  const f = pdf();
  const hash = (await fingerprintFile(f))!;
  const sameText = "there is enough typed content for this page";
  const page: Page = { id: "replacement", projectId: null, kind: "pdf", text: sameText, createdAt: "2026-12-02" };
  const lib: Library = { ...emptyLibrary(), pages: [page], webStudy: { schema: 1, imports: { [hash]: { at: "2026-12-02", pageIds: ["deleted"] } } } };
  const first = commitPages(lib, [{ ...page, id: "first" }], { hash, chunk: 0, final: false });
  expect(first).toMatchObject({ already: false, duplicates: 1, added: [] });
  const second = commitPages(first.lib, [{ ...page, id: "rest", text: "Bubble sort repeatedly compares adjacent values and exchanges them into order." }], { hash, chunk: 1, final: true });
  expect(second.added.map((x) => x.id)).toEqual(["rest"]);
});

it("does not start OCR after it is stopped while a smart read was pending", async () => {
  let smartStarted!: () => void;
  const started = new Promise<void>((r) => (smartStarted = r));
  let finishSmart!: () => void;
  hooks.smart.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishSmart = () => resolve(null);
        smartStarted();
      }),
  );
  vi.stubGlobal("createImageBitmap", async () => ({ close() {} }));
  const count = hooks.recognize.mock.calls.length;
  const commit = vi.fn(async () => ({ added: [], duplicates: 0, already: false }));
  const imp = new Importer({ onStatus() {}, commit });
  imp.add([new File(["photo"], "photo.png", { type: "image/png" })]);
  await started;
  await imp.dispose();
  finishSmart();
  await idle(imp);
  expect(commit).not.toHaveBeenCalled();
  expect(hooks.recognize.mock.calls.length).toBe(count);
  expect(imp.add([new File(["x"], "late.txt", { type: "text/plain" })])).toEqual([]);
});

it("removes stored pictures before it reports a failed save", async () => {
  let status!: FileStatus;
  vi.stubGlobal("createImageBitmap", async () => ({ close() {} }));
  hooks.smart.mockResolvedValueOnce({ text: "enough distinct words to be saved as one photo" });
  let clean!: () => void;
  hooks.deleteImage.mockImplementationOnce(() => new Promise<undefined>((r) => (clean = () => r(undefined))));
  const imp = new Importer({
    onStatus: (s) => (status = s),
    commit: async () => {
      throw new Error("quota");
    },
  });
  imp.add([new File(["photo"], "photo.png", { type: "image/png" })]);
  await vi.waitFor(() => expect(hooks.deleteImage).toHaveBeenCalled());
  expect(status.status).toBe("reading");
  clean();
  await idle(imp);
  expect(status).toMatchObject({ status: "error", pages: 0, note: "Could not save. Storage may be full." });
});

it("a retry of a half-saved PDF with short pages does not save the same pages twice", async () => {
  hooks.pages = 26;
  hooks.short = true;
  let lib = emptyLibrary();
  let status!: FileStatus;
  let failed = false;
  const imp = new Importer({
    onStatus: (s) => (status = s),
    commit: async (pages, src) => {
      if (src.final && !failed) {
        failed = true;
        throw new Error("quota");
      }
      const r = commitPages(lib, pages, src);
      lib = r.lib;
      return r;
    },
  });
  const [job] = imp.add([pdf()]);
  await idle(imp);
  expect(status).toMatchObject({ status: "error", pages: 25 });
  expect(Object.values(lib.webStudy!.imports!)[0].partial).toBe(true);
  imp.retry([job.id]);
  await idle(imp);
  await imp.dispose();
  expect(lib.pages).toHaveLength(26);
  expect(status).toMatchObject({ status: "done", pages: 26 });
});

it("a retry after one of the file's saved pages was deleted counts the pages as they stand", async () => {
  hooks.pages = 26;
  hooks.short = true;
  let lib = emptyLibrary();
  let status!: FileStatus;
  let failed = false;
  const imp = new Importer({
    onStatus: (s) => (status = s),
    commit: async (pages, src) => {
      if (src.final && !failed) {
        failed = true;
        throw new Error("quota");
      }
      const r = commitPages(lib, pages, src);
      lib = r.lib;
      return r;
    },
  });
  const [job] = imp.add([pdf()]);
  await idle(imp);
  lib = { ...lib, pages: lib.pages.slice(1) };
  imp.retry([job.id]);
  await idle(imp);
  await imp.dispose();
  expect(lib.pages).toHaveLength(26);
  expect(status).toMatchObject({ status: "done", pages: 26 });
});


it("an R Markdown file's front matter title names its pages (spec 25)", async () => {
  let saved: Page[] = [];
  const imp = new Importer({
    onStatus: () => undefined,
    commit: async (pages) => {
      saved = pages;
      return { added: pages, duplicates: 0, already: false };
    },
  });
  const rmd = ["---", 'title: "Design Study"', "---", "", "# Introduction", "", "A study design names its outcome before the data are collected."].join("\n");
  imp.add([new File([rmd], "design.Rmd", { type: "text/plain" })]);
  await idle(imp);
  expect(saved.length).toBeGreaterThan(0);
  expect(saved.every((p) => p.sourceTitle === "Design Study")).toBe(true);
  await imp.dispose();
});
