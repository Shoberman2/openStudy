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

/** Adds up the calls one action makes (a large build makes several). */
export type Meter = { add(u: TokenUsage | null | undefined): void; cents(): number };
export function meter(): Meter {
  let total = 0;
  return {
    add: (u) => void (total += costCents(u)),
    cents: () => Math.round(total * 10_000) / 10_000,
  };
}

/** The daily stop in cents from the environment: a number of cents, 0 or more, else the default. */
export function dailyCapCents(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_DAILY_CENTS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CENTS;
}
