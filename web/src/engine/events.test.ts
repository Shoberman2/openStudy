import { describe, expect, it } from "vitest";
import { cleanEvents, cleanProps } from "./events";

describe("usage data from the iPhone (spec 33)", () => {
  it("keeps a celebration's kind and milestone, and nothing else about it", () => {
    expect(cleanProps({ celebration: "streak", streak: 7 })).toEqual({ celebration: "streak", streak: 7 });
    expect(cleanProps({ celebration: "topic" })).toEqual({ celebration: "topic" });
    expect(cleanProps({ celebration: "Queues and stacks", streak: "7" })).toEqual({});
    expect(cleanProps({ celebration: 3 })).toEqual({});
    expect(cleanProps({ celebration: "streak", streak: true })).toEqual({ celebration: "streak" });
    expect(cleanProps({ streak: Number.NaN })).toEqual({});
    // Keys that may be flags still keep them.
    expect(cleanProps({ ok: true, smart: false, streak: 30 })).toEqual({ ok: true, smart: false, streak: 30 });
  });

  it("keeps how an iPhone proof attempt was asked and checked, and nothing else about it", () => {
    const props = { mode: "term-type", due: "due", assisted: false, verdict: "close", exposed_days: 9, card: "c1", answer: "mitochondria" };
    expect(cleanProps(props)).toEqual({ mode: "term-type", due: "due", assisted: false, verdict: "close", exposed_days: 9 });
    expect(cleanProps({ mode: "Typed the term", due: "tomorrow", verdict: "right", exposed_days: "9" })).toEqual({});
    expect(cleanProps({ mode: "mc", due: 3, verdict: true, exposed_days: Number.POSITIVE_INFINITY, assisted: "no" })).toEqual({});
    expect(cleanProps({ assisted: 7 })).toEqual({});
    const [e] = cleanEvents([{ t: "2026-12-04T12:00:00.000Z", name: "proof_attempted", props: { ...props, assisted: true } }], new Date("2026-12-04T13:00:00Z"));
    expect(e.props).toEqual({ mode: "term-type", due: "due", assisted: true, verdict: "close", exposed_days: 9 });
  });

  it("keeps the streak a finished drill reached", () => {
    const [e] = cleanEvents([{ t: "2026-12-04T12:00:00.000Z", name: "session_done", props: { accuracy: 0.9, seconds: 154, xp: 1, streak: 6, lessonId: "l1" } }], new Date("2026-12-04T13:00:00Z"));
    expect(e.props).toEqual({ accuracy: 0.9, seconds: 154, xp: 1, streak: 6 });
    const [flag] = cleanEvents([{ t: "2026-12-04T12:00:00.000Z", name: "session_done", props: { xp: 1, streak: true } }], new Date("2026-12-04T13:00:00Z"));
    expect(flag.props).toEqual({ xp: 1 });
  });
});
