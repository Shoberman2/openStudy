import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// beginAi (spec 30) with the account server and the limits function replaced.
let getUser: () => Promise<{ data: { user: { id: string } | null }; error: unknown }>;
let begin = "ok";
let billing = true;
let vercel = false;
vi.mock("./billing", () => ({
  billingEnabled: () => billing,
  adminClient: () => ({ auth: { getUser: () => getUser() }, rpc: async (name: string) => ({ data: name === "ai_begin" ? begin : null, error: null }) }),
}));
vi.mock("./claude", () => ({ aiEnabled: () => true, onVercel: () => vercel, noAi: () => Response.json({ error: "no_ai" }, { status: 503 }) }));

const { beginAi } = await import("./ai-guard");
const req = () => new Request("http://localhost/api/ask", { method: "POST", headers: { authorization: "Bearer a-token" } });
const answer = async (r: unknown) => (r instanceof Response ? { status: r.status, ...((await r.json()) as object) } : "started");

describe("beginAi (spec 30)", () => {
  beforeEach(() => {
    begin = "ok";
    billing = true;
    vercel = false;
    getUser = async () => ({ data: { user: { id: "u1" } }, error: null });
  });

  it("without the account server, runs AI only off Vercel (a developer's own machine)", async () => {
    billing = false;
    expect(await answer(await beginAi(req(), 1))).toBe("started");
    vercel = true;
    expect(await answer(await beginAi(req(), 1))).toEqual({ status: 503, error: "ai_paused" });
  });

  it("asks to sign in only when the learner's token or session was rejected", async () => {
    getUser = async () => ({ data: { user: null }, error: new AuthSessionMissingError() });
    expect(await answer(await beginAi(req(), 1))).toEqual({ status: 401, error: "sign_in" });
    getUser = async () => ({ data: { user: null }, error: new AuthApiError("invalid JWT", 403, "bad_jwt") });
    expect(await answer(await beginAi(req(), 1))).toEqual({ status: 401, error: "sign_in" });
  });

  it("pauses when the account server cannot check the token", async () => {
    getUser = async () => ({ data: { user: null }, error: new AuthApiError("Invalid API key", 401, undefined) });
    expect(await answer(await beginAi(req(), 1))).toEqual({ status: 503, error: "ai_paused" });
    getUser = async () => ({ data: { user: null }, error: new AuthApiError("Too many requests", 429, "over_request_rate_limit") });
    expect(await answer(await beginAi(req(), 1))).toEqual({ status: 503, error: "ai_paused" });
  });

  it("says when the account's limits reset, as a time and as seconds from now", async () => {
    begin = "account";
    const r = (await answer(await beginAi(req(), 1))) as { status: number; error: string; resetAt: string; retryIn: number };
    expect(r.status).toBe(429);
    expect(r.error).toBe("ai_limit");
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    expect(r.resetAt).toBe(midnight.toISOString());
    expect(Math.abs(r.retryIn - (midnight.getTime() - Date.now()) / 1000)).toBeLessThan(5);
  });
});
