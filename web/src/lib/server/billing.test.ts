import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Who is signed in (spec 11.4), with Supabase's answers replaced.
let answer: () => Promise<{ data: { user: { id: string; email: string } | null }; error: unknown }>;
vi.mock("@supabase/supabase-js", async (original) => ({
  ...(await original<typeof import("@supabase/supabase-js")>()),
  createClient: () => ({
    auth: { getUser: () => answer() },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  }),
}));

const { userFromRequest } = await import("./billing");
const { GET } = await import("@/app/api/me/route");
const req = (headers: HeadersInit = { authorization: "Bearer a-token" }) => new Request("https://openstudy.test/api/me", { headers });
const no = (error: unknown) => async () => ({ data: { user: null }, error });

describe("who is signed in", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase.test");
    vi.stubEnv("SUPABASE_SECRET_KEY", "secret");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "public");
    vi.stubGlobal("fetch", async () => new Response("{}"));
    answer = async () => ({ data: { user: { id: "u1", email: "me@x.com" } }, error: null });
  });

  it("is the account behind the token, and nobody without one", async () => {
    expect(await userFromRequest(req())).toMatchObject({ id: "u1" });
    expect(await userFromRequest(req({}))).toBeNull();
    expect((await GET(req())).status).toBe(200);
    expect((await GET(req({}))).status).toBe(401);
  });

  it("is nobody once Supabase has turned the token or its session down", async () => {
    for (const error of [new AuthSessionMissingError(), new AuthApiError("invalid JWT", 403, "bad_jwt"), new AuthApiError("User is banned", 403, "user_banned")]) {
      answer = no(error);
      expect((await GET(req())).status, error.message).toBe(401);
    }
  });

  it("isn't settled while Supabase can't say: the website and the app sign out on a 401", async () => {
    for (const error of [
      new AuthRetryableFetchError("fetch failed", 0),
      new AuthRetryableFetchError("Bad gateway", 502),
      new AuthApiError("Too many requests", 429, "over_request_rate_limit"),
      new AuthApiError("Invalid API key", 401, undefined),
    ]) {
      answer = no(error);
      await expect(GET(req()), error.message).rejects.toBe(error);
    }
  });
});
