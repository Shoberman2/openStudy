import { beforeEach, describe, expect, it, vi } from "vitest";

// The web app's AI client (spec 30) in a browser without account settings of its own, on a hosted site.
vi.mock("./auth", () => ({ authConfigured: () => false, accessToken: async () => null }));
let account = true;
const asked: string[] = [];
vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string) => {
    asked.push(url);
    if (url === "/api/health") return Response.json({ ai: true, notes: false, account });
    return Response.json({ error: "sign_in" }, { status: 401 });
  }),
);

const pages = [{ id: "p1", title: "Cells", text: "Mitochondria make ATP from glucose and oxygen in the cell." }];

describe("AI needs an account (spec 30)", () => {
  beforeEach(() => {
    asked.length = 0;
    vi.resetModules();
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
});
