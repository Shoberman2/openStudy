import "server-only";
// Connecting an assistant by signing in (spec 54.5): OAuth 2.1 as the MCP authorization spec asks, for
// assistants that cannot hold a key. PKCE with S256 only; a code is good for 60 seconds and one exchange;
// a token works at one of the MCP's two addresses for an hour and is renewed with a refresh token that
// changes on every use. Codes and tokens are stored only as SHA-256 and are never logged.
//
// What was allowed belongs to the connection (`oauth_grants`), which every request looks at, so ending it
// ends access at once. A code or an old refresh token that is used again was copied by somebody: that ends
// the connection, because nobody can tell which of the two is the assistant.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { adminClient } from "./billing";
import { allowsRedirect, findClient, type Client } from "./oauth-clients";
import { hashKey, isStale } from "./remember";

/** What a connection may do: save facts (spec 43), and read pages and write lessons (spec 54.4). */
export const SCOPES = ["facts", "study"] as const;
export type Scope = (typeof SCOPES)[number];

/** The MCP's addresses: the short one people paste, and the one assistant keys have used since spec 43. */
export const MCP_PATHS = ["/mcp", "/api/remember"] as const;
export type McpPath = (typeof MCP_PATHS)[number];

const CODE_MS = 60_000;
const ACCESS_MS = 60 * 60_000;
const REFRESH_MS = 90 * 86_400_000;
/** An assistant that never got the answer to a refresh may send the same token again this long. */
const GRACE_MS = 60_000;

const CODE = /^osc_[A-Za-z0-9_-]{43}$/;
const ACCESS = /^osa_[A-Za-z0-9_-]{43}$/;
const REFRESH = /^osf_[A-Za-z0-9_-]{43}$/;
const secret = (prefix: "osc_" | "osa_" | "osf_") => prefix + randomBytes(32).toString("base64url");

const later = (now: Date, ms: number) => new Date(now.getTime() + ms).toISOString();
const isOver = (iso: string, now: Date) => new Date(iso).getTime() <= now.getTime();

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await adminClient().rpc(fn, args);
  if (error) throw error;
  return data as T;
}

/** Ends a connection: every code and token of it stops working at once. */
async function endGrant(id: string, now: Date): Promise<void> {
  const { error } = await adminClient().from("oauth_grants").update({ revoked_at: now.toISOString() }).eq("id", id).is("revoked_at", null);
  if (error) throw error;
}

// ---- The question on the consent page ----

/** An address as `resource` names it: without the slash some assistants add at the end. */
function plainAddress(value: string): string {
  if (!URL.canParse(value)) return value;
  const u = new URL(value);
  return u.search || u.hash || u.username || u.password ? value : `${u.origin}${u.pathname.replace(/\/$/, "")}`;
}

/**
 * The MCP address a request is about, or null when it names another one, or more than one. Older assistants
 * name none (RFC 8707 lets them): theirs is the address people paste.
 */
function resourceOf(values: string[], origin: string): string | null {
  if (!values.length) return `${origin}${MCP_PATHS[0]}`;
  const [address, ...others] = new Set(values.map(plainAddress));
  return address && !others.length && MCP_PATHS.some((p) => address === `${origin}${p}`) ? address : null;
}

/** Asks for a connection that can be renewed. Every one here can, so it changes nothing. */
const RENEWABLE = "offline_access";

/** The permissions a request names; `all` when it names none, null when it names only ones we do not have. */
function scopesOf(value: string | null, all: readonly Scope[] = SCOPES): Scope[] | null {
  const words = (value ?? "").split(" ").filter((w) => w && w !== RENEWABLE);
  const known = SCOPES.filter((s) => words.includes(s));
  return !words.length ? [...all] : known.length ? known : null;
}

/** The assistant's own address with the answer added; what the address already carries stays as it is. */
function answerAt(redirect: string, answer: Record<string, string | null>): string {
  const params = new URLSearchParams(Object.entries(answer).filter((e): e is [string, string] => e[1] !== null));
  return `${redirect}${redirect.includes("?") ? "&" : "?"}${params}`;
}

export type Asked = { client: Client; redirect: string; state: string | null; challenge: string; scopes: Scope[]; resource: string };
export type Checked =
  | { asked: Asked }
  /** Not known, or not its own address: told to the person only, since the address may be anybody's. */
  | { refused: "unknown" | "unreachable" }
  /** The address is the assistant's own: where to take the browser, with what is wrong. */
  | { to: string };

