import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import cases from "../../../../../shared/fixtures/study-cases.json";
import type { LessonsBody, LinksBody } from "@/engine/study";
import { assistant, message } from "@/test/mcp";

const { ALICE, billing, BOB, db } = await vi.hoisted(async () => await import("@/test/database"));
vi.mock("@/lib/server/billing", () => billing);
const { site } = await import("@/test/site");

const ORIGIN = "https://openstudy.test";
const VERIFIER = "a-secret-only-the-assistant-has-0123456789-._~";
const session = (user: string) => ({ authorization: `Bearer session-${user}` });
const form = (address: string, fields: Record<string, string>, headers: Record<string, string> = {}) => site(address, { method: "POST", headers, body: new URLSearchParams(fields) });
const register = (body: unknown, headers: Record<string, string> = {}) => site(`${ORIGIN}/api/oauth/register`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const lessons = (id: string) => cases.rows.find((r) => r.id.startsWith(id))!.body as unknown as LessonsBody;

/** A registered assistant and the query it opens the consent page with. */
async function asking(change: Record<string, string> = {}, redirect = "https://desk.test/back") {
  const { client_id } = await (await register({ client_name: "Desk App", redirect_uris: [redirect] })).json();
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: redirect,
    scope: "facts study",
    state: "xyz",
    code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
    ...change,
  });
  return { client_id: client_id as string, redirect, query };
}
const answer = (query: URLSearchParams | string, allow: unknown, user = ALICE) =>
  site(`${ORIGIN}/api/oauth/authorize`, { method: "POST", headers: { ...session(user), "content-type": "application/json" }, body: JSON.stringify({ request: String(query), allow }) });

beforeEach(db.reset);

