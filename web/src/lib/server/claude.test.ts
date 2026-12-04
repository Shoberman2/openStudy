import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Which credential the model client uses (spec 13.2, 40). The OIDC token is read on every call.
let oidc = "oidc-1";
const getVercelOidcToken = vi.fn(async () => oidc);
vi.mock("@vercel/oidc", () => ({ getVercelOidcToken: () => getVercelOidcToken() }));

const { aiClient, aiEnabled, modelParams } = await import("./claude");
const KEYS = ["ANTHROPIC_API_KEY", "OPENSTUDY_AI_GATEWAY", "AI_GATEWAY_API_KEY", "VERCEL", "VERCEL_OIDC_TOKEN"] as const;
const saved: Record<string, string | undefined> = {};

describe("model client (spec 40)", () => {
  beforeEach(() => {
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    oidc = "oidc-1";
    getVercelOidcToken.mockClear();
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("is off without a key or the gateway switch", () => {
    expect(aiEnabled()).toBe(false);
    process.env.VERCEL = "1";
    expect(aiEnabled()).toBe(false);
  });

  it("on a Vercel deployment, the gateway switch is enough: the OIDC token comes with each call", async () => {
    process.env.OPENSTUDY_AI_GATEWAY = "1";
    expect(aiEnabled()).toBe(false);
    process.env.VERCEL = "1";
    expect(aiEnabled()).toBe(true);
    expect(modelParams()).toEqual({ model: "anthropic/claude-opus-5.5" });
    const first = await aiClient();
    expect(first.authToken).toBe("oidc-1");
    expect(first.apiKey).toBeNull();
    expect(first.baseURL).toBe("https://ai-gateway.vercel.sh");
    expect(first.maxRetries).toBe(0);
    oidc = "oidc-2";
    expect((await aiClient()).authToken).toBe("oidc-2");
    expect(getVercelOidcToken).toHaveBeenCalledTimes(2);
  });

  it("uses a gateway API key when there is one, without asking for the OIDC token", async () => {
    process.env.OPENSTUDY_AI_GATEWAY = "1";
    process.env.AI_GATEWAY_API_KEY = "gateway-key";
    expect(aiEnabled()).toBe(true);
    expect((await aiClient()).authToken).toBe("gateway-key");
    expect(getVercelOidcToken).not.toHaveBeenCalled();
  });

  it("a direct Anthropic key wins and keeps the server-side fallbacks", async () => {
    process.env.ANTHROPIC_API_KEY = "direct-key";
    process.env.OPENSTUDY_AI_GATEWAY = "1";
    process.env.VERCEL = "1";
    expect(aiEnabled()).toBe(true);
    expect(modelParams()).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default" });
    expect((await aiClient()).apiKey).toBe("direct-key");
    expect(getVercelOidcToken).not.toHaveBeenCalled();
  });
});
