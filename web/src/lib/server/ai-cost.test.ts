import { describe, expect, it } from "vitest";
import { costCents, dailyCapCents, DEFAULT_DAILY_CENTS, meter } from "./ai-cost";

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

  it("reads the site's daily stop from the environment, in cents", () => {
    expect(dailyCapCents(undefined)).toBe(DEFAULT_DAILY_CENTS);
    expect(dailyCapCents("")).toBe(DEFAULT_DAILY_CENTS);
    expect(dailyCapCents("300")).toBe(300);
    expect(dailyCapCents("0")).toBe(0);
    expect(dailyCapCents("-5")).toBe(DEFAULT_DAILY_CENTS);
    expect(dailyCapCents("ten dollars")).toBe(DEFAULT_DAILY_CENTS);
  });
});