describe("from connecting to disconnected (spec 54.4, 54.5)", () => {
  it("an assistant that only knows the address finds its way, does everything, and is out the moment it is disconnected", async () => {
    await db.add("library_backups", { user_id: ALICE, library: cases.before, version: 7, pages: 5 });

    // It asks without a token, and is told where to look.
    const no = await site(message(`${ORIGIN}/mcp`, null, "initialize"));
    expect(no.status).toBe(401);
    const [, about] = /resource_metadata="([^"]+)"/.exec(no.headers.get("www-authenticate")!)!;
    const resource = await (await site(about)).json();
    expect(resource).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN], scopes_supported: ["facts", "study"] });
    const server = await (await site(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
    expect(server).toMatchObject({ issuer: ORIGIN, authorization_endpoint: `${ORIGIN}/app/connect`, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], client_id_metadata_document_supported: true, scopes_supported: ["facts", "study", "offline_access"] });

    // It registers and sends its owner to the consent page, which asks what it may do.
    const made = await site(server.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Desk App", redirect_uris: ["https://desk.test/back"], token_endpoint_auth_method: "none" }) });
    expect(made.status).toBe(201);
    const { client_id } = await made.json();
    const query = new URLSearchParams({ response_type: "code", client_id, redirect_uri: "https://desk.test/back", scope: "facts study", state: "xyz", code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"), code_challenge_method: "S256", resource: resource.resource });
    const asked = await site(`${ORIGIN}/api/oauth/authorize?${query}`, { headers: session(ALICE) });
    expect(await asked.json()).toEqual({ name: "Desk App", returnsTo: "desk.test", thisComputer: false, scopes: ["facts", "study"] });

    // Its owner allows both, and it swaps the code for tokens.
    const { to } = await (await answer(query, ["facts", "study"])).json();
    const back = new URL(to);
    expect(back.origin + back.pathname).toBe("https://desk.test/back");
    expect([back.searchParams.get("state"), back.searchParams.get("iss")]).toEqual(["xyz", ORIGIN]);
    const swapped = await form(server.token_endpoint, { grant_type: "authorization_code", code: back.searchParams.get("code")!, client_id, redirect_uri: "https://desk.test/back", code_verifier: VERIFIER, resource: resource.resource });
    expect(swapped.status).toBe(200);
    expect(swapped.headers.get("cache-control")).toBe("no-store");
    const tokens = await swapped.json();

    // It reads, writes, connects, asks and saves.
    const ai = assistant(site, resource.resource, tokens.access_token);
    expect((await ai.call("my_library")).data.sets.map((s: { id: string }) => s.id)).toEqual(["liberty", "morals", "econ"]);
    expect((await ai.call("read_pages", { setId: "liberty" })).data.pages).toHaveLength(3);
    const liberty = (await ai.call("write_lessons", lessons("1111"))).data;
    const morals = (await ai.call("write_lessons", lessons("2222"))).data;
    expect(morals.otherThemes.map((t: { id: string }) => t.id)).toContain(liberty.saved[0].id);
    const link = (cases.rows.find((r) => r.id.startsWith("3333"))!.body as unknown as LinksBody).links[1];
    expect((await ai.call("link_ideas", { links: [{ ...link, from: liberty.saved[0].id, to: morals.saved[0].id }] })).data).toEqual({ saved: 1 });
    const [question] = (await ai.call("quiz_me")).data.questions;
    expect((await ai.call("save_answer", { cardId: question.cardId, grade: "good" })).data.saved).toBe(true);
    expect((await ai.call("remember", { question: "What does Mill defend?", answer: "Free speech" })).text).toBe("Saved to OpenStudy's Looked Up. The user's quiz is at https://openstudy-psi.vercel.app/app/practice");
    expect((await db.rows("study_inbox", "created_at")).map((r) => r.kind)).toEqual(["lessons", "lessons", "links", "answer"]);

    // It renews its token.
    const renewed = await (await form(server.token_endpoint, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id })).json();
    expect(renewed.access_token).not.toBe(tokens.access_token);
    const later = assistant(site, resource.resource, renewed.access_token);
    expect((await later.call("my_library")).data.connections).toHaveLength(1);

    // Its owner sees it in Profile and disconnects it.
    const { assistants } = await (await site(`${ORIGIN}/api/oauth/connected`, { headers: session(ALICE) })).json();
    expect(assistants).toEqual([{ id: expect.any(String), name: "Desk App", scopes: ["facts", "study"], createdAt: expect.any(String), lastUsedAt: expect.any(String) }]);
    expect((await site(`${ORIGIN}/api/oauth/connected?id=${assistants[0].id}`, { method: "DELETE", headers: session(ALICE) })).status).toBe(200);
    for (const t of [tokens.access_token, renewed.access_token]) {
      const out = await site(message(resource.resource, t, "tools/list"));
      expect(out.status).toBe(401);
      expect(out.headers.get("www-authenticate")).toMatch(/error="invalid_token"/);
    }
    expect((await form(server.token_endpoint, { grant_type: "refresh_token", refresh_token: renewed.refresh_token, client_id })).status).toBe(400);
    expect(await (await site(`${ORIGIN}/api/oauth/connected`, { headers: session(ALICE) })).json()).toEqual({ assistants: [] });
  });
});

