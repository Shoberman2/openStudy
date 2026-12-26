import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document } from "./public-fetch";

const { ALICE, billing, BOB, db } = await vi.hoisted(async () => await import("@/test/database"));
vi.mock("./billing", () => billing);

const CLIENT = "https://assistant.test/oauth/client.json";
const BACK = "https://assistant.test/callback";
const OTHER = "https://other.test/oauth/client.json";
const TERMINAL = "https://assistant.test/oauth/terminal.json";
const documents: Record<string, Document> = Object.fromEntries(
  [
    [CLIENT, "Assistant", [BACK, "https://assistant.test/second?a=1"]],
    [OTHER, "Other", ["https://other.test/callback"]],
    [TERMINAL, "Terminal", ["http://localhost/callback"]],
  ].map(([id, client_name, redirect_uris]) => [id, { json: { client_id: id, client_name, redirect_uris }, maxAge: 0 }]),
);
vi.mock("./public-fetch", async (original) => ({ ...(await original<typeof import("./public-fetch")>()), fetchDocument: async (address: string) => documents[address] ?? "gone" }));

const { accessForToken, answerRequest, answerRevoke, answerToken, checkRequest, connectedTo, disconnect } = await import("./oauth");

const ORIGIN = "https://openstudy.test";
const MCP = `${ORIGIN}/mcp`;
const FIRST = `${ORIGIN}/api/remember`;
const VERIFIER = "a-secret-only-the-assistant-has-0123456789-._~";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const START = Date.parse("2026-12-26T10:00:00Z");
/** So many seconds after the owner allowed it. */
const at = (seconds: number) => new Date(START + seconds * 1000);
const HOUR = 3600;
const DAY = 24 * HOUR;

type Change = Record<string, string | string[] | null>;
function query(base: Record<string, string>, change: Change): URLSearchParams {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...base, ...change })) for (const x of v === null ? [] : [v].flat()) q.append(k, x);
  return q;
}
const ask = (change: Change = {}) =>
  checkRequest(query({ response_type: "code", client_id: CLIENT, redirect_uri: BACK, state: "s t&a=te", scope: "facts study", code_challenge: CHALLENGE, code_challenge_method: "S256", resource: MCP }, change), ORIGIN);
const answerOf = (address: string) => Object.fromEntries(new URL(address).searchParams);

/** The owner allows it: the code the assistant gets. */
async function allow({ user = ALICE, change = {}, scopes = ["facts", "study"], now = at(0) }: { user?: string; change?: Change; scopes?: string[]; now?: Date } = {}): Promise<string> {
  const checked = await ask(change);
  if (!("asked" in checked)) throw new Error(JSON.stringify(checked));
  return answerOf(await answerRequest(user, checked.asked, scopes, ORIGIN, now)).code;
}
const swap = (code: string, change: Change = {}, now = at(1), authorization: string | null = null) =>
  answerToken(query({ grant_type: "authorization_code", code, client_id: CLIENT, redirect_uri: BACK, code_verifier: VERIFIER, resource: MCP }, change), authorization, now);
const renew = (token: string, now = at(10), change: Change = {}) => answerToken(query({ grant_type: "refresh_token", refresh_token: token, client_id: CLIENT, resource: MCP }, change), null, now);
type Tokens = { access_token: string; refresh_token: string; scope: string; expires_in: number; token_type: string };
async function tokens(answer: ReturnType<typeof swap>): Promise<Tokens> {
  const { status, body } = await answer;
  if (status !== 200) throw new Error(JSON.stringify(body));
  return body as unknown as Tokens;
}
const connect = async (options: Parameters<typeof allow>[0] = {}) => tokens(swap(await allow(options)));
const may = async (token: string, now = at(20), address = MCP) => (await accessForToken(token, [address], now))?.scopes ?? null;
const BOTH = ["facts", "study"];

beforeEach(db.reset);

