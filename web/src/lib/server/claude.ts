import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { getVercelOidcToken } from "@vercel/oidc";
import { worstCents, type Meter } from "./ai-cost";

export const MODEL = "claude-opus-5-5";
const GATEWAY_MODEL = "anthropic/claude-opus-5.5";

/**
 * Vercel AI Gateway (spec 13.2, 40): on when OPENSTUDY_AI_GATEWAY=1 and there is a gateway credential: an
 * AI Gateway API key, or on a Vercel deployment the project's OIDC token, which Vercel passes to each
 * function call in the `x-vercel-oidc-token` header (locally, `vercel env pull` writes VERCEL_OIDC_TOKEN).
 */
function gatewayOn(): boolean {
  if (process.env.OPENSTUDY_AI_GATEWAY !== "1") return false;
  return !!process.env.AI_GATEWAY_API_KEY || process.env.VERCEL === "1" || !!process.env.VERCEL_OIDC_TOKEN;
}

/** The gateway credential for this call. The OIDC token rotates, so it is read on every call, never kept. */
async function gatewayToken(): Promise<string> {
  return process.env.AI_GATEWAY_API_KEY || (await getVercelOidcToken());
}

export function aiEnabled(): boolean {
  return !!process.env.ANTHROPIC_API_KEY || gatewayOn();
}

export function noAi(): Response {
  return Response.json({ error: "no_ai" }, { status: 503 });
}

/** Model id plus server-side fallbacks, which only the direct API takes. */
export function modelParams() {
  return process.env.ANTHROPIC_API_KEY
    ? { model: MODEL, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
    : { model: GATEWAY_MODEL };
}

let client: Anthropic | null = null;
export async function aiClient(): Promise<Anthropic> {
  // No automatic retries (spec 30): an attempt whose answer was lost may still be billed, and each
  // action holds the cost of one attempt. A failed call falls back to the offline engine instead.
  // The OIDC token rotates, so a gateway client is made per call; a direct key client is reused.
  if (!process.env.ANTHROPIC_API_KEY) return new Anthropic({ apiKey: null, authToken: await gatewayToken(), baseURL: "https://ai-gateway.vercel.sh", maxRetries: 0 });
  if (!client) client = new Anthropic({ maxRetries: 0 });
  return client;
}

export class RefusalError extends Error {}

/** The output limit of a call that sets none. */
export const DEFAULT_MAX_TOKENS = 32000;

/**
 * The most one call with these options can cost, in cents (spec 30): everything it sends, including
 * the schema, its whole output limit, and a fallback model's attempt when the direct API's server-side
 * fallbacks are on.
 */
export function callWorstCents(opts: { system: string; user: string; schema: Record<string, unknown>; maxTokens?: number; images?: number }): number {
  return worstCents(opts.system + opts.user + JSON.stringify(opts.schema), opts.maxTokens ?? DEFAULT_MAX_TOKENS, opts.images ?? 0, !!process.env.ANTHROPIC_API_KEY);
}

/**
 * One structured-output call. Effort low, server-side fallbacks on refusal.
 * Returns the parsed JSON object matching `schema`.
 */
export async function structuredCall<T>(opts: { system: string; user: string; schema: Record<string, unknown>; maxTokens?: number; meter?: Meter }): Promise<T> {
  // A credential that can't be read fails before any model call, so nothing is billed or held as lost.
  const stream = (await aiClient()).beta.messages.stream({
    ...modelParams(),
    max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
    output_config: { effort: "low", format: { type: "json_schema", schema: opts.schema } },
    system: opts.system,
    messages: [{ role: "user", content: opts.user }],
  });
  const msg = await stream.finalMessage().catch((e: unknown) => {
    opts.meter?.lost();
    throw e;
  });
  opts.meter?.add(msg.usage);
  if (msg.stop_reason === "refusal") throw new RefusalError("refused");
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  return JSON.parse(text) as T;
}

/** Error response that tells the client to fall back to the offline engine. */
export function aiFailed(e: unknown): Response {
  if (e instanceof RefusalError) return Response.json({ error: "refusal" }, { status: 422 });
  if (e instanceof Anthropic.RateLimitError) return Response.json({ error: "rate_limited" }, { status: 429 });
  if (e instanceof Anthropic.AuthenticationError) return Response.json({ error: "no_ai" }, { status: 503 });
  if (e instanceof Anthropic.APIError) return Response.json({ error: "ai_error" }, { status: 502 });
  return Response.json({ error: "ai_error" }, { status: 500 });
}
