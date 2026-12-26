import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Document, NoDocument } from "./public-fetch";

const { billing, db } = await vi.hoisted(async () => await import("@/test/database"));
vi.mock("./billing", () => billing);
const published = new Map<string, Document | NoDocument>();
let reads = 0;
vi.mock("./public-fetch", async (original) => ({
  ...(await original<typeof import("./public-fetch")>()),
  fetchDocument: async (address: string) => (reads++, published.get(address) ?? "gone"),
}));

const { allowsRedirect, cleanName, findClient, isRedirect, readClientDocument, registerClient } = await import("./oauth-clients");

const CHATGPT = {
  client_id: "https://chatgpt.com/oauth/client.json",
  client_name: "ChatGPT",
  redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
};
const CLAUDE_CODE = { client_id: "https://claude.ai/oauth/claude-code-client-metadata", client_name: "Claude Code", redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"], token_endpoint_auth_method: "none" };

describe("where a code may go (spec 54.5)", () => {
  it("https, or http to this computer, and nothing that hides where it leads", () => {
    for (const a of ["https://chatgpt.com/back?x=1", "http://localhost/callback", "http://127.0.0.1:3118/callback", "http://[::1]:80/"]) expect(isRedirect(a), a).toBe(true);
    for (const a of ["http://chatgpt.com/back", "http://localhost.evil.example/", "http://127.0.0.1.evil.example/", "http://localhost@evil.example/", "https://a.example/#part", "https://user@a.example/", "https://a.example/a b", "https://a.example\\@b.example/", "cursor://back", "javascript:alert(1)", "data:text/html,x", "", `https://a.example/${"x".repeat(2000)}`])
      expect(isRedirect(a), a).toBe(false);
  });

  it("letter for letter the address the assistant named, but for the port on this computer", () => {
    const client = { redirects: ["https://a.example/back", "http://localhost/callback", "http://127.0.0.1:9000/callback"] };
    for (const a of ["https://a.example/back", "http://localhost:51234/callback", "http://localhost/callback", "http://127.0.0.1:1/callback", "http://127.0.0.1/callback"]) expect(allowsRedirect(client, a), a).toBe(true);
    for (const a of ["https://a.example/back/", "https://a.example/back?x=1", "https://a.example/Back", "https://a.example:444/back", "https://b.example/back", "http://a.example/back", "http://localhost:51234/other", "http://localhost:51234/callback/", "https://localhost/callback", "http://[::1]:51234/callback"])
      expect(allowsRedirect(client, a), a).toBe(false);
  });
});

describe("who asks", () => {
  beforeEach(async () => {
    await db.reset();
    published.clear();
    reads = 0;
  });

  it("shows a name on one line, without characters that hide or turn text around", () => {
    expect(cleanName("  ChatGPT \n by\tOpenAI ")).toBe("ChatGPT by OpenAI");
    expect(cleanName("Open\u202eyduts\u200bnepO\u0007")).toBe("Open yduts nepO");
    expect(cleanName("é".repeat(60))).toBe("é".repeat(60));
    expect(cleanName("é".repeat(100))).toBe(`${"é".repeat(59)}…`);
    expect(cleanName(42)).toBe("");
  });

  it("reads what ChatGPT and Claude Code publish", () => {
    expect(readClientDocument(CHATGPT.client_id, CHATGPT)).toEqual({ id: CHATGPT.client_id, name: "ChatGPT", redirects: CHATGPT.redirect_uris });
    expect(readClientDocument(CLAUDE_CODE.client_id, CLAUDE_CODE)?.redirects).toEqual(CLAUDE_CODE.redirect_uris);
    expect(readClientDocument(CLAUDE_CODE.client_id, { ...CLAUDE_CODE, client_name: undefined, redirect_uris: ["https://claude.ai/back"] })?.name).toBe("claude.ai");
  });

  it.each([
    ["another address than its own", { client_id: "https://evil.example/client.json" }],
    ["a secret in a public document", { client_secret: "x" }],
    ["no way to connect without a secret", { token_endpoint_auth_methods_supported: ["private_key_jwt"] }],
    ["a secret as its only way", { token_endpoint_auth_methods_supported: undefined, token_endpoint_auth_method: "client_secret_basic" }],
    ["no address to return to", { redirect_uris: [] }],
    ["only addresses a code may not go to", { redirect_uris: ["http://chatgpt.com/back", "chatgpt://back"] }],
    ["more addresses than anybody needs", { redirect_uris: Array.from({ length: 21 }, (_, i) => `https://a.example/${i}`) }],
    ["another way to ask", { grant_types: ["client_credentials"] }],
    ["another kind of answer", { response_types: ["token"] }],
  ])("refuses a document with %s", (_what, change) => {
    expect(readClientDocument(CHATGPT.client_id, { ...CHATGPT, ...change })).toBeNull();
  });

  it("keeps a published document a few minutes at most, and less when its server says so", async () => {
    published.set(CHATGPT.client_id, { json: CHATGPT, maxAge: 3600 });
    const t = 1_000_000_000_000;
    expect(await findClient(CHATGPT.client_id, t)).toMatchObject({ name: "ChatGPT" });
    await findClient(CHATGPT.client_id, t + 299_000);
    expect(reads).toBe(1);
    published.set(CHATGPT.client_id, { json: { ...CHATGPT, client_name: "ChatGPT 2" }, maxAge: 0 });
    expect(await findClient(CHATGPT.client_id, t + 301_000)).toMatchObject({ name: "ChatGPT 2" });
    await findClient(CHATGPT.client_id, t + 301_001);
    expect(reads).toBe(3);
  });

  it("tells an assistant it cannot reach from one that is none, and reads nothing at an address it should not", async () => {
    published.set("https://a.example/bad", "bad");
    published.set("https://a.example/other", { json: CHATGPT, maxAge: 300 });
    expect(await findClient("https://a.example/away")).toBe("unreachable");
    expect(await findClient("https://a.example/bad")).toBe("unknown");
    expect(await findClient("https://a.example/other")).toBe("unknown");
    reads = 0;
    for (const id of ["https://127.0.0.1/client.json", "https://localhost/client.json", "http://a.example/client.json", "ChatGPT", "client_short", ""]) expect(await findClient(id), id).toBe("unknown");
    expect(reads).toBe(0);
  });

  it("registers an assistant, which is then known by the id it got", async () => {
    const made = await registerClient({ client_name: "Desk App", redirect_uris: ["http://localhost:7777/cb", "desk://cb"], grant_types: ["authorization_code", "refresh_token"] }, "203.0.113.1");
    if (!("client" in made)) throw new Error("not registered");
    expect(made.client).toMatchObject({ name: "Desk App", redirects: ["http://localhost:7777/cb"] });
    expect(made.client.id).toMatch(/^client_[A-Za-z0-9_-]{32}$/);
    expect(await findClient(made.client.id)).toEqual(made.client);
    expect(await findClient(`client_${"x".repeat(32)}`)).toBe("unknown");
  });

  it("refuses a registration it could never connect, and one address that keeps registering", async () => {
    for (const body of [null, [], "x", 1]) expect(await registerClient(body, "203.0.113.2")).toMatchObject({ error: "invalid_client_metadata" });
    expect(await registerClient({ redirect_uris: ["https://a.example/"], grant_types: ["implicit"] }, "203.0.113.2")).toMatchObject({ error: "invalid_client_metadata" });
    for (const redirect_uris of [undefined, [], "https://a.example/", ["http://a.example/"], [1]]) expect(await registerClient({ redirect_uris }, "203.0.113.2")).toMatchObject({ error: "invalid_redirect_uri" });
    const now = new Date();
    const one = (from: string, at = now) => registerClient({ redirect_uris: ["https://a.example/"] }, from, at);
    for (let i = 0; i < 10; i++) expect(await one("203.0.113.3")).toHaveProperty("client");
    expect(await one("203.0.113.3")).toMatchObject({ error: "too_many" });
    expect(await one("203.0.113.4")).toHaveProperty("client");
    expect(await one("203.0.113.3", new Date(now.getTime() + 11 * 60_000))).toHaveProperty("client");
  });

  it("stops for everybody after 100 in an hour that nobody connected with", async () => {
    const now = new Date();
    const one = (i: number, at = now) => registerClient({ redirect_uris: ["https://a.example/"] }, `198.51.100.${i}`, at);
    for (let i = 0; i < 100; i++) expect(await one(i)).toHaveProperty("client");
    expect(await one(101)).toMatchObject({ error: "too_many" });
    expect(await one(102, new Date(now.getTime() + 61 * 60_000))).toHaveProperty("client");
  });
});
