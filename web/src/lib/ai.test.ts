import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The web app's AI client (spec 30) in a browser without account settings of its own, on a hosted site.
let token: string | null = null;
vi.mock("./auth", () => ({ authConfigured: () => false, accessToken: async () => token }));
let account = true;
let reply = () => Response.json({ error: "sign_in" }, { status: 401 });
const asked: string[] = [];
vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string) => {
    asked.push(url);
    if (url === "/api/health") return Response.json({ ai: true, notes: false, account });
    return reply();
  }),
);

const pages = [{ id: "p1", title: "Cells", text: "Mitochondria make ATP from glucose and oxygen in the cell." }];

describe("AI needs an account (spec 30)", () => {
  beforeEach(() => {
    asked.length = 0;
    token = null;
    reply = () => Response.json({ error: "sign_in" }, { status: 401 });
    vi.resetModules();
  });
  afterEach(() => vi.useRealTimers());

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
});
