import { describe, expect, it } from "vitest";
import { emptyLibrary } from "./library";
import { LOOKED_UP_ID, lookedUpFacts } from "./lookup";
import { advanceCursor, ASSISTANT_INSTRUCTIONS, cleanFact, inboxCardId, inboxRowOf, parseCursor, takeRemembered, TOOL_DESCRIPTION, unreadRows, type InboxRow } from "./remember";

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

  it("takes each row once per device, including two saved in the same instant", () => {
    const t1 = "2026-12-04T21:00:00.5+00:00";
    const t2 = "2026-12-04T22:00:00+00:00";
    const first = [row("a", t1), row("b", t2)];
    const c1 = advanceCursor(unreadRows(first, null), null);
    expect(c1).toEqual({ at: t2, ids: ["b"] });
    // The next read asks from t2 on: b again, c saved in the same instant, d later.
    const second = [row("b", t2), row("c", t2), row("d", "2026-12-04T22:00:00.000001+00:00")];
    const fresh = unreadRows(second, c1);
    expect(fresh.map((r) => r.id)).toEqual(["c", "d"]);
    expect(advanceCursor(fresh, c1)).toEqual({ at: "2026-12-04T22:00:00.000001+00:00", ids: ["d"] });
    // A whole second sorts before a fraction of it (a locale comparison can get this wrong).
    expect(advanceCursor([row("e", "2026-12-04T23:00:00.25+00:00"), row("f", "2026-12-04T23:00:00+00:00")], null)).toEqual({ at: "2026-12-04T23:00:00.25+00:00", ids: ["e"] });
    expect(advanceCursor([], c1)).toEqual(c1);
    expect(advanceCursor([], null)).toBeNull();
  });

  it("a fact deleted or reset away is not taken again by a later read", () => {
    const rows = [row("a", "2026-12-04T21:00:00+00:00")];
    const taken = takeRemembered(emptyLibrary(), unreadRows(rows, null));
    const cursor = advanceCursor(rows, null);
    // Deleted (or the library reset): the card is gone, the cursor stays.
    const after = { ...taken.lib, cards: [] };
    expect(takeRemembered(after, unreadRows(rows, cursor)).added).toBe(0);
  });

  it("reads a stored cursor, or none when it is missing or damaged", () => {
    expect(parseCursor(JSON.stringify({ at: "t", ids: ["a", 3] }))).toEqual({ at: "t", ids: ["a"] });
    expect(parseCursor(null)).toBeNull();
    expect(parseCursor("2026-12-04T21:00:00+00:00")).toBeNull();
    expect(parseCursor("{")).toBeNull();
  });

  it("knows which Looked Up cards came from the inbox", () => {
    expect(inboxRowOf(inboxCardId("1f0c"))).toBe("1f0c");
    expect(inboxRowOf("k3j2h1")).toBeNull();
  });

  it("tells assistants to save every question the user asks, never requests for work, other agents' briefs or private details", () => {
    // Spencer, 2026-12-05: every question he asks, including about the tools he uses or builds (spec 43).
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/In a chat where a person asks you directly, call remember for each eligible question your reply answers/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/including requests to explain or compare/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/how SSHCode differs from T3 Code/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/Judge each question in a message on its own\. Skip requests to do work/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/any question you decline, put off or need clarified/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/handed to you by another agent, a schedule or an automation/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/If you cannot tell whether a person asked you, do not save/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/Keep private details out of the saved question, answer and source/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/Save a general version if it still answers the question/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/one for each eligible question you answered, in the order asked/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/put the version, or the exact date it was true, in the question/);
    expect(ASSISTANT_INSTRUCTIONS).not.toMatch(/\u2014/);
  });

  it("asks assistants to show the quiz link once per chat, with the first answer they save (spec 54)", () => {
    // Said in both: some assistants are shown only the tool description.
    for (const text of [ASSISTANT_INSTRUCTIONS, TOOL_DESCRIPTION]) expect(text).toMatch(/Show them the quiz link .+ at most once per chat, with the first thing you save\./);
  });

  it("keeps every rule within what older assistants are shown (spec 54)", () => {
    // Claude Code before 2.1.296 cuts both texts after 2,048 characters: only the closing example may go.
    const shown = ASSISTANT_INSTRUCTIONS.slice(0, 2048);
    expect(shown).toMatch(/call forget with the question as you saved it/);
    expect(shown).toMatch(/put the version, or the exact date it was true, in the question/);
    expect(TOOL_DESCRIPTION.length).toBeLessThanOrEqual(2048);
  });
});
