import { describe, expect, it } from "vitest";
import { centsUp, costCents, dailyCapCents, DEFAULT_DAILY_CENTS, meter, worstCents } from "./ai-cost";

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

  it("holds the most a call can cost: all its output, a token per byte of input, the framing and any fallback", () => {
    // 2,000 bytes + 2,000 framing tokens at $4 per million = 1.6 cents; 8,000 out at $20 per million = 16 cents.
    expect(worstCents("a".repeat(2_000), 8_000)).toBeCloseTo(17.6, 6);
    // Bytes, not characters: 1,000 Chinese characters are 3,000 bytes.
    expect(worstCents("学".repeat(1_000), 0)).toBeCloseTo(2, 6);
    // An image adds 10,000 tokens.
    expect(worstCents("", 0, 1)).toBeCloseTo(4.8, 6);
    // With fallbacks on, a second attempt at the fallback model's prices ($5 and $25 per million).
    expect(worstCents("", 1_000, 0, true)).toBeCloseTo(2.8 + 3.5, 6);
    // Never below what the same call really costs at its limits.
    expect(worstCents("a".repeat(4_000), 1_000)).toBeGreaterThan(costCents({ input_tokens: 4_000, output_tokens: 1_000 }));
  });

  it("prices every attempt of a call that fell back, each at its model's prices", () => {
    const usage = {
      input_tokens: 10_000,
      output_tokens: 2_000,
      iterations: [
        { type: "message", model: "claude-opus-5-5", input_tokens: 10_000, output_tokens: 0 },
        { type: "fallback_message", model: "claude-opus-5", input_tokens: 10_000, output_tokens: 2_000 },
      ],
    };
    // 4 cents for the refused attempt, then 5 + 5 cents for the fallback.
    expect(costCents(usage)).toBeCloseTo(14, 6);
  });

  it("rounds cents up to 4 places, so nothing is recorded as less than it cost", () => {
    expect(centsUp(8)).toBe(8);
    expect(centsUp(0.1 + 0.2)).toBe(0.3);
    expect(centsUp(0.00012345)).toBe(0.0002);
    const m = meter();
    m.add({ cache_read_input_tokens: 1 });
    expect(m.cents()).toBe(0.0001);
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