describe("the consent page's calls", () => {
  it("need the signed-in account", async () => {
    const { query } = await asking();
    expect((await site(`${ORIGIN}/api/oauth/authorize?${query}`)).status).toBe(401);
    expect((await site(`${ORIGIN}/api/oauth/authorize`, { method: "POST", body: JSON.stringify({ request: String(query), allow: ["facts"] }) })).status).toBe(401);
    db.state.on = false;
    expect((await site(`${ORIGIN}/api/oauth/authorize?${query}`, { headers: session(ALICE) })).status).toBe(503);
    expect(await db.rows("oauth_grants")).toEqual([]);
  });

  it("say when an app on this computer asks, and only ask for what it wants", async () => {
    const { query } = await asking({ scope: "facts" }, "http://localhost:4000/back");
    const res = await site(`${ORIGIN}/api/oauth/authorize?${query}`, { headers: session(ALICE) });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ name: "Desk App", returnsTo: "localhost", thisComputer: true, scopes: ["facts"] });
  });

  it("refuse an unknown assistant without sending the browser anywhere, both times", async () => {
    const { query } = await asking({ redirect_uri: "https://evil.test/back" });
    const seen = await site(`${ORIGIN}/api/oauth/authorize?${query}`, { headers: session(ALICE) });
    expect([seen.status, await seen.json()]).toEqual([400, { refused: "unknown" }]);
    const sent = await answer(query, ["facts", "study"]);
    expect([sent.status, await sent.json()]).toEqual([400, { refused: "unknown" }]);
    expect(await db.rows("oauth_grants")).toEqual([]);
  });

  it("take the browser back with what is wrong, and with access_denied for Not now", async () => {
    const { query } = await asking({ code_challenge_method: "plain" });
    const { to } = await (await site(`${ORIGIN}/api/oauth/authorize?${query}`, { headers: session(ALICE) })).json();
    expect(new URL(to).searchParams.get("error")).toBe("invalid_request");
    const fine = await asking();
    const no = await (await answer(fine.query, [])).json();
    expect(new URL(no.to).searchParams.get("error")).toBe("access_denied");
    expect(await db.rows("oauth_codes")).toEqual([]);
  });

  it("refuse an answer that is not one", async () => {
    const { query } = await asking();
    for (const body of ["", "null", "{}", JSON.stringify({ request: String(query) }), JSON.stringify({ request: 1, allow: ["facts"] }), JSON.stringify({ request: String(query), allow: "facts" })])
      expect((await site(`${ORIGIN}/api/oauth/authorize`, { method: "POST", headers: session(ALICE), body })).status, body).toBe(400);
    expect(await db.rows("oauth_grants")).toEqual([]);
  });

  it("connect the account that is signed in, and show each account only its own", async () => {
    const { query, client_id, redirect } = await asking();
    const { to } = await (await answer(query, ["facts"], BOB)).json();
    await form(`${ORIGIN}/api/oauth/token`, { grant_type: "authorization_code", code: new URL(to).searchParams.get("code")!, client_id, redirect_uri: redirect, code_verifier: VERIFIER });
    const list = async (user: string) => (await (await site(`${ORIGIN}/api/oauth/connected`, { headers: session(user) })).json()).assistants;
    expect(await list(ALICE)).toEqual([]);
    const [his] = await list(BOB);
    expect(his).toMatchObject({ name: "Desk App", scopes: ["facts"], lastUsedAt: null });
    await site(`${ORIGIN}/api/oauth/connected?id=${his.id}`, { method: "DELETE", headers: session(ALICE) });
    expect(await list(BOB)).toHaveLength(1);
    expect((await site(`${ORIGIN}/api/oauth/connected?id=1`, { method: "DELETE", headers: session(BOB) })).status).toBe(400);
    expect((await site(`${ORIGIN}/api/oauth/connected?id=${his.id}`, { method: "DELETE" })).status).toBe(401);
  });
});

