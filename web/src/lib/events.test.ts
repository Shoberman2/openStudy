import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibEvent } from "@/engine/types";

// The usage sender (spec 12.3, 29) with a memory localStorage, a stand-in account and a recording fetch.
let token: string | null = "account-a";
let tokenWait: Promise<void> | null = null;
vi.mock("./auth", () => ({
  accountsUp: async () => true,
  accessToken: async () => {
    if (tokenWait) await tokenWait;
    return token;
  },
}));

const storage = new Map<string, string>();
let blocked = "";
const need = (what: string) => {
  if (blocked.includes(what)) throw new DOMException("The operation is insecure.", "SecurityError");
};
vi.stubGlobal("localStorage", {
  getItem: (k: string) => (need("read"), storage.get(k) ?? null),
  setItem: (k: string, v: string) => (need("write"), void storage.set(k, v)),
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

const { sendEvents, setSharingUsage, sharingUsage, signedOutNow } = await import("./events");
const { pendingEvents } = await import("@/engine/events");

const start = Date.now() - 10 * 60_000;
const at = (i: number) => new Date(start + i * 1000).toISOString();
const events = (from: number, n: number): LibEvent[] => Array.from({ length: n }, (_, i) => ({ t: at(from + i), name: `e${from + i}` }));

describe("sendEvents (spec 12.3, 29)", () => {
  beforeEach(() => {
    blocked = "";
    // Whatever could not be saved in the test before is saved now, and goes with the rest.
    setSharingUsage(true);
    signedOutNow();
    storage.clear();
    sent.length = 0;
    token = "account-a";
    hold = null;
    tokenWait = null;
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
    signedOutNow();
    token = "account-b";
    const after = [{ t: new Date(Date.now() + 1000).toISOString(), name: "later" }];
    await sendEvents([...before, ...after]);
    expect(sent).toEqual([
      { auth: null, names: ["e0", "e1", "e2"] },
      { auth: "Bearer account-b", names: ["later"] },
    ]);
  });

  it("stops between batches once sharing is turned off", async () => {
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    const run = sendEvents(events(0, 201));
    await new Promise((r) => setTimeout(r, 5));
    setSharingUsage(false);
    hold = null;
    release();
    await run;
    expect(sent.map((s) => s.names.length)).toEqual([200]);
  });

  it.each(["read and write", "write"])("minds the switch in a browser that cannot %s, and sends each event once", async (cannot) => {
    blocked = cannot;
    await sendEvents(events(0, 2));
    await sendEvents(events(0, 3));
    expect(sent.map((s) => s.names)).toEqual([["e0", "e1"], ["e2"]]);
    setSharingUsage(false);
    expect(sharingUsage()).toBe(false);
    const whileOff = { t: new Date(Date.now() - 1).toISOString(), name: "while_off" };
    await sendEvents([whileOff]);
    setSharingUsage(true);
    const after = { t: new Date(Date.now() + 1000).toISOString(), name: "after" };
    await sendEvents([whileOff, after]);
    expect(sent.map((s) => s.names).slice(2)).toEqual([["after"]]);
  });

  it("goes by what another tab saved last", () => {
    setSharingUsage(false);
    storage.set("openstudy.shareUsage", "on");
    expect(sharingUsage()).toBe(true);
  });

  it("checks sharing again after waiting for the token", async () => {
    let release!: () => void;
    tokenWait = new Promise((r) => (release = r));
    const run = sendEvents(events(0, 2));
    await new Promise((r) => setTimeout(r, 5));
    setSharingUsage(false);
    tokenWait = null;
    release();
    await run;
    expect(sent).toEqual([]);
  });

  it("never moves the cursor back, so events from while sharing was off stay here", async () => {
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    const first = events(0, 2);
    const run = sendEvents(first);
    await new Promise((r) => setTimeout(r, 5));
    // While that answer is on its way: sharing off, an event, sharing back on.
    setSharingUsage(false);
    const off = { t: new Date(Date.now() - 1).toISOString(), name: "while_off" };
    setSharingUsage(true);
    hold = null;
    release();
    await run;
    await sendEvents([...first, off]);
    expect(sent.flatMap((s) => s.names)).toEqual(["e0", "e1"]);
  });

  it("sends oldest first when tabs stored events out of order", () => {
    const list = [{ t: at(3), name: "c" }, { t: at(1), name: "a" }, { t: at(2), name: "b" }];
    expect(pendingEvents(list, null).map((e) => e.name)).toEqual(["a", "b", "c"]);
  });

  it("never ends a full batch inside a run of events logged at the same moment", () => {
    const list = [...events(0, 199), { t: at(500), name: "a" }, { t: at(500), name: "b" }, { t: at(501), name: "c" }];
    const first = pendingEvents(list, null);
    expect(first).toHaveLength(199);
    const next = pendingEvents(list, first[first.length - 1].t);
    expect(next.map((e) => e.name)).toEqual(["a", "b", "c"]);
  });
});