describe("what an assistant may ask for (spec 54.5)", () => {
  it("a complete request names the assistant, where it returns and what it wants", async () => {
    expect(await ask()).toEqual({ asked: { client: { id: CLIENT, name: "Assistant", redirects: [BACK, "https://assistant.test/second?a=1"] }, redirect: BACK, state: "s t&a=te", challenge: CHALLENGE, scopes: BOTH, resource: MCP } });
    expect(await ask({ resource: `${FIRST}/`, scope: null })).toMatchObject({ asked: { resource: FIRST, scopes: BOTH } });
    expect(await ask({ scope: "study offline_access" })).toMatchObject({ asked: { scopes: ["study"] } });
  });

  it("naming no address means the one people paste, and asking only to stay connected names no permission", async () => {
    expect(await ask({ resource: null })).toMatchObject({ asked: { resource: MCP } });
    expect(await ask({ resource: "" })).toHaveProperty("to");
    expect(await ask({ scope: "offline_access" })).toMatchObject({ asked: { scopes: BOTH } });
    const facts = await connect({ user: BOB, scopes: ["facts"] });
    expect((await tokens(renew(facts.refresh_token, at(10), { scope: "offline_access" }))).scope).toBe("facts");
  });

  it.each<[string, Change]>([
    ["an unknown assistant", { client_id: "ChatGPT" }],
    ["no assistant", { client_id: null }],
    ["two assistants", { client_id: [CLIENT, OTHER] }],
    ["no address to return to", { redirect_uri: null }],
    ["two addresses to return to", { redirect_uri: [BACK, BACK] }],
    ["an address of another assistant", { redirect_uri: "https://other.test/callback" }],
    ["an address that only starts the same", { redirect_uri: `${BACK}/more` }],
    ["an address on this computer it never named", { redirect_uri: "http://localhost:1234/callback" }],
  ])("%s is told to the person only: the browser is sent nowhere", async (_what, change) => {
    expect(await ask({ ...change, response_type: "token" })).toEqual({ refused: "unknown" });
  });

  it("an assistant whose details cannot be read is said to be out of reach", async () => {
    expect(await ask({ client_id: "https://assistant.test/away.json" })).toEqual({ refused: "unreachable" });
  });

  it.each<[string, Change, string]>([
    ["another kind of answer", { response_type: "token" }, "unsupported_response_type"],
    ["no kind of answer", { response_type: null }, "invalid_request"],
    ["an answer outside the query", { response_mode: "fragment" }, "invalid_request"],
    ["no PKCE", { code_challenge: null, code_challenge_method: null }, "invalid_request"],
    ["PKCE in plain text", { code_challenge: VERIFIER, code_challenge_method: "plain" }, "invalid_request"],
    ["PKCE that does not say how, which means plain", { code_challenge_method: null }, "invalid_request"],
    ["a challenge that is no SHA-256", { code_challenge: "short" }, "invalid_request"],
    ["a parameter sent twice", { scope: ["facts", "study"] }, "invalid_request"],
    ["only permissions that are not ours", { scope: "openid email" }, "invalid_scope"],
    ["another site's address", { resource: "https://other.test/mcp" }, "invalid_target"],
    ["another page of this site", { resource: `${ORIGIN}/app` }, "invalid_target"],
    ["an address of ours with something added", { resource: `${MCP}?x=1` }, "invalid_target"],
    ["both of our addresses at once", { resource: [MCP, FIRST] }, "invalid_target"],
  ])("%s goes back to the assistant as an error, with its state and who says so", async (_what, change, error) => {
    const { to } = (await ask(change)) as { to: string };
    expect(to.startsWith(`${BACK}?`)).toBe(true);
    expect(answerOf(to)).toMatchObject({ error, state: "s t&a=te", iss: ORIGIN });
    expect(answerOf(to)).not.toHaveProperty("code");
  });

  it("an app on this computer may listen on any port, and gets its answer there", async () => {
    const redirect_uri = "http://localhost:51234/callback";
    const code = await allow({ change: { client_id: TERMINAL, redirect_uri } });
    expect((await swap(code, { client_id: TERMINAL, redirect_uri: "http://localhost:51235/callback" })).body.error).toBe("invalid_grant");
    expect((await swap(code, { client_id: TERMINAL, redirect_uri })).status).toBe(200);
  });
});

