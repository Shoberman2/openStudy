import { beforeEach, describe, expect, it, vi } from "vitest";

// A tiny stand-in for the remember_keys table, enough for the queries the key functions make.
type Row = { user_id: string; key_hash: string; created_at: string; last_used_at: string | null };
const rows: Row[] = [];
let reads = 0;
function table() {
  const filters: [keyof Row, string][] = [];
  const match = () => rows.filter((r) => filters.every(([k, v]) => r[k] === v));
  const q = {
    select: () => q,
    eq: (k: keyof Row, v: string) => (filters.push([k, v]), q),
    maybeSingle: async () => (reads++, { data: match()[0] ?? null, error: null }),
    update: (patch: Partial<Row>) => ({ eq: async (k: keyof Row, v: string) => (rows.filter((r) => r[k] === v).forEach((r) => Object.assign(r, patch)), { error: null }) }),
    upsert: async (row: Row) => {
      const i = rows.findIndex((r) => r.user_id === row.user_id);
      if (i >= 0) rows.splice(i, 1);
      rows.push({ ...row });
      return { error: null };
    },
    delete: () => ({ eq: async (k: keyof Row, v: string) => (rows.splice(0, rows.length, ...rows.filter((r) => r[k] !== v)), { error: null }) }),
  };
  return q;
}
const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
let rpcAnswer: unknown = "saved";
vi.mock("./billing", () => ({
  adminClient: () => ({
    from: () => table(),
    rpc: async (fn: string, args: Record<string, unknown>) => (rpcCalls.push({ fn, args }), { data: rpcAnswer, error: null }),
  }),
}));

const { hashKey, keyInfo, makeKey, removeKey, saveFact, userForKey } = await import("./remember");

describe("assistant keys (spec 43)", () => {
  beforeEach(() => {
    rows.length = 0;
    reads = 0;
  });

  it("stores only the key's hash and finds the account by the key", async () => {
    const { key, createdAt } = await makeKey("user-1", new Date("2026-12-04T22:00:00Z"));
    expect(key).toMatch(/^osr_[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(rows)).not.toContain(key);
    expect(rows[0].key_hash).toBe(hashKey(key));
    expect(await keyInfo("user-1")).toEqual({ createdAt, lastUsedAt: null });
    expect(await userForKey(key, new Date("2026-12-04T22:05:00Z"))).toBe("user-1");
    expect((await keyInfo("user-1"))?.lastUsedAt).toBe("2026-12-04T22:05:00.000Z");
  });

  it("refuses a key of the wrong shape without looking it up", async () => {
    expect(await userForKey("not-a-key")).toBeNull();
    expect(await userForKey("osr_short")).toBeNull();
    expect(reads).toBe(0);
  });

  it("a new key replaces the old one, and a removed key stops working", async () => {
    const first = (await makeKey("user-1")).key;
    const second = (await makeKey("user-1")).key;
    expect(rows).toHaveLength(1);
    expect(await userForKey(first)).toBeNull();
    expect(await userForKey(second)).toBe("user-1");
    await removeKey("user-1");
    expect(await userForKey(second)).toBeNull();
    expect(await keyInfo("user-1")).toBeNull();
  });

  it("writes last used at most every ten minutes", async () => {
    const { key } = await makeKey("user-1");
    await userForKey(key, new Date("2026-12-04T22:00:00Z"));
    await userForKey(key, new Date("2026-12-04T22:09:00Z"));
    expect((await keyInfo("user-1"))?.lastUsedAt).toBe("2026-12-04T22:00:00.000Z");
    await userForKey(key, new Date("2026-12-04T22:11:00Z"));
    expect((await keyInfo("user-1"))?.lastUsedAt).toBe("2026-12-04T22:11:00.000Z");
  });

  it("saves a fact in one database call that checks the same question and the day's limit together", async () => {
    rpcCalls.length = 0;
    rpcAnswer = "saved";
    expect(await saveFact("user-1", { question: "Capital of Peru?", answer: "Lima" })).toBe("saved");
    expect(rpcCalls).toEqual([{ fn: "remember_save", args: { p_user: "user-1", p_question: "Capital of Peru?", p_answer: "Lima", p_source: null, p_daily_max: 100 } }]);
    rpcAnswer = "already_saved";
    expect(await saveFact("user-1", { question: "capital of peru", answer: "Lima", source: "Atlas" })).toBe("already_saved");
    expect(rpcCalls[1].args.p_source).toBe("Atlas");
    rpcAnswer = "daily_max";
    expect(await saveFact("user-1", { question: "Q", answer: "A" })).toBe("daily_max");
    rpcAnswer = null;
    await expect(saveFact("user-1", { question: "Q", answer: "A" })).rejects.toThrow();
  });
});
