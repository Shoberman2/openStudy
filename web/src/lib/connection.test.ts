import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let session: { access_token: string } | null;
vi.mock("@supabase/ssr", () => ({ createBrowserClient: () => ({ auth: { getSession: async () => ({ data: { session } }) } }) }));
vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://accounts.test");
vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publishable");
const { answerConnection, askConnection } = await import("./auth");

const fetchMock = vi.fn<(path: string, init: RequestInit) => Promise<Response>>();
const says = (body: unknown, status = 200) => fetchMock.mockResolvedValue(typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status }));

describe("what the consent page does with the server's answer (spec 54.5)", () => {
  beforeEach(() => {
    session = { access_token: "a-session" };
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks with the account's session, and sends back the request with what the owner left on", async () => {
    says({ name: "ChatGPT", returnsTo: "chatgpt.com", thisComputer: false, scopes: ["facts", "study"] });
    expect(await askConnection("client_id=x&state=y")).toEqual({ ask: { name: "ChatGPT", returnsTo: "chatgpt.com", thisComputer: false, scopes: ["facts", "study"] } });
    expect(fetchMock).toHaveBeenLastCalledWith("/api/oauth/authorize?client_id=x&state=y", { method: "GET", headers: { Authorization: "Bearer a-session" } });
    says({ to: "https://chatgpt.com/back?code=z" });
    expect(await answerConnection("client_id=x&state=y", ["facts"])).toEqual({ to: "https://chatgpt.com/back?code=z" });
    expect(fetchMock.mock.lastCall?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ request: "client_id=x&state=y", allow: ["facts"] }) });
  });

  it.each([
    [{ refused: "unknown" }, 400, { cannot: "unknown" }],
    [{ refused: "unreachable" }, 400, { cannot: "unreachable" }],
    [{ error: "unauthorized" }, 401, { signedOut: true }],
    [{ error: "billing_off" }, 503, { cannot: "off" }],
    [{ error: "server" }, 500, { cannot: "failed" }],
    ["<html>", 502, { cannot: "failed" }],
    [{}, 200, { cannot: "failed" }],
  ])("%j with %d", async (body, status, step) => {
    says(body, status);
    expect(await askConnection("client_id=x")).toEqual(step);
  });

  it("signed out it asks nothing, and offline it says so", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    expect(await askConnection("client_id=x")).toEqual({ cannot: "failed" });
    fetchMock.mockClear();
    session = null;
    expect(await askConnection("client_id=x")).toEqual({ signedOut: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
