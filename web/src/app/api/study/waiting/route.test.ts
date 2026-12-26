import { beforeEach, describe, expect, it, vi } from "vitest";
import cases from "../../../../../../shared/fixtures/study-cases.json";
import type { StudyRow } from "@/engine/study";

const { ALICE, billing, db } = await vi.hoisted(async () => await import("@/test/database"));
vi.mock("@/lib/server/billing", () => billing);
const { GET } = await import("./route");
const { letKeyStudy, makeKey } = await import("@/lib/server/remember");

const ask = (token: string | null, since?: string) =>
  GET(new Request(`https://openstudy.test/api/study/waiting${since === undefined ? "" : `?since=${since}`}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
async function studyKey(): Promise<string> {
  const { key } = await makeKey(ALICE);
  await letKeyStudy(ALICE, true);
  return key;
}
type Waiting = { version: string; sets: { id: string; unread: number; fingerprint: string }[] };
/** The route's answer, without the marks of the sets' pages. */
const answerOf = async (res: Response) => {
  const { version, sets } = (await res.json()) as Waiting;
  return { version, sets: sets.map(({ fingerprint, ...set }) => (expect(fingerprint).toMatch(/^[0-9a-f]{12}$/), set)) };
};
const save = (row: { kind: string; body: unknown }) => db.add("study_inbox", { user_id: ALICE, kind: row.kind, body: row.body });

describe("pages no assistant has read (spec 54.4)", () => {
  beforeEach(async () => {
    await db.reset();
    await db.add("library_backups", { user_id: ALICE, library: cases.before, version: 7, pages: 5 });
  });

  it("names the sets with unread pages, unless nothing changed since the version it was given", async () => {
    const key = await studyKey();
    const sets = [{ id: "liberty", title: "On Liberty", type: "book", unread: 3 }, { id: "morals", title: "The Genealogy of Morals", type: "book", unread: 1 }, { id: "econ", title: "Intro Economics", type: "class", unread: 1 }];
    const { version } = await answerOf(await ask(key));
    expect(version).toMatch(/^[\w-]+$/);
    for (const since of ["0", "7", "8", "", "soon", `${version}0`]) expect(await answerOf(await ask(key, since)), since).toEqual({ version, sets });
    db.calls.length = 0;
    const res = await ask(key, version);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ version });
    // Asked every few minutes, so it stays at two small reads.
    expect(db.calls).toEqual(["remember_keys", "library_backups", "study_inbox"]);
  });

  it("has another version once an assistant's row arrives or a device saves, so a set that was given up on is seen again", async () => {
    const key = await studyKey();
    const seen: string[] = [];
    const next = async (): Promise<Waiting> => {
      const now = (await (await ask(key, seen.at(-1))).json()) as Waiting;
      expect(now.sets, "something changed").toBeDefined();
      expect(seen).not.toContain(now.version);
      seen.push(now.version);
      expect(await (await ask(key, now.version)).json()).toEqual({ version: now.version });
      return now;
    };
    const liberty = async () => (await next()).sets.find((s) => s.id === "liberty")!;
    const before = await liberty();
    // An assistant writes from one of its three pages, and no device has taken that yet.
    const [row] = cases.rows as unknown as Extract<StudyRow, { kind: "lessons" }>[];
    await save({ kind: "lessons", body: { ...row.body, pageIds: ["lp1"] } });
    const after = await liberty();
    expect([before.unread, after.unread]).toEqual([3, 2]);
    expect(after.fingerprint).not.toBe(before.fingerprint);
    await save({ kind: "answer", body: { cardId: "c1", grade: "good" } });
    await next();
    await billing.adminClient().from("library_backups").update({ version: 8 }).eq("user_id", ALICE);
    await next();
  });

  it("counts what was written since, before any device has taken it", async () => {
    const [liberty, morals] = cases.rows as unknown as StudyRow[];
    await save(liberty);
    await save(morals);
    expect((await answerOf(await ask(await studyKey()))).sets).toEqual([{ id: "econ", title: "Intro Economics", type: "class", unread: 1 }]);
  });

  it("marks which pages are unread, so another page is noticed when as many are unread as before", async () => {
    const pages = cases.before.pages as { id: string; text: string }[];
    const mark = async (now: typeof pages) => {
      await db.reset();
      await db.add("library_backups", { user_id: ALICE, library: { ...cases.before, pages: now }, version: 7, pages: now.length });
      const { sets } = (await (await ask(await studyKey())).json()) as Waiting;
      return sets.find((s) => s.id === "liberty")!.fingerprint;
    };
    const change = (to: Partial<(typeof pages)[number]>) => pages.map((p) => (p.id === "lp2" ? { ...p, ...to } : p));
    const first = await mark(pages);
    expect(await mark(change({ id: "another" }))).not.toBe(first);
    expect(await mark(pages.filter((p) => p.id !== "lp2"))).not.toBe(first);
    // The same pages in another order, or one that was read better since, are the same pages.
    expect(await mark([...pages].reverse())).toBe(first);
    expect(await mark(change({ text: "Read again, and better." }))).toBe(first);
  });

  it("has nothing to say about an account without a copy", async () => {
    await db.reset();
    expect(await (await ask(await studyKey())).json()).toMatchObject({ sets: [] });
  });

  it("needs the permission, with a key as with a connection", async () => {
    const { key } = await makeKey(ALICE);
    db.calls.length = 0;
    expect((await ask(key)).status).toBe(403);
    expect(new Set(db.calls)).toEqual(new Set(["remember_keys"]));
    expect((await ask(null)).status).toBe(401);
    expect((await ask("osr_wrong")).status).toBe(401);
    const connected = async (scopes: string[], address: string) => (await ask(await db.connect(ALICE, scopes, address))).status;
    expect(await connected(["facts"], "https://openstudy.test/mcp")).toBe(403);
    expect(await connected(["study"], "https://openstudy.test/mcp")).toBe(200);
    expect(await connected(["study"], "https://openstudy.test/api/remember")).toBe(200);
    expect(await connected(["study"], "https://elsewhere.test/mcp")).toBe(401);
  });

  it("says to come back later when the account cannot be read", async () => {
    const key = await studyKey();
    db.state.down = true;
    expect((await ask(key)).status).toBe(503);
    db.state.on = false;
    expect((await ask(key)).status).toBe(503);
  });
});