/**
 * Checks what an assistant asks for (the query of the consent page) at `origin`, this site's own address,
 * which is also the issuer. Nothing is sent to the address it names before that is proven to be its own.
 */
export async function checkRequest(query: URLSearchParams, origin: string): Promise<Checked> {
  const once = (name: string) => (query.getAll(name).length === 1 ? query.get(name) : null);
  const id = once("client_id");
  const redirect = once("redirect_uri");
  if (!id || !redirect) return { refused: "unknown" };
  const client = await findClient(id);
  if (client === "unreachable") return { refused: "unreachable" };
  if (client === "unknown" || !allowsRedirect(client, redirect)) return { refused: "unknown" };

  const state = query.get("state");
  const tell = (error: string, error_description: string) => ({ to: answerAt(redirect, { error, error_description, state, iss: origin }) });
  // Only `resource` may be sent more than once (RFC 8707), and then has to name one address.
  if (["response_type", "response_mode", "scope", "state", "code_challenge", "code_challenge_method"].some((n) => query.getAll(n).length > 1))
    return tell("invalid_request", "A parameter was sent more than once");
  if (query.get("response_type") !== "code") return tell(query.has("response_type") ? "unsupported_response_type" : "invalid_request", "response_type must be code");
  if ((query.get("response_mode") ?? "query") !== "query") return tell("invalid_request", "response_mode must be query");
  const challenge = query.get("code_challenge");
  if (query.get("code_challenge_method") !== "S256" || !challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
    return tell("invalid_request", "PKCE is required: a code_challenge with code_challenge_method S256");
  const scopes = scopesOf(query.get("scope"));
  if (!scopes) return tell("invalid_scope", `The scopes are ${SCOPES.join(" and ")}`);
  const resource = resourceOf(query.getAll("resource"), origin);
  if (!resource) return tell("invalid_target", `resource must be ${MCP_PATHS.map((p) => origin + p).join(" or ")}`);
  return { asked: { client, redirect, state, challenge, scopes, resource } };
}

/**
 * Takes the owner's answer and returns where to take the browser: with a code for the permissions they left
 * on (never one the assistant did not ask for), or with `access_denied` when they left none.
 */
export async function answerRequest(userId: string, asked: Asked, allowed: string[], origin: string, now: Date = new Date()): Promise<string> {
  const scopes = asked.scopes.filter((s) => allowed.includes(s));
  if (!scopes.length) return answerAt(asked.redirect, { error: "access_denied", error_description: "The user did not allow it", state: asked.state, iss: origin });
  const code = secret("osc_");
  await call("oauth_allow", {
    p_user: userId,
    p_client: asked.client.id,
    p_name: asked.client.name,
    p_scopes: scopes,
    p_code_hash: hashKey(code),
    p_redirect: asked.redirect,
    p_challenge: asked.challenge,
    p_resource: asked.resource,
    p_expires: later(now, CODE_MS),
    p_now: now.toISOString(),
  });
  return answerAt(asked.redirect, { code, state: asked.state, iss: origin });
}

// ---- The token endpoint ----

type Row = {
  grant_id: string;
  client_id: string;
  user_id: string;
  scopes: Scope[];
  /** What the owner allows this connection now: never more than this, whatever a token was made for. */
  grant_scopes: Scope[];
  resource: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
};
type CodeRow = Row & { redirect_uri: string; challenge: string };
type TokenRow = Row & { kind: "access" | "refresh"; last_used_at: string | null };

export type TokenAnswer = { status: 200 | 400 | 401; body: Record<string, string | number> };
const refuse = (error: string, error_description: string, status: 400 | 401 = 400): TokenAnswer => ({ status, body: { error, error_description } });
const allowedNow = (row: Row) => row.scopes.filter((s) => row.grant_scopes.includes(s));

const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/** A new pair of tokens: what is stored of them, and the answer that carries them, once. */
function newTokens(scopes: Scope[], now: Date) {
  const access = secret("osa_");
  const refresh = secret("osf_");
  return {
    stored: { p_access: hashKey(access), p_access_expires: later(now, ACCESS_MS), p_refresh: hashKey(refresh), p_refresh_expires: later(now, REFRESH_MS), p_now: now.toISOString() },
    answer: { status: 200, body: { access_token: access, token_type: "Bearer", expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: scopes.join(" ") } } satisfies TokenAnswer,
  };
}

/** Whether a token request names another address than the one its code or token is for. It may name none (RFC 8707). */
const isOtherAddress = (form: URLSearchParams, row: Row) => form.getAll("resource").some((r) => plainAddress(r) !== row.resource);

async function exchangeCode(form: URLSearchParams, client: string, now: Date): Promise<TokenAnswer> {
  const code = form.get("code");
  const verifier = form.get("code_verifier");
  if (!code || !verifier) return refuse("invalid_request", "code and code_verifier are needed");
  const bad = refuse("invalid_grant", "The code is not valid any more, or was made for another request. Connect again");
  const row = CODE.test(code) ? await call<CodeRow | null>("oauth_code", { p_hash: hashKey(code) }) : null;
  if (!row || row.client_id !== client) return bad;
  // An OAuth 2.1 client no longer repeats its address here; one that does must repeat the same.
  const redirect = form.get("redirect_uri");
  if (redirect !== null && redirect !== row.redirect_uri) return bad;
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !sameText(challengeOf(verifier), row.challenge)) return bad;
  if (isOtherAddress(form, row)) return refuse("invalid_target", "The code is for another address");
  // Everything is right, so this is somebody who has the code and the secret behind it: if it was used
  // before (the exchange then fails), one of the two copied it. (A try with something wrong ends nothing:
  // it could come from anybody who only saw the code.)
  if (!row.used_at && (row.revoked_at || isOver(row.expires_at, now) || !allowedNow(row).length)) return bad;
  const tokens = newTokens(allowedNow(row), now);
  if (!(await call<boolean>("oauth_exchange", { p_code_hash: hashKey(code), ...tokens.stored }))) {
    await endGrant(row.grant_id, now);
    return bad;
  }
  return tokens.answer;
}

