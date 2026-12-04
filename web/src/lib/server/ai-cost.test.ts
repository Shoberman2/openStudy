import { describe, expect, it } from "vitest";
import { costCents, dailyCapCents, DEFAULT_DAILY_CENTS, IMAGE_TOKENS, meter, worstCents } from "./ai-cost";

describe("AI cost (spec 30)", () => {
  it("prices a call from its token counts at Claude Opus 5.5 rates", () => {
    // 10,000 in at $4 per million = 4 cents; 2,000 out at $20 per million = 4 cents.
    expect(costCents({ input_tokens: 10_000, output_tokens: 2_000 })).toBeCloseTo(8, 6);
    // Cache writes cost 1.25x input, cache reads 0.1x.
    expect(costCents({ input_tokens: 0, cache_creation_input_tokens: 10_000, cache_read_input_tokens: 100_000, output_tokens: 0 })).toBeCloseTo(9, 6);
    expect(costCents(undefined)).toBe(0);
    expect(costCents({ input_tokens: null, output_tokens: null })).toBe(0);
  });

  it("adds up every call one action makes", () => {
    const m = meter();
    m.add({ input_tokens: 10_000, output_tokens: 2_000 });
    m.add({ input_tokens: 5_000, output_tokens: 1_000 });
    m.add(undefined);
    expect(m.cents()).toBeCloseTo(12, 4);
  });

  it("marks an action whose cost is not fully known", () => {
    const m = meter();
    m.add({ input_tokens: 10_000, output_tokens: 2_000 });
    expect(m.complete()).toBe(true);
    m.lost();
    expect(m.complete()).toBe(false);
    expect(m.cents()).toBeCloseTo(8, 4);
  });

  it("holds the most a call can cost: all its output, and more input tokens than the text has", () => {
    // 2,000 bytes of English at 1 token per 2 bytes = 1,000 tokens = 0.4 cents; 8,000 out = 16 cents.
    expect(worstCents("a".repeat(2_000), 8_000)).toBeCloseTo(16.4, 6);
    // Bytes, not characters: 1,000 Chinese characters are 3,000 bytes, so 1,500 tokens.
    expect(worstCents("学".repeat(1_000), 0)).toBeCloseTo(0.6, 6);
    // Each image adds its allowance.
    expect(worstCents("", 0, 1)).toBeCloseTo((IMAGE_TOKENS * 4) / 10_000, 6);
    // The hold is never below what the same call really costs at its limits.
    expect(worstCents("a".repeat(4_000), 1_000)).toBeGreaterThan(costCents({ input_tokens: 1_000, output_tokens: 1_000 }));
  });

  it("reads the site's daily stop from the environment, in cents", () => {
    expect(dailyCapCents(undefined)).toBe(DEFAULT_DAILY_CENTS);
    expect(dailyCapCents("")).toBe(DEFAULT_DAILY_CENTS);
    expect(dailyCapCents("300")).toBe(300);
    expect(dailyCapCents("0")).toBe(0);
    expect(dailyCapCents("-5")).toBe(DEFAULT_DAILY_CENTS);
    expect(dailyCapCents("ten dollars")).toBe(DEFAULT_DAILY_CENTS);
  });
});