describe("what an assistant reads and sends", () => {
  it("each MCP address has its own description, at both of its well-known places", async () => {
    const at = async (path: string) => (await (await site(`${ORIGIN}/.well-known/oauth-protected-resource${path}`)).json()).resource;
    expect(await at("")).toBe(`${ORIGIN}/mcp`);
    expect(await at("/mcp")).toBe(`${ORIGIN}/mcp`);
    expect(await at("/api/remember")).toBe(`${ORIGIN}/api/remember`);
    expect((await site(`${ORIGIN}/.well-known/oauth-protected-resource/app`)).status).toBe(404);
  });

  it("an assistant in a browser may read and call all of it from its own site, but not the consent page's calls", async () => {
    const open = ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/api/oauth/register", "/api/oauth/token", "/api/oauth/revoke"];
    for (const path of open) {
      expect((await site(ORIGIN + path, { method: "OPTIONS" })).headers.get("access-control-allow-origin"), path).toBe("*");
      const res = path.startsWith("/.well") ? await site(ORIGIN + path) : await site(ORIGIN + path, { method: "POST" });
      expect(res.headers.get("access-control-allow-origin"), path).toBe("*");
    }
    for (const path of ["/api/oauth/authorize", "/api/oauth/connected"]) {
      expect((await site(ORIGIN + path, { method: "OPTIONS" })).status, path).toBe(405);
      expect((await site(ORIGIN + path, { headers: session(ALICE) })).headers.get("access-control-allow-origin"), path).toBeNull();
    }
  });

  it("registration answers with the id and what was kept, and limits one address", async () => {
    const res = await register({ client_name: "Desk App", redirect_uris: ["https://desk.test/back", "desk://back"] }, { "x-forwarded-for": "203.0.113.9, 10.0.0.1" });
    expect(await res.json()).toEqual({
      client_id: expect.stringMatching(/^client_/),
      client_id_issued_at: expect.any(Number),
      client_name: "Desk App",
      redirect_uris: ["https://desk.test/back"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    for (const [body, error] of [["not json", "invalid_client_metadata"], ["[]", "invalid_client_metadata"], ['{"redirect_uris":["http://desk.test/"]}', "invalid_redirect_uri"], [JSON.stringify({ redirect_uris: ["https://desk.test/"], x: "x".repeat(17_000) }), "invalid_client_metadata"]]) {
      const no = await register(body);
      expect([no.status, (await no.json()).error]).toEqual([400, error]);
    }
    const status = async (from: string) => (await register({ redirect_uris: ["https://desk.test/"] }, { "x-forwarded-for": from })).status;
    for (let i = 0; i < 9; i++) expect(await status("203.0.113.9")).toBe(201);
    expect(await status("203.0.113.9")).toBe(429);
    expect(await status("203.0.113.10")).toBe(201);
  });

  it("the token address takes a form, and says plainly what is wrong with anything else", async () => {
    const token = `${ORIGIN}/api/oauth/token`;
    const json = await site(token, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect([json.status, (await json.json()).error, json.headers.get("cache-control")]).toEqual([400, "invalid_request", "no-store"]);
    expect((await form(token, { grant_type: "authorization_code", client_id: "x", code: "x".repeat(17_000) })).status).toBe(400);
    const secret = await form(token, { grant_type: "authorization_code", client_id: "x" }, { authorization: "Basic YTpi" });
    expect([secret.status, secret.headers.get("www-authenticate")]).toEqual([401, 'Basic realm="OpenStudy"']);
  });

  it("an account server that is out of reach is a 503, so no assistant drops its connection", async () => {
    db.state.down = true;
    expect((await form(`${ORIGIN}/api/oauth/token`, { grant_type: "refresh_token", client_id: "x", refresh_token: `osf_${"x".repeat(43)}` })).status).toBe(503);
    expect((await form(`${ORIGIN}/api/oauth/revoke`, { token: `osf_${"x".repeat(43)}` })).status).toBe(503);
    expect((await register({ redirect_uris: ["https://desk.test/"] }, { "x-forwarded-for": "203.0.113.20" })).status).toBe(503);
    db.state.down = false;
    db.state.on = false;
    for (const path of ["token", "revoke", "register"]) expect((await form(`${ORIGIN}/api/oauth/${path}`, {})).status, path).toBe(503);
  });

  it("a token given back ends the connection", async () => {
    const { query, client_id, redirect } = await asking();
    const { to } = await (await answer(query, ["facts", "study"])).json();
    const t = await (await form(`${ORIGIN}/api/oauth/token`, { grant_type: "authorization_code", code: new URL(to).searchParams.get("code")!, client_id, redirect_uri: redirect, code_verifier: VERIFIER })).json();
    expect((await site(message(`${ORIGIN}/mcp`, t.access_token, "tools/list"))).status).toBe(200);
    expect((await form(`${ORIGIN}/api/oauth/revoke`, { token: t.refresh_token, token_type_hint: "refresh_token", client_id })).status).toBe(200);
    expect((await site(message(`${ORIGIN}/mcp`, t.access_token, "tools/list"))).status).toBe(401);
  });
});
