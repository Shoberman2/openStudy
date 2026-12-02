import { describe, expect, it } from "vitest";
import type { ImportSource } from "@/engine/imports";
import type { Page } from "@/engine/types";
import { countItems } from "./import-queue";
import { fingerprintFile, Importer, SAVE_FAILED, type FileStatus, type SaveResult } from "./importer";

const note = (i: number) => new File([`# Topic ${i}\n\nIdea number ${i} says binary search halves the range on every step of the loop.`], `n${i}.txt`, { type: "text/plain" });

function harness(opts: { commit?: (pages: Page[], src: ImportSource) => Promise<SaveResult>; known?: (h: string) => boolean } = {}) {
  const statuses = new Map<string, FileStatus>();
  const commits: { pages: Page[]; src: ImportSource }[] = [];
  const importer = new Importer({
    onStatus: (s) => statuses.set(s.id, s),
    known: opts.known,
    commit:
      opts.commit ??
      (async (pages, src) => {
        commits.push({ pages, src });
        return { added: pages, duplicates: 0, already: false };
      }),
  });
  const settled = async () => {
    for (let i = 0; i < 200 && [...statuses.values()].some((s) => s.status === "queued" || s.status === "reading"); i++) await new Promise((r) => setTimeout(r, 5));
  };
  return { importer, statuses, commits, settled };
}

describe("Importer (spec 21)", () => {
  it("reads at most two files at once and counts a file only after its pages are saved", async () => {
    let open = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const h = harness({
      commit: async (pages) => {
        open++;
        peak = Math.max(peak, open);
        await new Promise<void>((r) => gates.push(r));
        open--;
        return { added: pages, duplicates: 0, already: false };
      },
    });
    const [first] = h.importer.add([1, 2, 3, 4, 5].map(note));
    await new Promise((r) => setTimeout(r, 20));
    expect(h.statuses.get(first.id)!.status).toBe("reading");
    expect(h.statuses.get(first.id)!.pages).toBe(0);
    while ([...h.statuses.values()].some((s) => s.status !== "done")) {
      gates.splice(0).forEach((g) => g());
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(peak).toBe(2);
    expect([...h.statuses.values()].every((s) => s.pages === 1)).toBe(true);
  });

  it("pause lets started files finish and starts nothing new until resume", async () => {
    const h = harness();
    h.importer.add([1, 2, 3, 4].map(note));
    h.importer.pause();
    await h.settled();
    await new Promise((r) => setTimeout(r, 20));
    const done = [...h.statuses.values()].filter((s) => s.status === "done").length;
    expect(done).toBe(2);
    expect([...h.statuses.values()].filter((s) => s.status === "queued")).toHaveLength(2);
    h.importer.resume();
    await h.settled();
    expect([...h.statuses.values()].every((s) => s.status === "done")).toBe(true);
  });

  it("a failed save shows on the file, counts nothing, and Retry reads it again", async () => {
    let fail = true;
    const h = harness({
      commit: async (pages) => {
        if (fail) throw new Error("QuotaExceededError");
        return { added: pages, duplicates: 0, already: false };
      },
    });
    const [s] = h.importer.add([note(1)]);
    await h.settled();
    expect(h.statuses.get(s.id)).toMatchObject({ status: "error", pages: 0, note: SAVE_FAILED });
    expect(countItems([...h.statuses.values()])).toMatchObject({ pages: 0, failed: 1, attention: 1 });
    fail = false;
    h.importer.retry([s.id]);
    await h.settled();
    expect(h.statuses.get(s.id)).toMatchObject({ status: "done", pages: 1 });
  });

  it("only pages that were kept count, and the rest are reported as already in the library", async () => {
    const h = harness({ commit: async (pages) => ({ added: [], duplicates: pages.length, already: false }) });
    const [s] = h.importer.add([note(1)]);
    await h.settled();
    expect(h.statuses.get(s.id)).toMatchObject({ status: "duplicate", pages: 0, note: "Already in your library" });
  });

  it("skips a file whose bytes were already imported, without reading or saving it", async () => {
    const hash = await fingerprintFile(note(7));
    const h = harness({ known: (x) => x === hash });
    const [s, t] = h.importer.add([note(7), note(8)]);
    await h.settled();
    expect(h.statuses.get(s.id)).toMatchObject({ status: "duplicate", note: "Already added" });
    expect(h.statuses.get(t.id)!.status).toBe("done");
    expect(h.commits).toHaveLength(1);
    expect(h.commits[0].src).toMatchObject({ chunk: 0, final: true });
    expect(h.commits[0].src.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stops reading a file once its save finds another tab already finished it", async () => {
    const h = harness({ commit: async (pages) => ({ added: [], duplicates: pages.length, already: true }) });
    const [s] = h.importer.add([note(1)]);
    await h.settled();
    expect(h.statuses.get(s.id)).toMatchObject({ status: "duplicate", pages: 0, note: "Already added" });
  });

  it("after it is stopped (Reset), files being read save nothing and queued files never start", async () => {
    const gates: (() => void)[] = [];
    let commits = 0;
    const h = harness({
      commit: async (pages) => {
        commits++;
        await new Promise<void>((r) => gates.push(r));
        return { added: pages, duplicates: 0, already: false };
      },
    });
    h.importer.add([1, 2, 3, 4].map(note));
    while (gates.length < 2) await new Promise((r) => setTimeout(r, 5));
    await h.importer.dispose();
    gates.splice(0).forEach((g) => g());
    await new Promise((r) => setTimeout(r, 30));
    expect(commits).toBe(2);
    h.importer.resume();
    h.importer.retry([...h.statuses.keys()]);
    await new Promise((r) => setTimeout(r, 30));
    expect(commits).toBe(2);
  });

  it("hashes the same bytes the same way", async () => {
    expect(await fingerprintFile(note(3))).toBe(await fingerprintFile(note(3)));
    expect(await fingerprintFile(note(3))).not.toBe(await fingerprintFile(note(4)));
  });
});
