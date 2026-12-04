import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The web app's AI client (spec 30) in a browser without account settings of its own, on a hosted site.
let token: string | null = null;
vi.mock("./auth", () => ({ authConfigured: () => false, accessToken: async () => token }));
let account = true;
let reply = () => Response.json({ error: "sign_in" }, { status: 401 });
const asked: string[] = [];
const auths: (string | null)[] = [];
const fetchStub = vi.fn(async (url: string, init?: RequestInit) => {
    asked.push(url);
    if (url !== "/api/health") auths.push(((init?.headers ?? {}) as Record<string, string>).authorization ?? null);
    if (url === "/api/health") return Response.json({ ai: true, notes: false, account });
    return reply();
  });
vi.stubGlobal("fetch", fetchStub);

const pages = [{ id: "p1", title: "Cells", text: "Mitochondria make ATP from glucose and oxygen in the cell." }];

describe("AI needs an account (spec 30)", () => {
  beforeEach(() => {
    asked.length = 0;
    auths.length = 0;
    token = null;
    account = true;
    reply = () => Response.json({ error: "sign_in" }, { status: 401 });
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", fetchStub);
  });

  it("sends nothing signed out when the server needs an account, and answers from the notes as with AI off", async () => {
    account = true;
    const { aiAccess, askNotes } = await import("./ai");
    const r = await askNotes("What makes ATP in the cell?", pages);
    expect(asked).toEqual(["/api/health"]);
    expect(r.smart).toBe(false);
    if (!r.smart) expect(r.fallback).toBe(false);
    expect(await aiAccess()).toBe("sign_in");
  });

  it("sends nothing signed out on a hosted site even when the server says no account is needed", async () => {
    account = false;
    const { askNotes } = await import("./ai");
    const r = await askNotes("What makes ATP in the cell?", pages);
    expect(asked).toEqual(["/api/health"]);
    expect(r.smart).toBe(false);
  });

  it("after the daily limit, waits as long as the server said, whatever this device's clock says", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // This device's clock is 30 seconds before its own midnight, but the server's day has two hours left.
    vi.setSystemTime(new Date("2026-12-04T23:59:30Z"));
    token = "a-token";
    reply = () => Response.json({ error: "ai_limit", resetAt: "2026-12-05T00:00:00Z", retryIn: 7200 }, { status: 429 });
    const { askNotes } = await import("./ai");
    const sent = () => asked.filter((u) => u !== "/api/health").length;
    await askNotes("What makes ATP in the cell?", pages);
    expect(sent()).toBe(1);
    vi.setSystemTime(new Date("2026-12-05T00:01:00Z"));
    await askNotes("What makes ATP in the cell?", pages);
    expect(sent()).toBe(1);
    vi.setSystemTime(new Date("2026-12-05T02:00:31Z"));
    await askNotes("What makes ATP in the cell?", pages);
    expect(sent()).toBe(2);
  });

  it("never sends a token again once the server turned it down, and a new sign-in works at once", async () => {
    token = "old-token";
    const { askNotes } = await import("./ai");
    await askNotes("What makes ATP in the cell?", pages);
    await askNotes("What makes ATP in the cell?", pages);
    expect(auths).toEqual(["Bearer old-token"]);
    token = "new-token";
    await askNotes("What makes ATP in the cell?", pages);
    expect(auths).toEqual(["Bearer old-token", "Bearer new-token"]);
  });

  it("on this computer, follows the server: no token needed when it has no accounts", async () => {
    vi.stubGlobal("location", { hostname: "localhost" });
    account = false;
    reply = () => Response.json({ answer: "ATP", grounded: false, citations: [] });
    const { askNotes, aiAccess } = await import("./ai");
    await askNotes("What makes ATP in the cell?", pages);
    expect(auths).toEqual([null]);
    expect(await aiAccess()).toBe("on");
  });

  it("on this computer, sends nothing signed out when the server has accounts", async () => {
    vi.stubGlobal("location", { hostname: "localhost" });
    account = true;
    const { askNotes, aiAccess } = await import("./ai");
    await askNotes("What makes ATP in the cell?", pages);
    expect(auths).toEqual([]);
    expect(await aiAccess()).toBe("sign_in");
  });

  it("a device clock set back does not stretch the wait", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    vi.setSystemTime(new Date("2026-12-04T23:00:00Z"));
    token = "a-token";
    reply = () => Response.json({ error: "ai_limit", retryIn: 60 }, { status: 429 });
    const { askNotes } = await import("./ai");
    await askNotes("What makes ATP in the cell?", pages);
    vi.setSystemTime(new Date("2026-12-04T22:00:00Z"));
    vi.advanceTimersByTime(30_000);
    await askNotes("What makes ATP in the cell?", pages);
    expect(auths.length).toBe(1);
    vi.advanceTimersByTime(31_000);
    await askNotes("What makes ATP in the cell?", pages);
    expect(auths.length).toBe(2);
  });
});
