"use client";

// Supabase Auth on the web and the account's entitlement (spec 11.4, 11.5, 12.1). Sign in is by
// email and password, with no emails to wait for. Whether Plus is for sale is a separate server
// switch (spec 24); with it off, accounts work and everything is free.
import type { SupabaseClient } from "@supabase/supabase-js";
import { offlineEntitlement, type CachedEntitlement } from "@/engine/billing";
import type { Entitlement } from "@/engine/profile";
import { isRejected } from "./rejected";

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const CACHE_KEY = "openstudy.entitlement";

export const authConfigured = (): boolean => !!(URL_ && KEY);

// Loaded on first use: the Supabase client is the largest script in the app, and most screens
// only need it once someone has an account.
let client: Promise<SupabaseClient> | null = null;
export async function supabase(): Promise<SupabaseClient | null> {
  if (!authConfigured()) return null;
  client ??= import("@supabase/ssr").then(({ createBrowserClient }) => createBrowserClient(URL_!, KEY!));
  return client;
}

export type Me = { userId: string; email?: string; entitlement: Entitlement };
export type MeResult = { kind: "off" } | { kind: "signed-out" } | { kind: "me"; me: Me; offline?: boolean };

export async function accessToken(): Promise<string | null> {
  const sb = await supabase();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.access_token ?? null;
}

function readCache(): CachedEntitlement | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as CachedEntitlement) : null;
  } catch {
    return null;
  }
}

function writeCache(c: CachedEntitlement | null) {
  try {
    if (c) localStorage.setItem(CACHE_KEY, JSON.stringify(c));
    else localStorage.removeItem(CACHE_KEY);
  } catch {
    /* storage unavailable: the next load asks the server again */
  }
}

export type ServerConfig = {
  /** Accounts are up on the server. */
  accounts: boolean;
  /** OpenStudy Plus is for sale (spec 24); off means everything is free. */
  payments: boolean;
};
const PAYMENTS_KEY = "openstudy.payments";
type Payments = { p: boolean; at: number };
/** Of two answers, the one asked later; asked at the same moment (two tabs), the free one (spec 24). */
const newer = (a: Payments, b: Payments): Payments => (b.at > a.at || (b.at === a.at && !b.p) ? b : a);
// This tab's newest answer, kept here too so it holds when storage is unavailable (-1: none yet).
let known: Payments = { p: false, at: -1 };
/** The newest payments answer this device saw (any tab), with when it was asked. */
function readPayments(): Payments {
  try {
    const raw = localStorage.getItem(PAYMENTS_KEY);
    if (!raw) return known;
    // "1": written before answers carried their time.
    if (raw === "1") return newer({ p: true, at: 0 }, known);
    const v = JSON.parse(raw) as { p?: unknown; at?: unknown };
    return newer({ p: v.p === true, at: typeof v.at === "number" ? v.at : 0 }, known);
  } catch {
    return known;
  }
}
/** Keeps an answer only if it is newer than every answer seen so far, so an older one never replaces it. */
function recordPayments(a: Payments) {
  known = newer(known, a);
  try {
    if (newer(readPayments(), a) === a) localStorage.setItem(PAYMENTS_KEY, JSON.stringify(a));
  } catch {
    /* storage unavailable: this tab still keeps it */
  }
}
let lastAsked = 0;
/** When a question is asked: later than any this tab asked before, even within one millisecond. */
const askTime = () => (lastAsked = Math.max(Date.now(), lastAsked + 1));

/** Reads `/api/config` (spec 24): `accounts` turns accounts on; `billing` alone (older servers) means both. */
export function readConfig(c: { billing?: boolean; accounts?: boolean }): ServerConfig {
  return { accounts: c.accounts === true || c.billing === true, payments: c.billing === true };
}

/**
 * One answer from /api/config, recorded with when it was asked; null when the request failed. A failed
 * request is recorded as free (spec 24): it is newer than any answer asked before it, in every tab.
 */