describe("the owner's answer", () => {
  const answer = async (scopes: string[], change: Change = {}) => {
    const checked = await ask(change);
    if (!("asked" in checked)) throw new Error("refused");
    return answerRequest(ALICE, checked.asked, scopes, ORIGIN, at(0));
  };

  it("a code goes to the assistant's address with its state and who says so", async () => {
    expect(answerOf(await answer(BOTH))).toEqual({ code: expect.stringMatching(/^osc_[A-Za-z0-9_-]{43}$/), state: "s t&a=te", iss: ORIGIN });
    expect(await answer(BOTH, { redirect_uri: "https://assistant.test/second?a=1", state: null })).toMatch(/^https:\/\/assistant\.test\/second\?a=1&code=osc_[\w-]{43}&iss=https%3A%2F%2Fopenstudy\.test$/);
  });

  it("nothing allowed is access_denied, and connects nothing", async () => {
    expect(answerOf(await answer([]))).toMatchObject({ error: "access_denied", state: "s t&a=te", iss: ORIGIN });
    expect(answerOf(await answer(["everything"]))).toMatchObject({ error: "access_denied" });
    expect(await db.rows("oauth_grants")).toEqual([]);
  });

  it("the assistant gets what the owner left on, and never what it did not ask for", async () => {
    expect((await connect({ scopes: ["facts"] })).scope).toBe("facts");
    const only = await connect({ change: { scope: "facts" }, scopes: BOTH });
    expect(only.scope).toBe("facts");
    expect(await may(only.access_token)).toEqual(["facts"]);
  });
});

describe("a code for tokens", () => {
  it("gives an access token for an hour and a refresh token", async () => {
    const t = await connect();
    expect(t).toMatchObject({ access_token: expect.stringMatching(/^osa_[\w-]{43}$/), refresh_token: expect.stringMatching(/^osf_[\w-]{43}$/), token_type: "Bearer", expires_in: 3600, scope: "facts study" });
    expect(await accessForToken(t.access_token, [MCP], at(20))).toEqual({ userId: ALICE, scopes: BOTH });
  });

  it("is good for 60 seconds", async () => {
    const code = await allow();
    expect((await swap(code, {}, at(60))).body.error).toBe("invalid_grant");
    expect((await swap(code, {}, at(59))).status).toBe(200);
  });

  it.each<[string, Change, string]>([
    ["a wrong secret", { code_verifier: `${VERIFIER}x` }, "invalid_grant"],
    ["the challenge as the secret", { code_verifier: CHALLENGE }, "invalid_grant"],
    ["no secret", { code_verifier: null }, "invalid_request"],
    ["another assistant", { client_id: OTHER }, "invalid_grant"],
    ["no assistant", { client_id: null }, "invalid_request"],
    ["another address of the same assistant", { redirect_uri: "https://assistant.test/second?a=1" }, "invalid_grant"],
    ["an empty address", { redirect_uri: "" }, "invalid_grant"],
    ["another address to use the tokens at", { resource: FIRST }, "invalid_target"],
    ["two addresses to use the tokens at", { resource: [MCP, FIRST] }, "invalid_target"],
    ["no code", { code: null }, "invalid_request"],
    ["a code sent twice", { code: ["osc_1", "osc_2"] }, "invalid_request"],
    ["another way to ask", { grant_type: "password" }, "unsupported_grant_type"],
    ["no way to ask", { grant_type: null }, "invalid_request"],
  ])("refuses %s, and that spends nothing", async (_what, change, error) => {
    const code = await allow();
    expect(await swap(code, change)).toMatchObject({ status: 400, body: { error } });
    expect((await swap(code)).status).toBe(200);
  });

  it("refuses a secret too short to be one, also when the challenge was made from it", async () => {
    const short = "x".repeat(42);
    const code = await allow({ change: { code_challenge: createHash("sha256").update(short).digest("base64url") } });
    expect((await swap(code, { code_verifier: short })).body.error).toBe("invalid_grant");
  });

  it("an assistant that leaves out the address it returned to, or the MCP's, still gets tokens for the right one", async () => {
    const t = await tokens(swap(await allow(), { redirect_uri: null, resource: null }));
    expect(await may(t.access_token)).toEqual(BOTH);
    expect(await may(t.access_token, at(20), FIRST)).toBeNull();
  });

  it("refuses a client that proves itself with a secret: none has one", async () => {
    const code = await allow();
    expect(await swap(code, { client_secret: "x" })).toMatchObject({ status: 401, body: { error: "invalid_client" } });
    expect(await swap(code, { client_assertion: "x" })).toMatchObject({ status: 401 });
    expect(await swap(code, {}, at(1), "Basic YTpi")).toMatchObject({ status: 401 });
  });

  it("used a second time ends the connection, also for the tokens it gave", async () => {
    const code = await allow();
    const t = await tokens(swap(code));
    expect(await may(t.access_token)).toEqual(BOTH);
    expect((await swap(code, {}, at(2))).body.error).toBe("invalid_grant");
    expect(await may(t.access_token)).toBeNull();
    expect((await renew(t.refresh_token)).body.error).toBe("invalid_grant");
  });

  it("used a second time by somebody without the secret ends nothing", async () => {
    const code = await allow();
    const t = await tokens(swap(code));
    const wrong: Change[] = [{ code_verifier: `${VERIFIER}x` }, { client_id: OTHER }, { redirect_uri: "https://assistant.test/second?a=1" }];
    for (const change of wrong) await swap(code, change, at(2));
    expect(await may(t.access_token)).toEqual(BOTH);
  });

  it("used twice at the same moment gives one pair at most, and ends the connection", async () => {
    const code = await allow();
    const both = await Promise.all([swap(code), swap(code)]);
    expect(both.filter((a) => a.status === 200).length).toBeLessThanOrEqual(1);
    for (const a of both) if (a.status === 200) expect(await may(String(a.body.access_token))).toBeNull();
  });

  it("is worth nothing once the owner disconnected the assistant", async () => {
    const code = await allow();
    const [grant] = await db.rows("oauth_grants");
    await disconnect(ALICE, String(grant.id), at(1));
    expect((await swap(code, {}, at(2))).body.error).toBe("invalid_grant");
  });
});

