import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibEvent } from "@/engine/types";

// The usage sender (spec 12.3, 29) with a memory localStorage, a stand-in account and a recording fetch.
let token: string | null = "account-a";
vi.mock("./auth", () => ({ accountsUp: async () => true, accessToken: async () => token }));

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
});
const sent: { auth: string | null; names: string[] }[] = [];
let hold: Promise<void> | null = null;
vi.stubGlobal(
  "fetch",
  vi.fn(async (_url: string, init: { headers: Record<string, string>; body: string }) => {
    if (hold) await hold;
    const body = JSON.parse(init.body) as { events: LibEvent[] };
    sent.push({ auth: init.headers.Authorization ?? null, names: body.events.map((e) => e.name) });
    return new Response("{}", { status: 200 });
  }),
);

const { sendEvents, signedOutAt } = await import("./events");

const at = (i: number) => new Date(Date.UTC(2026, 11, 4, 12, 0, i)).toISOString();
const events = (from: number, n: number): LibEvent[] => Array.from({ length: n }, (_, i) => ({ t: at(from + i), name: `e${from + i}` }));

describe("sendEvents (spec 12.3, 29)", () => {
  beforeEach(() => {
    storage.clear();
    sent.length = 0;
    token = "account-a";
    hold = null;
  });

  it("sends batch after batch until none is left", async () => {
    await sendEvents(events(0, 201));
    expect(sent.map((s) => s.names.length)).toEqual([200, 1]);
    await sendEvents(events(0, 201));
    expect(sent).toHaveLength(2);
  });

  it("waits for a send under way, then sends what was logged meanwhile", async () => {
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    const first = sendEvents(events(0, 2));
    const second = sendEvents(events(0, 3));
    let done = false;
    void second.then(() => (done = true));
    await new Promise((r) => setTimeout(r, 5));
    expect(done).toBe(false);
    hold = null;
    release();
    await Promise.all([first, second]);
    expect(sent.map((s) => s.names)).toEqual([["e0", "e1"], ["e2"]]);
  });

  it("never sends events from before a sign-out with the next account", async () => {
    const before = events(0, 3);
    signedOutAt(before);
    token = "account-b";
    await sendEvents([...before, ...events(3, 2)]);
    expect(sent).toEqual([
      { auth: null, names: ["e0", "e1", "e2"] },
      { auth: "Bearer account-b", names: ["e3", "e4"] },
    ]);
  });
});
