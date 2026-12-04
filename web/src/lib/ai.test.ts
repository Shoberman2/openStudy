import { describe, expect, it, vi } from "vitest";

// The web app's AI client (spec 30) where this browser has no account settings but the server needs an account.
vi.mock("./auth", () => ({ authConfigured: () => false, accessToken: async () => null }));
const asked: string[] = [];
vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string) => {
    asked.push(url);
    if (url === "/api/health") return Response.json({ ai: true, notes: false, account: true });
    return Response.json({ error: "sign_in" }, { status: 401 });
  }),
);

const { aiAccess, askNotes } = await import("./ai");

describe("AI needs an account (spec 30)", () => {
  it("sends nothing signed out when the server needs an account, and answers from the notes as with AI off", async () => {
    const pages = [{ id: "p1", title: "Cells", text: "Mitochondria make ATP from glucose and oxygen in the cell." }];
    const r = await askNotes("What makes ATP in the cell?", pages);
    expect(asked).toEqual(["/api/health"]);
    expect(r.smart).toBe(false);
    if (!r.smart) expect(r.fallback).toBe(false);
    expect(await aiAccess()).toBe("sign_in");
  });
});
