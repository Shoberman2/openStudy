import "server-only";
// Which assistant asks to connect (spec 54.5), and where a code for it may go. An assistant either
// publishes its details at an https address and uses that address as its id (a client ID metadata
// document: ChatGPT, Claude), or registers here and gets an id. Everything it says about itself is only
// its word, so the consent page always shows the address it returns to.
import { randomBytes } from "node:crypto";
import { adminClient } from "./billing";
import { fetchDocument, isDocumentAddress } from "./public-fetch";

export type Client = { id: string; name: string; redirects: string[] };

const NAME_MAX = 60;
const REDIRECTS_MAX = 20;
/** Registrations nobody has connected with yet, for the whole site in an hour. */
const HOUR_MAX = 100;
/** Registrations from one address in ten minutes, as far as this instance of the server saw. */
const ADDRESS_MAX = 10;
const ADDRESS_MS = 10 * 60_000;
/** An assistant's published details are read again after this long, or sooner when its server says so. */
const KEEP_MS = 5 * 60_000;
const KEEP_MAX = 200;

// This computer, for assistants that run on it and listen on a port for the answer.
const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?=[/?]|$)/;
const withoutPort = (address: string) => address.replace(LOOPBACK, (start) => start.replace(/:\d+$/, ""));

/** An address a code may be sent to: https, or http to an app on the learner's own computer. */
export function isRedirect(address: string): boolean {
  if (address.length > 2000 || /[\s\\#\u0000-\u001f\u007f]/.test(address) || !URL.canParse(address)) return false;
  const u = new URL(address);
  if (u.username || u.password) return false;
  return address.startsWith("https://") || LOOPBACK.test(address);
}

/** Whether an address is one the assistant named: letter for letter, except for the port on this computer. */
export const allowsRedirect = (client: Pick<Client, "redirects">, address: string): boolean =>
  isRedirect(address) && client.redirects.some((r) => r === address || (LOOPBACK.test(r) && LOOPBACK.test(address) && withoutPort(r) === withoutPort(address)));

/** Whether an address leads to an app on the learner's own computer. */
export const isLoopback = (address: string): boolean => LOOPBACK.test(address);

/** A name to show: one line, without characters that hide or reorder text. */
export function cleanName(name: unknown): string {
  if (typeof name !== "string") return "";
  const plain = name.slice(0, 1000).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  const letters = [...plain];
  return letters.length > NAME_MAX ? `${letters.slice(0, NAME_MAX - 1).join("").trim()}…` : plain;
}

const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null);
/** A list that is left out allows it. */
const lists = (v: unknown, word: string) => v === undefined || !!strings(v)?.includes(word);

/** What both kinds of assistant say about themselves: a name, and addresses a code can go to. */
function details(d: Record<string, unknown>): { name: string; redirects: string[] } | null {
  // Addresses of another kind (an app's own link type) are left out: the MCP spec allows https and this computer only.
  const redirects = [...new Set(strings(d.redirect_uris) ?? [])].filter(isRedirect);
  if (!redirects.length || redirects.length > REDIRECTS_MAX) return null;
  return { name: cleanName(d.client_name) || new URL(redirects[0]).hostname.slice(0, NAME_MAX), redirects };
}

/** The assistant a published document describes, or null when it is not one this server can connect. */
export function readClientDocument(id: string, json: unknown): Client | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const d = json as Record<string, unknown>;
  // The document must say it is the one at this address; a public one can hold no secret.
  if (d.client_id !== id || "client_secret" in d) return null;
  // Codes are exchanged with PKCE and no other proof of who asks, so "none" must be a way it works.
  const methods = strings(d.token_endpoint_auth_methods_supported) ?? (d.token_endpoint_auth_method === undefined ? ["none"] : [d.token_endpoint_auth_method]);
  if (!methods.includes("none") || !lists(d.grant_types, "authorization_code") || !lists(d.response_types, "code")) return null;
  const found = details(d);
  return found && { id, ...found };
}

const kept = new Map<string, { client: Client; until: number }>();

/**
 * The assistant behind an id: `unknown` when there is none this server can connect, `unreachable` when its
 * details could not be read just now.
 */
export async function findClient(id: string, now: number = Date.now()): Promise<Client | "unknown" | "unreachable"> {
  if (id.startsWith("https://")) {
    if (!isDocumentAddress(id)) return "unknown";
    const known = kept.get(id);
    if (known && known.until > now) return known.client;
    kept.delete(id);
    const doc = await fetchDocument(id);
    if (doc === "gone") return "unreachable";
    const client = doc === "bad" ? null : readClientDocument(id, doc.json);
    if (!client || doc === "bad") return "unknown";
    if (kept.size >= KEEP_MAX) kept.clear();
    kept.set(id, { client, until: now + Math.min((doc.maxAge ?? 60) * 1000, KEEP_MS) });
    return client;
  }
  if (!/^client_[A-Za-z0-9_-]{32}$/.test(id)) return "unknown";
  const { data, error } = await adminClient().from("oauth_clients").select("client_id,name,redirect_uris").eq("client_id", id).maybeSingle();
  if (error) throw error;
  if (!data) return "unknown";
  const row = data as { client_id: string; name: string; redirect_uris: string[] };
  return { id: row.client_id, name: row.name, redirects: row.redirect_uris };
}

export type Registered = { client: Client } | { error: "invalid_client_metadata" | "invalid_redirect_uri" | "too_many"; description: string };

const tries = new Map<string, number[]>();
/** Whether this address registered too often just now; counts this try. */
function tooOften(address: string, now: number): boolean {
  const recent = (tries.get(address) ?? []).filter((t) => now - t < ADDRESS_MS);
  if (recent.length >= ADDRESS_MAX) return true;
  if (tries.size >= 5000) tries.clear();
  tries.set(address, [...recent, now]);
  return false;
}

/** Registers an assistant that cannot publish its details (RFC 7591). `from` is the address it called from. */
export async function registerClient(body: unknown, from: string, now: Date = new Date()): Promise<Registered> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "invalid_client_metadata", description: "Send the client's details as a JSON object" };
  const d = body as Record<string, unknown>;
  if (!lists(d.grant_types, "authorization_code") || !lists(d.response_types, "code"))
    return { error: "invalid_client_metadata", description: "Only the authorization code flow is supported" };
  const found = details(d);
  if (!found) return { error: "invalid_redirect_uri", description: "redirect_uris needs 1 to 20 https addresses, or http on localhost" };
  if (tooOften(from, now.getTime())) return { error: "too_many", description: "Too many registrations. Try again in a few minutes" };
  const id = `client_${randomBytes(24).toString("base64url")}`;
  const { data, error } = await adminClient().rpc("oauth_register", { p_client: id, p_name: found.name, p_redirects: found.redirects, p_hour_max: HOUR_MAX, p_now: now.toISOString() });
  if (error) throw error;
  if (data !== true) return { error: "too_many", description: "Too many registrations. Try again in an hour" };
  return { client: { id, ...found } };
}