async function refresh(form: URLSearchParams, client: string, now: Date): Promise<TokenAnswer> {
  const token = form.get("refresh_token");
  if (!token) return refuse("invalid_request", "refresh_token is needed");
  const bad = refuse("invalid_grant", "The connection has ended. Connect again");
  const row = REFRESH.test(token) ? await call<TokenRow | null>("oauth_token", { p_hash: hashKey(token) }) : null;
  if (!row || row.kind !== "refresh" || row.client_id !== client || row.revoked_at || isOver(row.expires_at, now)) return bad;
  if (isOtherAddress(form, row)) return refuse("invalid_target", "The token is for another address");
  if (row.used_at && now.getTime() - new Date(row.used_at).getTime() > GRACE_MS) {
    await endGrant(row.grant_id, now);
    return bad;
  }
  // It may ask for less this time, never for more; words that are not ours were ignored from the start.
  const wanted = scopesOf(form.get("scope"), row.scopes);
  if (!wanted || !wanted.every((s) => row.scopes.includes(s))) return refuse("invalid_scope", "The connection does not have that permission");
  const scopes = allowedNow(row).filter((s) => wanted.includes(s));
  if (!scopes.length) return bad;
  const tokens = newTokens(scopes, now);
  return (await call<boolean>("oauth_rotate", { p_old: hashKey(token), p_access_scopes: scopes, ...tokens.stored })) ? tokens.answer : bad;
}

/** Whether a request to a token address proves itself with a secret: no assistant here has one. */
const hasSecret = (form: URLSearchParams, authorization: string | null) => !!authorization || !!form.get("client_secret") || form.has("client_assertion");

