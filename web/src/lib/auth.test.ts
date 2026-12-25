import { beforeEach, describe, expect, it, vi } from "vitest";

// Who this browser is signed in as (spec 11.4): Supabase's real client, with its server and ours replaced.
const kept = new Map<string, string>();
vi.mock("@supabase/ssr", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  return { createBrowserClient: (url: string, key: string) => createClient(url, key, { auth: { storage, autoRefreshToken: false, detectSessionInUrl: false } }) };
});

const KEY = "sb-supabase-auth-token";
const user = { id: "u1", email: "me@x.com" };
const session = (token: string, seconds = 300) => ({ access_token: token, refresh_token: `refresh-${token}`, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + seconds, user });
const token = () => (kept.has(KEY) ? (JSON.parse(kept.get(KEY)!) as { access_token: string }).access_token : null);

/** The tokens our server takes, and what Supabase answers to a renewal. */
let good: string[];
let renewal: () => Response;
let calls: string[];
async function me() {
  vi.resetModules();
  const { fetchMe } = await import("./auth");
  const answer = fetchMe();
  await vi.runAllTimersAsync(); // Supabase's client tries for half a minute while its server is down
  return answer;
}

describe("who this browser is signed in as", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-25T12:00:00Z") });
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "public");
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    calls = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), "https://openstudy.test");
      if (url.pathname === "/api/config") return Response.json({ billing: false, accounts: true });
      calls.push(url.pathname);
      if (url.pathname === "/auth/v1/token") return renewal();
      if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
      const sent = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
      return good.includes(sent) ? Response.json({ user, entitlement: { active: true, status: "comp" } }) : Response.json({ error: "unauthorized" }, { status: 401 });
    });
    kept.clear();
    kept.set(KEY, JSON.stringify(session("old")));
    good = ["new"];
    renewal = () => Response.json(session("new", 3600));
  });

  it("goes on when a clock that is behind kept a token in use that had run out", async () => {
    expect(await me()).toMatchObject({ kind: "me", me: { userId: "u1", entitlement: { status: "comp" } } });
    expect(calls).toEqual(["/api/me", "/auth/v1/token", "/api/me"]);
    expect(token()).toBe("new");
  });

  it("isn't settled while Supabase can't renew the session", async () => {
    for (const status of [429, 503]) {
      renewal = () => Response.json({ code: status === 429 ? "over_request_rate_limit" : undefined }, { status });
      expect(await me(), `${status}`).toMatchObject({ kind: "me", offline: true });
      expect(token(), `${status}`).toBe("old");
      expect(calls, `${status}`).not.toContain("/auth/v1/logout");
    }
  });

  it("is nobody once Supabase has turned the session down", async () => {
    renewal = () => Response.json({ code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }, { status: 400 });
    expect(await me()).toEqual({ kind: "signed-out" });
    expect(token()).toBeNull();
  });

  it("asks once more after a renewal, not for ever", async () => {
    good = [];
    expect(await me()).toEqual({ kind: "signed-out" });
    expect(calls.filter((c) => c === "/auth/v1/token")).toHaveLength(1);
    expect(token()).toBeNull();
  });
});