describe("an access token", () => {
  it("works for an hour, at the address it is for, and only as an access token", async () => {
    const t = await connect();
    expect(await may(t.access_token, at(HOUR))).toEqual(BOTH);
    expect(await may(t.access_token, at(HOUR + 1))).toBeNull();
    expect(await may(t.access_token, at(20), FIRST)).toBeNull();
    expect(await may(t.access_token, at(20), "https://other.test/mcp")).toBeNull();
    expect(await may(t.refresh_token)).toBeNull();
    expect(await may(`osa_${"x".repeat(43)}`)).toBeNull();
    const first = await tokens(swap(await allow({ change: { resource: FIRST } }), { resource: FIRST }));
    expect(await may(first.access_token, at(20), FIRST)).toEqual(BOTH);
    expect(await may(first.access_token)).toBeNull();
  });

  it("stops when the owner disconnects the assistant, theirs only", async () => {
    const alice = await connect();
    const bob = await connect({ user: BOB });
    const [mine] = await connectedTo(ALICE, at(20));
    await disconnect(BOB, mine.id, at(20));
    expect(await may(alice.access_token)).toEqual(BOTH);
    await disconnect(ALICE, mine.id, at(20));
    expect(await may(alice.access_token)).toBeNull();
    expect((await renew(alice.refresh_token)).body.error).toBe("invalid_grant");
    expect(await may(bob.access_token)).toEqual(BOTH);
    expect(await connectedTo(ALICE, at(20))).toEqual([]);
  });

  it("stops when its account is deleted", async () => {
    const t = await connect();
    await db.dropUser(ALICE);
    expect(await may(t.access_token)).toBeNull();
    expect((await renew(t.refresh_token)).body.error).toBe("invalid_grant");
  });

  it("never allows more than the owner allows the assistant now", async () => {
    const before = await connect();
    await connect({ scopes: ["facts"], now: at(5) });
    expect(await may(before.access_token)).toEqual(["facts"]);
    expect((await tokens(renew(before.refresh_token))).scope).toBe("facts");
    expect(await connectedTo(ALICE, at(20))).toHaveLength(1);
  });

  it("notes when the assistant was last used, at most every ten minutes", async () => {
    const t = await connect();
    const last = async () => Date.parse((await connectedTo(ALICE, at(20)))[0].lastUsedAt ?? "") || null;
    expect(await last()).toBeNull();
    await may(t.access_token, at(100));
    await may(t.access_token, at(100 + 599));
    expect(await last()).toBe(at(100).getTime());
    await may(t.access_token, at(100 + 601));
    expect(await last()).toBe(at(701).getTime());
  });
});