/** Answers a request to the token endpoint: a code for tokens, or a refresh token for new ones. */
export async function answerToken(form: URLSearchParams, authorization: string | null, now: Date = new Date()): Promise<TokenAnswer> {
  const names = [...form.keys()].filter((n) => n !== "resource");
  if (new Set(names).size !== names.length) return refuse("invalid_request", "A parameter was sent more than once");
  if (hasSecret(form, authorization)) return refuse("invalid_client", "Clients here have no secret: use token_endpoint_auth_method none", 401);
  const client = form.get("client_id");
  if (!client) return refuse("invalid_request", "client_id is needed");
  switch (form.get("grant_type")) {
    case "authorization_code":
      return exchangeCode(form, client, now);
    case "refresh_token":
      return refresh(form, client, now);
    case null:
      return refuse("invalid_request", "grant_type is needed");
    default:
      return refuse("unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
  }
}

/** An assistant gives its token back (RFC 7009): its connection ends. A token nobody knows is already gone. */
export async function answerRevoke(form: URLSearchParams, now: Date = new Date()): Promise<TokenAnswer> {
  const token = form.get("token");
  if (!token) return refuse("invalid_request", "token is needed");
  const row = ACCESS.test(token) || REFRESH.test(token) ? await call<TokenRow | null>("oauth_token", { p_hash: hashKey(token) }) : null;
  if (row && form.get("client_id") && form.get("client_id") !== row.client_id) return refuse("invalid_client", "The token belongs to another client", 401);
  if (row) await endGrant(row.grant_id, now);
  return { status: 200, body: {} };
}

// ---- Using a connection ----

/** What an access token allows at one of these addresses, or null when it is not a live one for them. */
export async function accessForToken(token: string, addresses: string[], now: Date = new Date()): Promise<{ userId: string; scopes: Scope[] } | null> {
  const row = ACCESS.test(token) ? await call<TokenRow | null>("oauth_token", { p_hash: hashKey(token) }) : null;
  if (!row || row.kind !== "access" || row.revoked_at || isOver(row.expires_at, now) || !addresses.includes(row.resource)) return null;
  const scopes = allowedNow(row);
  if (!scopes.length) return null;
  if (isStale(row.last_used_at, now)) await adminClient().from("oauth_grants").update({ last_used_at: now.toISOString() }).eq("id", row.grant_id);
  return { userId: row.user_id, scopes };
}

export type Connected = { id: string; name: string; scopes: Scope[]; createdAt: string; lastUsedAt: string | null };

/** The assistants connected to an account now. */
export async function connectedTo(userId: string, now: Date = new Date()): Promise<Connected[]> {
  const rows = await call<{ id: string; name: string; scopes: Scope[]; created_at: string; last_used_at: string | null }[]>("oauth_connected", { p_user: userId, p_now: now.toISOString() });
  return rows.map((r) => ({ id: r.id, name: r.name, scopes: r.scopes, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
}

/** The owner disconnects one of their assistants: it has no access from this moment. */
export async function disconnect(userId: string, id: string, now: Date = new Date()): Promise<void> {
  const { error } = await adminClient().from("oauth_grants").update({ revoked_at: now.toISOString() }).eq("id", id).eq("user_id", userId).is("revoked_at", null);
  if (error) throw error;
}

// ---- What an assistant reads before it asks ----

export const metadataPath = (path: McpPath | "") => `/.well-known/oauth-protected-resource${path}`;

/** What an MCP address says about itself (RFC 9728): who gives out its tokens, and what for. */
export const resourceMetadata = (origin: string, path: McpPath) => ({
  resource: `${origin}${path}`,
  resource_name: "OpenStudy",
  authorization_servers: [origin],
  scopes_supported: [...SCOPES],
  bearer_methods_supported: ["header"],
  resource_policy_uri: `${origin}/privacy`,
  resource_tos_uri: `${origin}/terms`,
});

/** Where and how to ask (RFC 8414). */
export const serverMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/app/connect`,
  token_endpoint: `${origin}/api/oauth/token`,
  registration_endpoint: `${origin}/api/oauth/register`,
  revocation_endpoint: `${origin}/api/oauth/revoke`,
  // ChatGPT looks for the last one before it counts on renewing a connection.
  scopes_supported: [...SCOPES, RENEWABLE],
  response_types_supported: ["code"],
  response_modes_supported: ["query"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  revocation_endpoint_auth_methods_supported: ["none"],
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
});

/** A `WWW-Authenticate` challenge: where to sign in for this address, and which permissions to ask for. */
export function signInChallenge(origin: string, path: McpPath, problem?: { error: "invalid_token" | "insufficient_scope"; description: string }): string {
  const parts = [`resource_metadata="${origin}${metadataPath(path)}"`, `scope="${SCOPES.join(" ")}"`];
  if (problem) parts.push(`error="${problem.error}"`, `error_description="${problem.description}"`);
  return `Bearer ${parts.join(", ")}`;
}
