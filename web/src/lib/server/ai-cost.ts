// What AI actions cost (spec 30). Pure, so it can be tested without the server.

/** Claude Opus 5.5 list prices, in US dollars per million tokens (cache writes 1.25x input, reads 0.1x, more than they cost). */
export const INPUT_PER_M = 4;
export const OUTPUT_PER_M = 20;
/** A fallback model's attempt (Claude Opus 5 or Claude Opus 4.8, after a refusal): their list prices. */
export const FALLBACK_INPUT_PER_M = 5;
export const FALLBACK_OUTPUT_PER_M = 25;

/** Each signed-in account's AI actions per day (UTC). */
export const AI_ACTIONS_PER_DAY = 40;
/** And its AI spending per day (UTC), in cents: one large build can make many model calls. */
export const ACCOUNT_CENTS_PER_DAY = 200;
/** The site's AI spending stop per day (UTC), in cents, unless OPENSTUDY_AI_DAILY_CENTS sets another. */
export const DEFAULT_DAILY_CENTS = 1000;

type Tokens = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};
/** A call's usage. With server-side fallbacks, `iterations` has every attempt and the top level only the last. */
export type TokenUsage = Tokens & { iterations?: (Tokens & { type?: string; model?: string | null })[] | null };

const isOpus55 = (model: string | null | undefined) => !model || /opus-5[-.]5/.test(model);

function priced(u: Tokens, inPerM: number, outPerM: number): number {
  const input = (u.input_tokens ?? 0) + 1.25 * (u.cache_creation_input_tokens ?? 0) + 0.1 * (u.cache_read_input_tokens ?? 0);
  return ((input * inPerM + (u.output_tokens ?? 0) * outPerM) / 1_000_000) * 100;
}

/** The cost of one model call in cents, from its token counts: every attempt, each at its model's prices. */
export function costCents(u: TokenUsage | null | undefined): number {
  if (!u) return 0;
  if (!u.iterations?.length) return priced(u, INPUT_PER_M, OUTPUT_PER_M);
  return u.iterations.reduce(
    (sum, it) => sum + (isOpus55(it.model) ? priced(it, INPUT_PER_M, OUTPUT_PER_M) : priced(it, FALLBACK_INPUT_PER_M, FALLBACK_OUTPUT_PER_M)),
    0,
  );
}

/** Tokens counted for one image: about twice the most Claude uses for the largest image it reads (about 4,800). */
export const IMAGE_TOKENS = 10_000;
/** Tokens counted for what the API adds around a request (message framing, the structured output instructions). */
export const FRAMING_TOKENS = 2_000;

/** Cents rounded up to the 4 decimal places the database keeps, so nothing is recorded as less than it cost. */
export const centsUp = (cents: number) => Math.ceil(Math.round(cents * 1e8) / 1e4) / 1e4;

/**
 * The most one model call can cost, in cents, held while it runs (spec 30): all of `maxTokens` as output,
 * and as input one token per byte of UTF-8 of everything sent (a token is never less than a byte), the
 * framing and any images. With `fallback`, a refused call can run again on a fallback model, so that
 * attempt is added at its prices.
 */
export function worstCents(input: string, maxTokens: number, images = 0, fallback = false): number {
  const tokens = new TextEncoder().encode(input).length + FRAMING_TOKENS + images * IMAGE_TOKENS;
  const attempt = (inPerM: number, outPerM: number) => ((tokens * inPerM + maxTokens * outPerM) / 1_000_000) * 100;
  return attempt(INPUT_PER_M, OUTPUT_PER_M) + (fallback ? attempt(FALLBACK_INPUT_PER_M, FALLBACK_OUTPUT_PER_M) : 0);
}

/**
 * Adds up the calls one action makes (a large build makes several). `lost()` marks a call that failed
 * without reporting its tokens, so its cost is unknown.
 */
export type Meter = { add(u: TokenUsage | null | undefined): void; lost(): void; cents(): number; complete(): boolean };
export function meter(): Meter {
  let total = 0;
  let lost = false;
  return {
    add: (u) => void (total += costCents(u)),
    lost: () => void (lost = true),
    cents: () => centsUp(total),
    complete: () => !lost,
  };
}

/** The daily stop in cents from the environment: a number of cents, 0 or more, else the default. */
export function dailyCapCents(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_DAILY_CENTS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CENTS;
}