async function askConfig(at: number): Promise<ServerConfig | null> {
  try {
    // A stalled request counts as failed (free) after a few seconds, so a free action never waits on it.
    const r = await fetch("/api/config", { cache: "no-store", signal: AbortSignal.timeout(CONFIG_TIMEOUT) });
    if (r.ok) {
      const cfg = readConfig((await r.json()) as { billing?: boolean; accounts?: boolean });
      recordPayments({ p: cfg.payments, at });
      return cfg;
    }
  } catch {
    /* offline or unreachable: free, below */
  }
  recordPayments({ p: false, at });
  return null;
}

let configCheck: Promise<{ cfg: ServerConfig | null; at: number }> | null = null;
let configAt = 0;
/** How long an answer is used before /api/config is asked again (spec 24), as on iOS. */
export const CONFIG_MAX_AGE = 5 * 60_000;
/** How long /api/config is waited for before the request counts as failed (spec 24). */
export const CONFIG_TIMEOUT = 5_000;
/**
 * Asks /api/config, again once the last answer is older than `maxAge` (pass 0 to ask now), so a tab
 * left open sees Plus go off or on sale. Only a definite answer turns accounts off; if the request
 * itself fails (the visitor is offline) accounts stay on, the cached entitlement applies, and the
 * last known payments setting is used (free when never seen).
 */
export function serverConfig(maxAge = CONFIG_MAX_AGE): Promise<ServerConfig> {
  return configAnswer(maxAge).then(({ cfg }) => cfg ?? { accounts: true, payments: readPayments().p });
}

function configAnswer(maxAge: number) {
  if (configCheck && maxAge > 0 && Date.now() - configAt < maxAge) return configCheck;
  configAt = Date.now();
  const at = askTime();
  configCheck = askConfig(at).then((cfg) => ({ cfg, at }));
  return configCheck;
}

/**
 * Whether Plus is for sale, asked now (spec 24): true only when the server answers that it is and no
 * newer answer (this tab or another) says it is free. A request that fails counts as free, so nothing
 * locks and no offer shows on an old answer.
 */
export async function forSaleAnswer(): Promise<boolean> {
  const { cfg } = await configAnswer(0);
  if (!cfg?.accounts || !cfg.payments) return false;
  // This answer is recorded by now: the newest one is it, or a later one that has the last word.
  return readPayments().p;
}

export const accountsUp = (): Promise<boolean> => serverConfig().then((c) => c.accounts);

/**
 * The signed-in account and its entitlement, using the cached state when the server is unreachable.
 * `renewed`: the token that a session was just renewed to because of a 401. If that one is refused too, it is over.
 */
export async function fetchMe(renewed?: string): Promise<MeResult> {
  if (!authConfigured()) return { kind: "off" };
  // The server says whether accounts are actually up (a paused database means they are off).
  if (!(await accountsUp())) return { kind: "off" };
  const sb = (await supabase())!;
  const { data } = await sb.auth.getSession();
  const session = data.session;
  if (!session) return { kind: "signed-out" };
  try {
    const r = await fetch("/api/me", { headers: { Authorization: `Bearer ${session.access_token}` }, cache: "no-store" });
    if (r.status === 503) return { kind: "off" };
    if (r.status === 401) {
      // Only if that session is still the one signed in: a late answer must neither renew nor sign out someone
      // who signed in since (their own check follows).
      const replaced = async () => {
        const { data: now } = await sb.auth.getSession();
        return !!now.session && now.session.access_token !== session.access_token;
      };
      if (await replaced()) return fetchMe();
      if (session.access_token !== renewed) {
        // The token may only have run out: a clock that is behind keeps it in use here. Supabase has the last
        // word on the session, when it renews it.
        const { data: fresh, error } = await sb.auth.refreshSession();
        if (fresh.session) return fetchMe(fresh.session.access_token);
        if (error && !isRejected(error)) throw error;
        if (await replaced()) return fetchMe();
      }
      await sb.auth.signOut();
      writeCache(null);
      return { kind: "signed-out" };
    }
    if (!r.ok) throw new Error(String(r.status));
    const body = (await r.json()) as { user: { id: string; email?: string }; entitlement: Entitlement };
    // Signed out or someone else signed in meanwhile: the check for whoever is signed in now answers.
    const { data: still } = await sb.auth.getSession();
    if (still.session?.access_token !== session.access_token) return fetchMe();
    writeCache({ entitlement: body.entitlement, userId: body.user.id, fetchedAt: new Date().toISOString() });
    return { kind: "me", me: { userId: body.user.id, email: body.user.email, entitlement: body.entitlement } };
  } catch {
    // Signed out or someone else signed in meanwhile: the check for whoever is signed in now answers.
    const { data: now } = await sb.auth.getSession();
    if (now.session?.access_token !== session.access_token) return fetchMe();
    const cached = offlineEntitlement(readCache(), session.user.id);
    return {
      kind: "me",
      offline: true,
      me: { userId: session.user.id, email: session.user.email, entitlement: cached ?? { active: false, status: "none" } },
    };
  }
}