describe("a refresh token", () => {
  it("gives a new pair for 90 days, each with its own 90 days", async () => {
    const first = await connect();
    expect((await renew(first.refresh_token, at(90 * DAY + 1))).body.error).toBe("invalid_grant");
    const second = await tokens(renew(first.refresh_token, at(90 * DAY)));
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(await may(second.access_token, at(90 * DAY + 5))).toEqual(BOTH);
    expect((await tokens(renew(second.refresh_token, at(180 * DAY - 1)))).scope).toBe("facts study");
  });

  it("may be sent again within a minute, by an assistant that never got the answer", async () => {
    const first = await connect();
    const lost = await tokens(renew(first.refresh_token, at(10)));
    const again = await tokens(renew(first.refresh_token, at(70)));
    expect(await may(again.access_token, at(80))).toEqual(BOTH);
    expect(await may(lost.access_token, at(80))).toEqual(BOTH);
  });

  it("sent again after that was copied by somebody: the connection ends", async () => {
    const first = await connect();
    const second = await tokens(renew(first.refresh_token, at(10)));
    // Sending it again does not start a new minute.
    await renew(first.refresh_token, at(60));
    expect((await renew(first.refresh_token, at(71))).body.error).toBe("invalid_grant");
    expect(await may(second.access_token, at(72))).toBeNull();
    expect((await renew(second.refresh_token, at(72))).body.error).toBe("invalid_grant");
    expect(await connectedTo(ALICE, at(72))).toEqual([]);
  });

  it("is only for the assistant it was given to, at the address it is for, and only as a refresh token", async () => {
    const t = await connect();
    expect((await renew(t.refresh_token, at(10), { client_id: OTHER })).body.error).toBe("invalid_grant");
    expect((await renew(t.refresh_token, at(10), { resource: FIRST })).body.error).toBe("invalid_target");
    expect((await renew(t.access_token)).body.error).toBe("invalid_grant");
    expect((await renew("osf_unknown")).body.error).toBe("invalid_grant");
    expect((await renew("", at(10))).body.error).toBe("invalid_request");
    // None of that used it up.
    expect((await tokens(renew(t.refresh_token, at(11), { resource: null }))).scope).toBe("facts study");
  });

  it("may ask for less, never for more", async () => {
    const t = await connect();
    const less = await tokens(renew(t.refresh_token, at(10), { scope: "facts" }));
    expect(await may(less.access_token)).toEqual(["facts"]);
    expect((await tokens(renew(less.refresh_token, at(20)))).scope).toBe("facts study");
    const facts = await connect({ user: BOB, scopes: ["facts"] });
    expect((await renew(facts.refresh_token, at(10), { scope: "facts study" })).body.error).toBe("invalid_scope");
  });
});

describe("giving a token back", () => {
  const giveBack = (token: string | null, change: Change = {}) => answerRevoke(query(token === null ? {} : { token }, change), at(20));

  it("ends the connection, with either token", async () => {
    for (const kind of ["access_token", "refresh_token"] as const) {
      const t = await connect();
      expect(await giveBack(t[kind], { client_id: CLIENT })).toEqual({ status: 200, body: {} });
      expect(await may(t.access_token)).toBeNull();
      expect((await renew(t.refresh_token)).body.error).toBe("invalid_grant");
    }
  });

  it("answers the same for a token nobody knows, and ends nothing for another assistant", async () => {
    const t = await connect();
    expect(await giveBack("osa_unknown")).toEqual({ status: 200, body: {} });
    expect(await giveBack(null)).toMatchObject({ status: 400 });
    expect(await giveBack(t.refresh_token, { client_id: OTHER })).toMatchObject({ status: 401 });
    expect(await may(t.access_token)).toEqual(BOTH);
  });
});

describe("secrets", () => {
  afterEach(() => vi.restoreAllMocks());

  it("no code or token is stored or logged, only its SHA-256 is stored", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    const code = await allow();
    const t = await tokens(swap(code));
    const next = await tokens(renew(t.refresh_token));
    await swap(code, {}, at(30));
    const stored = JSON.stringify([await db.rows("oauth_codes"), await db.rows("oauth_tokens"), await db.rows("oauth_grants")]);
    for (const secret of [code, t.access_token, t.refresh_token, next.access_token, next.refresh_token]) {
      expect(stored).not.toContain(secret);
      expect(stored).toContain(createHash("sha256").update(secret).digest("hex"));
    }
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it("an account server that is out of reach is an error, never a refusal that would end a connection", async () => {
    const t = await connect();
    db.state.down = true;
    await expect(accessForToken(t.access_token, [MCP], at(20))).rejects.toMatchObject({ message: "fetch failed" });
    await expect(renew(t.refresh_token)).rejects.toMatchObject({ message: "fetch failed" });
    db.state.down = false;
    expect(await may(t.access_token)).toEqual(BOTH);
  });
});
