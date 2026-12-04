import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Which credential the model client uses (spec 13.2, 40). On Vercel the OIDC token comes in each call's
// request context, so it is read on every call and AI is off for a call without one.
let headers: Record<string, string> | undefined;
vi.mock("@vercel/oidc", () => ({ getContext: () => ({ headers }) }));

const { aiClient, aiEnabled, modelParams, onVercel } = await import("./claude");
const KEYS = ["ANTHROPIC_API_KEY", "OPENSTUDY_AI_GATEWAY", "AI_GATEWAY_API_KEY", "VERCEL", "VERCEL_ENV", "VERCEL_OIDC_TOKEN"] as const;
const saved: Record<string, string | undefined> = {};

describe("model client (spec 40)", () => {
  beforeEach(() => {
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    headers = undefined;
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("is off without the gateway switch, even with an OIDC token", () => {
    headers = { "x-vercel-oidc-token": "oidc-1" };
    expect(aiEnabled()).toBe(false);
  });

  it("is off on a Vercel deployment whose calls carry no OIDC token (OIDC disabled, no key)", () => {
    process.env.OPENSTUDY_AI_GATEWAY = "1";
    process.env.VERCEL = "1";
    expect(aiEnabled()).toBe(false);
    headers = {};
    expect(aiEnabled()).toBe(false);
  });

  it("uses the OIDC token of each call through the gateway", () => {
    process.env.OPENSTUDY_AI_GATEWAY = "1";
    headers = { "x-vercel-oidc-token": "oidc-1" };
    expect(aiEnabled()).toBe(true);
    expect(modelParams()).toEqual({ model: "anthropic/claude-opus-5.5" });
    const first = aiClient();
    expect(first.authToken).toBe("oidc-1");
    expect(first.apiKey).toBeNull();
    expect(first.baseURL).toBe("https://ai-gateway.vercel.sh");
    expect(first.maxRetries).toBe(0);
    headers = { "x-vercel-oidc-token": "oidc-2" };
    expect(aiClient().authToken).toBe("oidc-2");
  });

  it("locally, uses the token vercel env pull wrote", () => {
    process.env.OPENSTUDY_AI_GATEWAY = "1";
    process.env.VERCEL_OIDC_TOKEN = "pulled";
    expect(aiEnabled()).toBe(true);
    expect(aiClient().authToken).toBe("pulled");
  });

  it("prefers a gateway API key to the OIDC token", () => {
    process.env.OPENSTUDY_AI_GATEWAY = "1";
    process.env.AI_GATEWAY_API_KEY = "gateway-key";
    headers = { "x-vercel-oidc-token": "oidc-1" };
    expect(aiClient().authToken).toBe("gateway-key");
  });

  it("a direct Anthropic key wins and keeps the server-side fallbacks", () => {
    process.env.ANTHROPIC_API_KEY = "direct-key";
    process.env.OPENSTUDY_AI_GATEWAY = "1";
    headers = { "x-vercel-oidc-token": "oidc-1" };
    expect(aiEnabled()).toBe(true);
    expect(modelParams()).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default" });
    expect(aiClient().apiKey).toBe("direct-key");
  });

  it("knows a call Vercel made even without the deployment's system variables", () => {
    expect(onVercel()).toBe(false);
    process.env.VERCEL_OIDC_TOKEN = "pulled";
    expect(onVercel()).toBe(false);
    headers = { "x-vercel-oidc-token": "oidc-1" };
    expect(onVercel()).toBe(true);
    headers = undefined;
    process.env.VERCEL_ENV = "production";
    expect(onVercel()).toBe(true);
  });
});