export type AuthMode = "create" | "signin";

/** Creates an account or signs in. Returns an error message, or null when signed in. */
export async function passwordAuth(mode: AuthMode, email: string, password: string): Promise<string | null> {
  const sb = await supabase();
  if (!sb) return "Accounts are not set up on this server yet.";
  if (mode === "create" && password.length < 8) return "Use at least 8 characters.";
  try {
    if (mode === "create") {
      const { data, error } = await sb.auth.signUp({ email: email.trim(), password });
      if (error) return /already|registered|exists/i.test(error.message) ? "That email already has an account. Sign in instead." : authError(error);
      // With email confirmation off Supabase returns a session; an existing address comes back without identities.
      if (!data.session || data.user?.identities?.length === 0) return "That email already has an account. Sign in instead.";
      void welcome(data.session.access_token);
      return null;
    }
    const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
    return error ? authError(error) : null;
  } catch {
    return "Could not reach OpenStudy. Check your connection.";
  }
}

function authError(error: { status?: number; message: string }): string {
  if (/password/i.test(error.message) && /characters|short|weak/i.test(error.message)) return "Use at least 8 characters.";
  if (error.status === 429) return "Too many tries. Wait a minute and try again.";
  if (!error.status || error.status >= 500) return "Could not reach OpenStudy. Check your connection.";
  return "Wrong email or password.";
}

async function welcome(token: string) {
  const { installId } = await import("./events");
  await fetch("/api/welcome", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ installId: installId(), platform: "web" }),
  }).catch(() => undefined);
}

