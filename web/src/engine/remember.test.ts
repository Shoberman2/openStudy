import { describe, expect, it } from "vitest";
import { emptyLibrary } from "./library";
import { LOOKED_UP_ID, lookedUpFacts } from "./lookup";
import { ASSISTANT_INSTRUCTIONS, cleanFact, inboxCardId, inboxRowOf, newestAt, sameQuestion, takeRemembered, type InboxRow } from "./remember";

const row = (id: string, at: string, question = `Question ${id}?`, answer = `Answer ${id}`, source: string | null = null): InboxRow => ({ id, question, answer, source, created_at: at });

describe("Remember from your assistant (spec 43)", () => {
  it("tidies a fact and refuses an empty or oversized one", () => {
    expect(cleanFact({ question: "  How far is   the Moon? ", answer: " About 238,900 miles ", source: "" })).toEqual({ question: "How far is the Moon?", answer: "About 238,900 miles" });
    expect(cleanFact({ question: "Q", answer: "A", source: " https://example.com " })).toEqual({ question: "Q", answer: "A", source: "https://example.com" });
    expect(cleanFact({ question: " ", answer: "A" })).toEqual({ error: "empty" });
    expect(cleanFact({ question: "Q", answer: "" })).toEqual({ error: "empty" });
    expect(cleanFact({ question: "Q".repeat(301), answer: "A" })).toEqual({ error: "too_long" });
    expect(cleanFact({ question: "Q", answer: "A".repeat(601) })).toEqual({ error: "too_long" });
  });

  it("treats a question that differs only in case, spacing or its question mark as the same", () => {
    expect(sameQuestion("How far is the Moon?", "how far  is the moon")).toBe(true);
    expect(sameQuestion("How far is the Moon?", "How far is the Sun?")).toBe(false);
  });

  it("adds each saved fact to Looked Up once, oldest first, first quizzed the day after it was saved", () => {
    const lib0 = emptyLibrary();
    const rows = [row("b", "2026-12-04T22:00:00.000000+00:00"), row("a", "2026-12-04T21:00:00.000000+00:00", "How far is the Moon?", "About 238,900 miles", "https://example.com")];
    const first = takeRemembered(lib0, rows);
    expect(first.added).toBe(2);
    expect(first.lib.projects.filter((p) => p.id === LOOKED_UP_ID)).toHaveLength(1);
    // Newest first in Looked Up: b was saved after a.
    expect(lookedUpFacts(first.lib).map((c) => c.id)).toEqual([inboxCardId("b"), inboxCardId("a")]);
    const moon = first.lib.cards.find((c) => c.id === inboxCardId("a"))!;
    expect(moon.question).toBe("How far is the Moon?");
    expect(moon.attribution).toBe("https://example.com");
    expect(new Date(moon.srs.due).getTime()).toBeGreaterThan(new Date("2026-12-04T21:00:00Z").getTime());
    const events = first.lib.events.filter((e) => e.name === "fact_remembered");
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.props?.from === "assistant")).toBe(true);
    // Read again (another tab, the same rows from the cursor on): nothing is added twice.
    const again = takeRemembered(first.lib, [...rows, row("c", "2026-12-04T23:00:00.000000+00:00")]);
    expect(again.added).toBe(1);
    expect(lookedUpFacts(again.lib)).toHaveLength(3);
  });

  it("moves the device's cursor to the newest fact read", () => {
    expect(newestAt([row("a", "2026-12-04T21:00:00+00:00"), row("b", "2026-12-04T22:00:00+00:00")], undefined)).toBe("2026-12-04T22:00:00+00:00");
    expect(newestAt([], "2026-12-04T20:00:00+00:00")).toBe("2026-12-04T20:00:00+00:00");
  });

  it("knows which Looked Up cards came from the inbox", () => {
    expect(inboxRowOf(inboxCardId("1f0c"))).toBe("1f0c");
    expect(inboxRowOf("k3j2h1")).toBeNull();
  });

  it("tells assistants to save lasting facts only, never the user's own work or private details", () => {
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/call remember once/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/Never save the user's own code, files, projects/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/facts that will soon change/);
    expect(ASSISTANT_INSTRUCTIONS).not.toMatch(/\u2014/);
  });
});
