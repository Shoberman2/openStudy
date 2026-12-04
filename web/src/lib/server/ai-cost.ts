// What AI actions cost (spec 30). Pure, so it can be tested without the server.

/** Claude Opus 5.5 list prices, in US dollars per million tokens (cache writes 1.25x input, reads 0.1x). */
export const INPUT_PER_M = 4;
export const OUTPUT_PER_M = 20;

/** Each signed-in account's AI actions per day (UTC). */
export const AI_ACTIONS_PER_DAY = 40;
/** And its AI spending per day (UTC), in cents: one large build can make many model calls. */
export const ACCOUNT_CENTS_PER_DAY = 200;
/** The site's AI spending stop per day (UTC), in cents, unless OPENSTUDY_AI_DAILY_CENTS sets another. */
export const DEFAULT_DAILY_CENTS = 1000;

export type TokenUsage = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};

/** The cost of one model call in cents, from its token counts. */
export function costCents(u: TokenUsage | null | undefined): number {
  if (!u) return 0;
  const input = (u.input_tokens ?? 0) + 1.25 * (u.cache_creation_input_tokens ?? 0) + 0.1 * (u.cache_read_input_tokens ?? 0);
  return ((input * INPUT_PER_M + (u.output_tokens ?? 0) * OUTPUT_PER_M) / 1_000_000) * 100;
}

/** Tokens counted for one image: about twice the most Claude uses for the largest image it reads (about 4,800). */
export const IMAGE_TOKENS = 10_000;

/**
 * The most one model call can cost, in cents, held while it runs (spec 30): all of `maxTokens` as output,
 * and its input at one token per 2 bytes of UTF-8 (more tokens than real text has), plus any images.
 */
export function worstCents(input: string, maxTokens: number, images = 0): number {
  const tokens = Math.ceil(new TextEncoder().encode(input).length / 2) + images * IMAGE_TOKENS;
  return ((tokens * INPUT_PER_M + maxTokens * OUTPUT_PER_M) / 1_000_000) * 100;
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
    cents: () => Math.round(total * 10_000) / 10_000,
    complete: () => !lost,
  };
}

/** The daily stop in cents from the environment: a number of cents, 0 or more, else the default. */
export function dailyCapCents(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_DAILY_CENTS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CENTS;
}
