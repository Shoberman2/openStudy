// Value: protects=what a visit count may give away, and the count of real people;
//   fails_when=a set's id, a sign-in code or an opted-out visit leaves the browser, or a script counts as a person; why_new=visits were not counted;
//   seam=Vercel's beforeSend and window events; no_claim=Vercel receiving the counts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@vercel/analytics", () => ({ track }));
import { countRealVisit, pageOnly, siteOnly } from "./visits";

const site = "https://openstudy-psi.vercel.app";
const sent = (path: string) => pageOnly({ type: "pageview", url: site + path })?.url.slice(site.length);

let shared: string | null;
beforeEach(() => {
  shared = null;
  track.mockReset();
  vi.stubGlobal("localStorage", { getItem: (key: string) => (key === "openstudy.shareUsage" ? shared : null) });
});
afterEach(() => vi.unstubAllGlobals());

describe("what a visit count carries (spec 53)", () => {
  it.each([
    ["/", "/"],
    ["/app/p/7c1d-biology/slides", "/app/p/[id]/slides"],
    ["/app/learn/abc", "/app/learn/[id]"],
    ["/app/test/abc?from=home", "/app/test/[id]"],
    ["/app/plan", "/app/plan"],
    ["/auth/reset?token_hash=SECRET&type=recovery#access_token=x", "/auth/reset"],
    ["/app/import?pilot=join&utm_source=tiktok&ref=news", "/app/import?ref=news&utm_source=tiktok"],
    ["/?utm_source=me%40example.org&utm_foo=x", "/"],
  ])("%s", (from, to) => expect(sent(from)).toBe(to));

  it.each([
    ["https://search.example.com/find?q=osmosis", "https://search.example.com/"],
    ["", ""],
  ])("names only the site a visit came from: %s", (referrer, kept) => {
    const page = { referrer };
    vi.stubGlobal("document", page);
    siteOnly();
    expect(page.referrer).toBe(kept);
  });

  it("is nothing when usage data is off", () => {
    shared = "off";
    expect(sent("/")).toBeUndefined();
  });
});

describe("real visits (spec 53)", () => {
  it("counts the first real input once, and never one made by a script", () => {
    const listeners = new Map<string, (event: object) => void>();
    vi.stubGlobal("window", {
      addEventListener: (type: string, listener: (event: object) => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    });
    countRealVisit();
    expect([...listeners.keys()]).toEqual(["pointermove", "pointerdown", "wheel", "keydown"]);
    const seen = listeners.get("keydown")!;
    seen({ isTrusted: false });
    expect(track).not.toHaveBeenCalled();
    seen({ isTrusted: true });
    expect(track.mock.calls).toEqual([["real_visit"]]);
    expect(listeners.size).toBe(0);
  });
});
