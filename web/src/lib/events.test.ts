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
type Change = { key: string; newValue: string | null };
/** What a tab changed and the other one has not heard of yet. */
const news: Change[] = [];
vi.stubGlobal("localStorage", {
  getItem: (k: string) => (need("full"), storage.get(k) ?? null),
  setItem(k: string, v: string) {
    need();
    if (storage.get(k) !== v) news.push({ key: k, newValue: v });
    storage.set(k, v);
  },
  removeItem(k: string) {
    need("full");
    if (storage.delete(k)) news.push({ key: k, newValue: null });
  },
});
/** What each open tab does when another one changed something. */
const tabs: ((e: Change) => void)[] = [];
vi.stubGlobal("window", { addEventListener: (type: string, listener: (typeof tabs)[number]) => void (type === "storage" && tabs.push(listener)) });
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
  /** The other tab hears of it at once, or later. */
  const hear = (tab: Page) => news.splice(0).forEach((change) => tabs[tab === a ? 0 : 1](change));
  const choose = (tab: Page, on: boolean) => {
    news.length = 0;
    tab.setSharingUsage(on);
    hear(tab === a ? b : a);
  };
  beforeEach(async () => {
    trouble = "";
    storage.clear();
    sent.length = tabs.length = 0;
    token = "account-a";
    tokenWait = hold = null;
    a = await open();
    b = await open();
  });

  it.each(["full", "blocked"] as const)("stays off in a %s storage, and keeps back only what was logged meanwhile", async (what) => {
    trouble = what;
    const before = now("before");
    await soon();
    choose(a, false);
    expect(a.sharingUsage()).toBe(false);
    const whileOff = now("while_off");
    await a.sendEvents([before, whileOff]);
    await soon();
    choose(a, true);
    await soon();
    await a.sendEvents([before, whileOff, now("after")]);
    expect(names()).toEqual(["before", "after"]);
  });

  it("keeps back what was logged while it was off, whichever tab switched it off or on", async () => {
    // The choice still fits in, the place up to which everything was sent does not.
    const { setItem } = localStorage;
    localStorage.setItem = (k: string, v: string) => (k === KEY ? setItem(k, v) : need("none"));
    trouble = "full";
    const log: LibEvent[] = [];
    const step = async (name: string, act: () => void) => {
      log.push(now(name));
      await soon();
      trouble = "";
      act();
      trouble = "full";
      await soon();
    };
    await step("before", () => choose(b, false));
    await step("off", () => choose(a, true));
    await step("on", () => choose(a, false));
    await step("off again", () => choose(b, true));
    await step("on again", () => choose(a, false));
    await step("off at last", () => choose(a, true));
    log.push(now("after"));
    await a.sendEvents(log);
    localStorage.setItem = setItem;
    expect(names()).toEqual(["before", "on", "on again", "after"]);
  });

  it("stays off when the browser no longer reads what it saved, or forgets it", () => {
    choose(a, false);
    trouble = "blocked";
    expect(sharing()).toEqual([false, false]);
    trouble = "";
    storage.clear();
    expect(sharing()).toEqual([false, false]);
  });

  describe.each(["full", "blocked"] as const)("after an off in a %s storage that works again", (what) => {
    it.each(["on", "off", undefined])("goes by the last choice in any tab, with %s from before", (stored) => {
      if (stored) storage.set(KEY, stored);
      trouble = what;
      choose(a, false);
      choose(b, false);
      trouble = "";
      expect(sharing()).toEqual([false, false]);
      for (const on of [true, false, true, false]) {
        choose(b, on);
        expect(sharing()).toEqual([on, on]);
      }
    });
  });

  it("stays off when it hears of an older choice in another tab only afterwards", () => {
    choose(b, false);
    b.setSharingUsage(true);
    trouble = "full";
    a.setSharingUsage(false);
    hear(a);
    trouble = "";
    expect(a.sharingUsage()).toBe(false);
  });

  it("goes on after another tab switched it on, also when the browser forgets that", () => {
    choose(a, false);
    choose(b, true);
    storage.clear();
    expect(sharing()).toEqual([true, true]);
  });

  it("sends nothing after another tab saved an off, whatever this one tried to save before", async () => {
    storage.set(KEY, "off");
    trouble = "full";
    choose(a, true);
    expect(a.sharingUsage()).toBe(true);
    trouble = "";
    choose(b, true);
    let release!: () => void;
    tokenWait = new Promise((r) => (release = r));
    const run = a.sendEvents([{ t: new Date(Date.now() + 1000).toISOString(), name: "later" }]);
    await soon();
    choose(b, false);
    release();
    await run;
    expect(sent).toEqual([]);
  });
});