/** "sent", "off" when email is not set up on the server, or "failed". */
export async function requestPasswordReset(email: string): Promise<"sent" | "off" | "failed"> {
  try {
    const r = await fetch("/api/auth/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: email.trim() }) });
    return r.ok ? "sent" : r.status === 503 ? "off" : "failed";
  } catch {
    return "failed";
  }
}

/** Finishes a reset link: signs in with its token, then sets the new password. */
export async function setNewPassword(tokenHash: string, password: string): Promise<string | null> {
  const sb = await supabase();
  if (!sb) return "Accounts are not set up on this server yet.";
  if (password.length < 8) return "Use at least 8 characters.";
  const { error } = await sb.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
  if (error) return "That link did not work. Ask for a new one.";
  const r = await sb.auth.updateUser({ password });
  return r.error ? "Could not save the new password. Try again." : null;
}

export async function signOut(): Promise<void> {
  writeCache(null);
  await (await supabase())?.auth.signOut();
}

async function authedPost(path: string, method = "POST", body?: unknown): Promise<Response | null> {
  const token = await accessToken();
  if (!token) return null;
  return fetch(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export type StartResult = { url: string } | { error: "signed-out" | "apple_subscriber" | "already_subscribed" | "comp" | "off" | "failed" };

/** Starts Stripe Checkout (7 days free, then $10 a month). */
export async function startCheckout(): Promise<StartResult> {
  const r = await authedPost("/api/stripe/checkout");
  if (!r) return { error: "signed-out" };
  if (r.status === 503) return { error: "off" };
  const body = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
  if (r.ok && body.url) return { url: body.url };
  if (body.error === "apple_subscriber" || body.error === "already_subscribed" || body.error === "comp") return { error: body.error };
  return { error: "failed" };
}

export async function billingPortal(): Promise<string | null> {
  const r = await authedPost("/api/stripe/portal");
  if (!r?.ok) return null;
  return ((await r.json()) as { url?: string }).url ?? null;
}

export async function deleteAccount(): Promise<boolean> {
  const r = await authedPost("/api/me", "DELETE");
  if (!r?.ok) return false;
  await signOut();
  return true;
}

/** The account's assistant key (spec 43): when it was made and last used, never the key itself. */
export type AssistantKey = {
  createdAt: string;
  lastUsedAt: string | null;
  /** Its owner lets it read their pages and write lessons (spec 54.4). */
  canStudy: boolean;
};

/** Whether the account has an assistant key; "failed" when the server could not say. */
export async function assistantKeyInfo(): Promise<AssistantKey | null | "failed"> {
  const r = await authedPost("/api/remember/key", "GET");
  if (!r?.ok) return "failed";
  return ((await r.json().catch(() => ({}))) as { key?: AssistantKey | null }).key ?? null;
}

/** Makes a new assistant key (the old one stops working) and returns it: the only time it is seen. */
export async function makeAssistantKey(): Promise<string | null> {
  const r = await authedPost("/api/remember/key");
  if (!r?.ok) return null;
  return ((await r.json().catch(() => ({}))) as { key?: string }).key ?? null;
}

/** Removes the assistant key: assistants using it can no longer save. */
export async function removeAssistantKey(): Promise<boolean> {
  return !!(await authedPost("/api/remember/key", "DELETE"))?.ok;
}

/** Lets the assistant key read the account's pages and write lessons, or stops it (spec 54.4). */
export async function letKeyStudy(on: boolean): Promise<boolean> {
  const r = await authedPost("/api/remember/key", "PATCH", { canStudy: on }).catch(() => null);
  return !!r?.ok;
}

/** An assistant this account connected by signing in (spec 54.5). */
export type ConnectedAssistant = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

/** The connected assistants; "failed" when the server could not say. */
export async function connectedAssistants(): Promise<ConnectedAssistant[] | "failed"> {
  const r = await authedPost("/api/oauth/connected", "GET").catch(() => null);
  if (!r?.ok) return "failed";
  return ((await r.json().catch(() => ({}))) as { assistants?: ConnectedAssistant[] }).assistants ?? "failed";
}

/** Disconnects one: it has no access from this moment. */
export async function disconnectAssistant(id: string): Promise<boolean> {
  const r = await authedPost(`/api/oauth/connected?id=${encodeURIComponent(id)}`, "DELETE").catch(() => null);
  return !!r?.ok;
}

/** What an assistant may be allowed (spec 54.5): saving facts, and reading pages and writing lessons. */
export type Permission = "facts" | "study";
/** An assistant that asks to be connected, and what it asks for. */
export type ConnectionAsk = {
  name: string;
  /** Where the browser goes with the answer. */
  returnsTo: string;
  /** That is an app on this computer. */
  thisComputer: boolean;
  scopes: Permission[];
};
/** What the consent page does next: ask the owner, go to an address, sign in first, or say why it cannot. */
export type ConnectionStep = { ask: ConnectionAsk } | { to: string } | { signedOut: true } | { cannot: "unknown" | "unreachable" | "off" | "failed" };

async function connectionStep(send: () => Promise<Response | null>): Promise<ConnectionStep> {
  if (!authConfigured()) return { cannot: "off" };
  try {
    const r = await send();
    if (!r || r.status === 401) return { signedOut: true };
    if (r.status === 503) return { cannot: "off" };
    const body = (await r.json()) as Partial<ConnectionAsk> & { to?: string; refused?: "unknown" | "unreachable" };
    if (body.to) return { to: body.to };
    if (body.refused) return { cannot: body.refused };
    return r.ok && body.name && body.returnsTo && body.scopes ? { ask: { name: body.name, returnsTo: body.returnsTo, thisComputer: !!body.thisComputer, scopes: body.scopes } } : { cannot: "failed" };
  } catch {
    return { cannot: "failed" };
  }
}

/** Reads what an assistant asks for: `request` is the query its owner's browser was sent here with. */
export const askConnection = (request: string): Promise<ConnectionStep> => connectionStep(() => authedPost(`/api/oauth/authorize?${request}`, "GET"));

/** Sends the owner's answer: what they left on, nothing for "Not now". */
export const answerConnection = (request: string, allow: Permission[]): Promise<ConnectionStep> => connectionStep(() => authedPost("/api/oauth/authorize", "POST", { request, allow }));
