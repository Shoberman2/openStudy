// Value: protects=what a visit count may give away, and the counts of real people and of campaigns;
//   fails_when=a set's id, a typed address, a sign-in code or a visit that may not be counted leaves the browser, a script counts as a person, or a campaign loses its name; why_new=visits were not counted;
//   seam=what @vercel/analytics is given, its beforeSend and window events; no_claim=Vercel receiving the counts
import { readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const vercel = vi.hoisted(() => ({ inject: vi.fn(), pageview: vi.fn(), track: vi.fn() }));
vi.mock("@vercel/analytics", () => vercel);

const site = "https://openstudy-psi.vercel.app";
let shared: string | null;
let listeners: Map<string, (event: object) => void>;

/** The website as it loads at an address, for somebody who came from another page. */
async function visit(address = "/", page: { referrer: string } = { referrer: "" }, sharing: string | null = null) {
  shared = sharing;
  listeners = new Map();
  const storage = (stores: boolean) => {
    if (!stores) throw new Error("this browser stores nothing");
  };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (storage(shared !== "blocked"), key === "openstudy.shareUsage" ? shared : null),
    setItem: () => storage(shared !== "blocked" && shared !== "full"),
    removeItem: () => {},
  });
  // What another tab says is tested in events.test.ts.
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", {
    location: { href: site + address },
    addEventListener: (type: string, listener: (event: object) => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  });
  vercel.inject.mockImplementation(() => void Object.assign(window, { va: () => {} }));
  vi.resetModules();
  const visits = await import("./visits");
  listeners.delete("storage"); // As above.
  const sent = (path: string, type: "pageview" | "event" = "event") => visits.trimmed({ type, url: site + path })?.url.slice(site.length);
  return { ...visits, sent };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("what a visit count carries (spec 53)", () => {
  it("knows every page of the website", async () => {
    const { pageAt } = await visit();
    const files = readdirSync(new URL("../app", import.meta.url), { recursive: true }).map(String);
    const pages = files.filter((file) => /(^|\/)page\.tsx$/.test(file)).map((file) => `/${file.replace(/\/?page\.tsx$/, "")}`.replace(/\[\w+\]/g, "[id]"));
    expect(pages.length).toBeGreaterThan(20);
    expect(pages.map(pageAt)).toEqual(pages);
  });

  it.each([
    ["/", "/"],
    ["/app/p/7c1d-biology/slides", "/app/p/[id]/slides"],
    ["/app/learn/abc", "/app/learn/[id]"],
    ["/app/test/abc?from=home", "/app/test/[id]"],
    ["/auth/reset?token_hash=SECRET&type=recovery#access_token=x", "/auth/reset"],
    ["/app/connect?client_id=https%3A%2F%2Fchatgpt.com%2Foauth%2Fclient.json&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fback&state=SECRET&code_challenge=x&scope=study", "/app/connect"],
    ["/app/import?pilot=join&utm_source=tiktok&ref=news", "/app/import?ref=news&utm_source=tiktok"],
    ["/?utm_source=me%40example.org&utm_medium=4155550100&utm_campaign=my%20notes&utm_term=tel-4155550100&utm_foo=x", "/"],
    ["/?ref=a1b2c3d4e5&utm_term=depression&utm_content=osmosis&utm_source=tel-415-555-0100", "/"],
    ["/?utm_source=product.hunt&utm_medium=email&utm_campaign=back-to-school-2026", "/?utm_source=product.hunt&utm_medium=email&utm_campaign=back-to-school-2026"],
    ["/me%40example.org", "/[not-found]"],
    ["/app/p/abc/me%40example.org", "/[not-found]"],
  ])("%s", async (from, to) => expect((await visit()).sent(from)).toBe(to));

  it("names only the site a visit came from, or nothing where the browser keeps the search", async () => {
    const page = { referrer: "https://search.example.com/find?q=osmosis" };
    expect((await visit("/", page)).sent("/")).toBe("/");
    expect(page.referrer).toBe("https://search.example.com/");
    expect((await visit("/", Object.freeze({ referrer: "https://search.example.com/find?q=osmosis" }))).sent("/")).toBeUndefined();
  });

  it("gives the first page the labels of the link, also when the app sent the person on", async () => {
    const { sent } = await visit("/app?ref=news&utm_source=mail&next=x");
    expect(sent("/app/welcome", "pageview")).toBe("/app/welcome?ref=news&utm_source=mail");
    expect(sent("/app/import", "pageview")).toBe("/app/import");
  });

  it("gives Vercel the kind of page, and the page to tell two sets apart", async () => {
    (await visit()).countPage("/app/p/7c1d");
    expect(vercel.pageview.mock.calls).toEqual([[{ route: "/app/p/[id]", path: "/app/p/7c1d" }]]);
  });

  it.each(["off", "blocked", "full"])("is nothing, and nothing is kept for later, while usage data or the storage for that choice is %s", async (sharing) => {
    const { countPage, countRealVisit, sent } = await visit("/app?utm_source=mail", { referrer: "https://example.com/a" }, sharing);
    countRealVisit();
    countPage("/app");
    listeners.get("keydown")!({ isTrusted: true });
    expect([vercel.inject, vercel.pageview, vercel.track].flatMap((call) => call.mock.calls)).toEqual([]);
    expect(sent("/", "pageview")).toBeUndefined();
    shared = "on";
    expect(document.referrer).toBe("");
    expect(sent("/app/import", "pageview")).toBe("/app/import");
  });

  it("is nothing after an off that could not be saved or was forgotten, also once the browser stores again", async () => {
    const { countPage, sent } = await visit("/app/settings");
    const { setSharingUsage } = await import("./events");
    const { setItem } = localStorage;
    for (const saves of [false, true]) {
      if (!saves) localStorage.setItem = () => { throw new Error("no space left"); };
      setSharingUsage(false);
      localStorage.setItem = setItem;
      countPage("/app");
      expect(sent("/app", "pageview")).toBeUndefined();
    }
    expect(vercel.pageview).not.toHaveBeenCalled();
  });
});

describe("real visits (spec 53)", () => {
  it("counts the first real input once, and never one made by a script or while usage data is off", async () => {
    const { countPage, countRealVisit } = await visit();
    countRealVisit();
    countPage("/");
    expect([...listeners.keys()]).toEqual(["pointermove", "pointerdown", "wheel", "keydown"]);
    const seen = listeners.get("keydown")!;
    seen({ isTrusted: false });
    shared = "off";
    seen({ isTrusted: true });
    expect(vercel.track).not.toHaveBeenCalled();
    shared = "on";
    seen({ isTrusted: true });
    expect(vercel.track.mock.calls).toEqual([["real_visit"]]);
    expect(listeners.size).toBe(0);
  });

  it("waits for the first counted page when usage data is switched on during a visit", async () => {
    const { countPage, countRealVisit } = await visit("/app/settings", { referrer: "" }, "off");
    countRealVisit();
    countPage("/app/settings");
    shared = "on";
    listeners.get("pointermove")!({ isTrusted: true });
    expect(vercel.track).not.toHaveBeenCalled();
    countPage("/app");
    listeners.get("pointermove")!({ isTrusted: true });
    expect(vercel.track.mock.calls).toEqual([["real_visit"]]);
  });
});
