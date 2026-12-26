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
/** "full" takes nothing new but lets a value go, "blocked" answers nothing. */
let trouble: "" | "full" | "blocked" = "";
const need = (...fine: string[]) => {
  if (trouble && !fine.includes(trouble)) throw new DOMException("The operation is insecure.", "SecurityError");
};
/** The tabs' own channel. What one said waits here until the other one hears it. */
const channels: { onmessage: (e: { data: unknown }) => void }[] = [];
const said: { from: object; data: unknown }[] = [];
vi.stubGlobal("BroadcastChannel", class {
  onmessage = () => {};
  constructor() {
    channels.push(this);
  }
  postMessage(data: unknown) {
    said.push({ from: this, data: structuredClone(data) });
  }
});
/** What the browser tells the other tabs once one of them has saved something. */
const listening: ((e: { key: string | null; newValue: string | null }) => void)[] = [];
const tell = (key: string | null, newValue: string | null = null) => listening.forEach((heard) => heard({ key, newValue }));
vi.stubGlobal("window", { addEventListener: (_: "storage", heard: (typeof listening)[number]) => void listening.push(heard) });
vi.stubGlobal("localStorage", {
  getItem: (k: string) => (need("full"), storage.get(k) ?? null),
  setItem(k: string, v: string) {
    need();
    storage.set(k, v);
  },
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

type Page = typeof import("./events");
/** A page of the website, as it opens. */
const open = async (): Promise<Page> => (vi.resetModules(), await import("./events"));
let sendEvents: Page["sendEvents"], setSharingUsage: Page["setSharingUsage"], signedOutNow: Page["signedOutNow"];
const { pendingEvents } = await import("@/engine/events");

const start = Date.now() - 10 * 60_000;
const at = (i: number) => new Date(start + i * 1000).toISOString();
const events = (from: number, n: number): LibEvent[] => Array.from({ length: n }, (_, i) => ({ t: at(from + i), name: `e${from + i}` }));

describe("sendEvents (spec 12.3, 29)", () => {
  beforeEach(async () => {
    storage.clear();
    ({ sendEvents, setSharingUsage, signedOutNow } = await open());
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

// Some private windows, blocked cookies, a full disk: the storage can refuse, and it can come back.
describe("Share usage data (spec 12.3), whatever the browser stores", () => {
  const KEY = "openstudy.shareUsage";
  let a: Page, b: Page;
  const names = () => sent.flatMap((s) => s.names);
  const now = (name: string): LibEvent => ({ t: new Date().toISOString(), name });
  const soon = () => new Promise((r) => setTimeout(r, 5));
  const sharing = () => [a, b].map((tab) => tab.sharingUsage());
  /** Both tabs hear what the other one said, in this order. */
  const hear = () => said.splice(0).forEach(({ from, data }) => channels.forEach((tab) => tab !== from && tab.onmessage({ data })));
  const choose = async (tab: Page, on: boolean) => {
    await soon();
    const before = storage.get(KEY);
    tab.setSharingUsage(on);
    hear();
    if (storage.get(KEY) !== before) tell(KEY, storage.get(KEY));
  };
  beforeEach(async () => {
    trouble = "";
    storage.clear();
    sent.length = channels.length = said.length = listening.length = 0;
    token = "account-a";
    tokenWait = hold = null;
    a = await open();
    b = await open();
  });

  it.each(["full", "blocked"] as const)("sends nothing while it is off in a %s storage, and loses nothing by it", async (what) => {
    trouble = what;
    const before = now("before");
    await choose(a, false);
    expect(a.sharingUsage()).toBe(false);
    await a.sendEvents([before]);
    expect(names()).toEqual([]);
    await choose(a, true);
    await a.sendEvents([before, now("after")]);
    expect(names()).toEqual(["before", "after"]);
  });

  it("stays off when the browser no longer reads what it saved, or forgets it", async () => {
    await choose(a, false);
    trouble = "blocked";
    expect(sharing()).toEqual([false, false]);
    trouble = "";
    storage.clear();
    expect(sharing()).toEqual([false, false]);
  });

  describe.each(["", "full", "blocked"] as const)("goes by the last choice in any tab (storage: %s)", (what) => {
    it.each(["on", "off", undefined])("with %s from before, while that lasts and once the browser stores again", async (stored) => {
      if (stored) storage.set(KEY, stored);
      a = await open();
      b = await open();
      trouble = what;
      for (const [tab, on] of [[a, false], [b, true], [b, false], [a, false], [a, true], [b, false]] as const) {
        await choose(tab, on);
        expect(sharing()).toEqual([on, on]);
      }
      trouble = "";
      expect(sharing()).toEqual([false, false]);
      await choose(a, true);
      expect(sharing()).toEqual([true, true]);
      storage.clear();
      expect(sharing()).toEqual([true, true]);
    });
  });

  it.each(["off", "on"])("minds the later choice when it hears of both only after the browser forgot them (%s)", async (lastOne) => {
    const on = lastOne === "on";
    b.setSharingUsage(!on);
    await soon();
    a.setSharingUsage(on);
    storage.clear();
    hear();
    expect(sharing()).toEqual([on, on]);
  });

  it.each(["off", "on"])("minds what a tab from before this version saves after a choice nobody could save (%s)", async (later) => {
    const on = later === "on";
    trouble = "full";
    await choose(a, !on);
    trouble = "";
    tell(null);
    tell("openstudy.eventsCursor", at(0));
    expect(sharing()).toEqual([!on, !on]);
    storage.set(KEY, later);
    tell(KEY, later);
    expect(sharing()).toEqual([on, on]);
  });

  it("sends nothing after another tab said off while this one waited", async () => {
    trouble = "full";
    let release!: () => void;
    tokenWait = new Promise((r) => (release = r));
    const run = a.sendEvents([now("later")]);
    await choose(b, false);
    release();
    await run;
    expect(sent).toEqual([]);
  });

  it("reads what another tab saved before it hears of it, and works without the channel", async () => {
    a.setSharingUsage(false);
    expect(b.sharingUsage()).toBe(false);
    vi.stubGlobal("BroadcastChannel", undefined);
    const c = await open();
    expect(c.sharingUsage()).toBe(false);
    c.setSharingUsage(true);
    expect(c.sharingUsage()).toBe(true);
  });
});
