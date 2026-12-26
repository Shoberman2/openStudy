import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { normalizeLibrary, type RawLibrary } from "@/engine/library";
import { applyStudyRows, type StudyCursor, type StudyRow } from "@/engine/study";
import type { Library } from "@/engine/types";
import { PAGE_ROWS, readStudyInbox, type StudyRows } from "./study-inbox";

// The rows both platforms pin (engine/study.test.ts), read from an account the way the app does (spec 54.4).
const fx = JSON.parse(readFileSync(resolve(__dirname, "../../../shared/fixtures/study-cases.json"), "utf8")) as { now: string; before: RawLibrary; rows: StudyRow[] };
const now = new Date(fx.now);
const before = normalizeLibrary(fx.before, now);
const lessonIds = (l: Library) => l.lessons.map((x) => x.id).sort();

let table: StudyRow[];
let stored: Library;
let cursor: StudyCursor | null;
let commits: number;
let asked: { after: StudyRow[][]; byId: string[][] };
let failing: boolean;

const server: StudyRows = {
  after: async (from, limit) => {
    const got = table
      .filter((r) => !from || (r.created_at >= from.at && !from.ids.includes(r.id)))
      .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1))
      .slice(0, limit);
    asked.after.push(got);
    return got;
  },
  byId: async (ids) => {
    asked.byId.push(ids);
    return table.filter((r) => ids.includes(r.id));
  },
};
const read = (o: { waiting?: boolean; rows?: StudyRows } = {}) =>
  readStudyInbox({
    rows: o.rows ?? server,
    cursor,
    waiting: o.waiting ?? false,
    latest: () => stored,
    commit: async (fn) => {
      if (failing) throw new Error("full");
      const next = fn(stored);
      if (next !== stored) commits++;
      stored = next;
    },
    keep: (c) => {
      cursor = c;
    },
    now: () => now,
  });

beforeEach(() => {
  table = structuredClone(fx.rows);
  stored = before;
  cursor = null;
  commits = 0;
  asked = { after: [], byId: [] };
  failing = false;
});

/** Small rows, one connection each, that change nothing here: enough of them to fill several reads. */
const filler = (n: number, at: (i: number) => string): StudyRow[] =>
  Array.from({ length: n }, (_, i) => ({ id: `f${String(i).padStart(4, "0")}`, kind: "answer", created_at: at(i), body: { cardId: "c3", grade: "good" } }));

describe("the study inbox (spec 54.4)", () => {
  it("applies an account's rows once and keeps how far it read", async () => {
    expect(await read()).toBe(true);
    expect(lessonIds(stored)).toEqual(lessonIds(applyStudyRows(before, fx.rows, now)));
    expect(cursor!.at).toBe(fx.rows.map((r) => r.created_at).sort().at(-1));
    const once = stored;
    // The next minute: nothing is downloaded again, nothing is written.
    await read();
    expect(asked.after.at(-1)).toEqual([]);
    expect(stored).toBe(once);
    expect(commits).toBe(1);
  });

  it("reads a long inbox in pages, also when a page ends between rows saved at the same moment", async () => {
    table = filler(PAGE_ROWS * 2 + 7, (i) => `2026-12-20T10:00:0${Math.floor(i / 20)}+00:00`);
    await read();
    expect(asked.after.map((p) => p.length)).toEqual([PAGE_ROWS, PAGE_ROWS, 7]);
    expect(new Set(asked.after.flat().map((r) => r.id)).size).toBe(table.length);
    expect(cursor!.at).toBe("2026-12-20T10:00:02+00:00");
  });

  it("a row whose set is not here yet waits, and is applied once the set has synced", async () => {
    stored = { ...before, projects: before.projects.filter((p) => p.id !== "morals"), pages: before.pages.filter((p) => p.projectId !== "morals"), lessons: before.lessons.filter((l) => l.projectId !== "morals"), cards: before.cards.filter((c) => c.projectId !== "morals") };
    await read();
    const waits = cursor!.waiting!.map((w) => w.id);
    expect(waits).toContain(fx.rows[1].id);
    expect(stored.lessons.some((l) => l.projectId === "morals")).toBe(false);

    // Nothing changed here since: it is not asked for again.
    await read();
    expect(asked.byId).toEqual([]);

    const morals = <T extends { projectId: string | null }>(xs: T[]) => xs.filter((x) => x.projectId === "morals");
    stored = { ...stored, projects: [...stored.projects, before.projects.find((p) => p.id === "morals")!], pages: [...stored.pages, ...morals(before.pages)], lessons: [...stored.lessons, ...morals(before.lessons)], cards: [...stored.cards, ...morals(before.cards)] };
    await read({ waiting: true });
    expect(asked.byId).toEqual([waits]);
    expect(stored.lessons.find((l) => l.projectId === "morals")?.title).toBe("Resentment Creates Values");
    expect((cursor!.waiting ?? []).map((w) => w.id)).not.toContain(fx.rows[1].id);
  });

  it("asks for many waiting rows a few at a time, and forgets none of them", async () => {
    table = Array.from({ length: 120 }, (_, i) => ({ id: `w${String(i).padStart(4, "0")}`, kind: "answer", created_at: "2026-12-20T10:00:00+00:00", body: { cardId: `later-${i}`, grade: "good" } }) as StudyRow);
    await read();
    expect(cursor!.waiting).toHaveLength(120);
    const model = stored.cards.find((c) => c.id === "c3")!;
    stored = { ...stored, cards: [...stored.cards, ...table.map((_, i) => ({ ...model, id: `later-${i}`, srs: { ...model.srs, reps: 0, state: "new" as const } }))] };
    await read({ waiting: true });
    expect(asked.byId.map((ids) => ids.length)).toEqual([50, 50, 20]);
    expect(cursor!.waiting).toBeUndefined();
    expect(stored.cards.filter((c) => c.id.startsWith("later-") && c.srs.reps === 1)).toHaveLength(120);
  });

  it("a change that could not be saved is read again", async () => {
    failing = true;
    await expect(read()).rejects.toThrow("full");
    expect(cursor).toBeNull();
    expect(stored).toBe(before);
    failing = false;
    await read();
    expect(stored.lessons.some((l) => l.by === "assistant")).toBe(true);
  });

  it("old lessons a merge brought back give way again, with nothing new to read", async () => {
    await read();
    const settled = lessonIds(stored);
    const kept = cursor;
    stored = { ...stored, lessons: [...stored.lessons, before.lessons.find((l) => l.id === "lOld")!], cards: [...stored.cards, before.cards.find((c) => c.id === "c1")!] };
    commits = 0;
    await read();
    expect(lessonIds(stored)).toEqual(settled);
    expect([commits, asked.after.at(-1)]).toEqual([1, []]);
    expect(cursor).toBe(kept);
  });

  it("is silent when the server has no inbox yet", async () => {
    expect(await read({ rows: { after: async () => null, byId: async () => null } })).toBe(false);
    cursor = { at: "2026-12-20T10:00:00+00:00", ids: [], waiting: [{ id: "x", since: "2026-12-20T10:00:00.000Z" }] };
    expect(await read({ waiting: true, rows: { after: async () => null, byId: async () => null } })).toBe(false);
    expect([commits, stored]).toEqual([0, before]);
  });
});
