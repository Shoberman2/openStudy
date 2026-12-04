import { describe, expect, it } from "vitest";
import { answerShown, helpedBySource, stillDue } from "../lib/drill-log";
import { emptyLibrary } from "./library";
import { buildPractice } from "./session";
import { newSrs } from "./srs";
import type { Card } from "./types";

// Spec 26: cards studied since proof of recall began are asked from memory in a review.
const now = new Date(2026, 2, 10, 10);
const due = { ...newSrs(new Date(2026, 2, 1)), state: "review" as const, due: new Date(2026, 2, 9).toISOString() };
const fact = (id: string, statement: string, extra: Partial<Card> = {}): Card => ({ id, statement, kind: "fact", lessonId: "l", projectId: "p", srs: due, ...extra });
const cards = [
  fact("f1", "Binary search halves the range of a sorted list each step.", { cloze: "halves" }),
  fact("f2", "Merge sort splits a list in half and merges the sorted halves.", { cloze: "merges" }),
  fact("f3", "A queue serves items first in, first out.", { cloze: "queue" }),
  fact("d1", "head(df): returns the first six rows.", { term: "head(df)", definition: "Returns the first six rows", answer: "head(df)" }),
  fact("d2", "tail(df): returns the last six rows.", { term: "tail(df)", definition: "Returns the last six rows", answer: "tail(df)" }),
];

describe("the proof lane in a review (spec 26)", () => {
  it("asks proof-lane cards to be typed from memory, and others as before", () => {
    for (const draw of [0, 0.3, 0.7, 0.95]) {
      const lane = buildPractice(cards, now, () => draw, 12, { recall: new Set(cards.map((c) => c.id)) });
      const typeOf = new Map(lane.map((e) => [e.cardIds[0], e.type]));
      expect(Object.fromEntries(typeOf)).toMatchObject({ d1: "term-type", d2: "term-type", f1: "type", f2: "type" });
      // A card with no key word to type (f3's "queue" is not one here) is asked as before.
      expect(typeOf.has("f3")).toBe(true);
    }
    const before = buildPractice(cards, now, () => 0.3, 12);
    expect(before.filter((e) => e.type === "type")).toHaveLength(0);
    // A card outside the lane is unchanged inside a mixed review.
    const mixed = buildPractice(cards, now, () => 0.3, 12, { recall: new Set(["f1"]) });
    expect(mixed.find((e) => e.cardIds[0] === "f1")!.type).toBe("type");
    expect(mixed.find((e) => e.cardIds[0] === "f2")!.type).not.toBe("type");
  });

  it("keeps a card with no typed form playable", () => {
    const plain = fact("p1", "Recursion needs a base case to stop calling itself.");
    const ex = buildPractice([...cards, plain], now, () => 0.3, 12, { recall: new Set(["p1"]) });
    expect(ex.some((e) => e.cardIds.includes("p1") && e.type !== "type")).toBe(true);
  });

  it("words in the question that the grader would mark correct are the answer shown (review round 2)", () => {
    const q = (prompt: string, answer: string) => answerShown({ id: "x", cardIds: ["c"], projectId: "p", type: "type", prompt, accepted: [answer], answer });
    expect(q("A label reads 25 percent. What percentage is printed?", "25%")).toBe(true);
    expect(q("A label reads (25 percent), so what percentage is printed?", "25%")).toBe(true);
    expect(q("A label reads 30 percent. What percentage is off?", "25%")).toBe(false);
    expect(q("The trip was about 1500 kilometers. How far is it?", "1,500 km")).toBe(true);
    // Joined to the word before by a dash, a slash or a bracket (review round 3).
    expect(q("The label reads result—25 percent. What percentage is printed?", "25%")).toBe(true);
    expect(q("Speed/25 percent of the limit. What share?", "25%")).toBe(true);
    expect(q("The label reads result—30 percent. What percentage is off?", "25%")).toBe(false);
    // A plain hyphen, a colon or an equals sign (review round 4); a minus sign still counts as part of the number.
    expect(q("The label reads result-25 percent. What percentage is printed?", "25%")).toBe(true);
    expect(q("The label reads result:25 percent. What percentage is printed?", "25%")).toBe(true);
    expect(q("The label reads share=25 percent. What percentage is printed?", "25%")).toBe(true);
    expect(q("The change was -25 percent. What was the change?", "-25%")).toBe(true);
    expect(q("The label reads result-30 percent. What percentage is off?", "25%")).toBe(false);
    // A sign right after a colon, an equals sign or a letter stays with its number (review round 5).
    expect(q("The report reads change:-25 percent. What was the signed change?", "-25%")).toBe(true);
    expect(q("The report reads change=−25 percent. What was the signed change?", "-25%")).toBe(true);
    expect(q("The report reads delta-25 percent. What was the signed change?", "-25%")).toBe(true);
    expect(q("The report reads change:-30 percent. What was the signed change?", "-25%")).toBe(false);
    // The opposite sign is a different answer, not the answer shown (review round 6).
    expect(q("Last month the report read change:-25 percent. What was the signed change this month?", "25%")).toBe(false);
    expect(q("Last month the report read -25 percent. What is it this month?", "25%")).toBe(false);
    // Digits inside a word are not a number, and ".25" is a quarter, not 25 (review round 7).
    expect(q("How many bytes does an IPv4 address occupy?", "4 bytes")).toBe(false);
    expect(q("Sample A had a contamination rate of .25%. What was the rate for sample B?", "25%")).toBe(false);
    expect(q("Sample A had a contamination rate of .25%. What was its rate?", "0.25%")).toBe(true);
    expect(q("The IPv4 header is 20 bytes. How long is it?", "20 bytes")).toBe(true);
    // A dash right after the words shown, and commas that do not group thousands (review round 8).
    expect(q("The city has a population of 1.5 million—how many people live there?", "1,500,000 people")).toBe(true);
    expect(q("At what percentage of its maximum is the red channel of normalized RGB(1,0,0)?", "100%")).toBe(false);
    expect(q("The city has 1,500,000 people. How many live there?", "1.5 million people")).toBe(true);
    expect(q("The score was 25%, then it rose. What was it?", "25%")).toBe(true);
    // Words written onto a number or joined to it by a hyphen (review round 9).
    expect(q("The report calls it a 1.5-million-person metro area. How many people live there?", "1,500,000 people")).toBe(true);
    expect(q("How long is the USB cable for the 3D printer?", "3 meters")).toBe(false);
    expect(q("How long is the USB cable for the 3-D printer?", "3 meters")).toBe(false);
    expect(q("Who finished 3rd in the race, and how many rounds did it take?", "3 rounds")).toBe(false);
    expect(q("The 3-meter cable reaches the desk. How long is it?", "3 meters")).toBe(true);
    expect(q("The cable is 3m long. How long is it?", "3 meters")).toBe(true);
    expect(q("The run was 25km. How far was it?", "25 km")).toBe(true);
    expect(q("A 10-year-old tree. How old is it?", "10 years")).toBe(true);
    expect(q("The bag weighs 5kg. How heavy is it?", "5 kilograms")).toBe(true);
    expect(q("A 5-kilogram bag. How heavy is it?", "5 kg")).toBe(true);
    expect(q("The city has 1.5m people. How many live there?", "1,500,000 people")).toBe(true);
    expect(q("The city has 20k people. How many live there?", "20,000 people")).toBe(true);
    expect(q("The change was minus 25 percent. What was it?", "-25%")).toBe(true);
    // A number the grader would accept, within 2%, is the answer shown; an ordinal is never a quantity (review round 10).
    expect(q("The census counted 1.49m residents. About how many people live in the city?", "1,500,000 people")).toBe(true);
    expect(q("The census counted 1,490,000 residents. About how many people live in the city?", "1,500,000 people")).toBe(true);
    expect(q("The census counted 1.2m residents ten years ago. How many live there now?", "1,500,000 people")).toBe(false);
    expect(q("Which tax rate applies in the 2nd bracket?", "2%")).toBe(false);
    // Any piece of the question the grader would accept is the answer shown (review round 11).
    expect(q("The tolerance was ±5%. What is the lower deviation from target?", "-5%")).toBe(true);
    expect(q("The change was –5%. What was the change?", "-5%")).toBe(true);
    expect(q('In R, "head(df)" shows the first six rows. What call previews the data frame?', "head(df)")).toBe(true);
    expect(q("In R, `head(df)` shows the first six rows. What call previews the data frame?", "head(df)")).toBe(true);
    expect(q("In R, 'tail(df)' shows the last six rows. What call previews the first rows?", "head(df)")).toBe(false);
    expect(q("A 25kg bag of feed was used in the trial. What percentage of the chicks gained weight?", "25%")).toBe(false);
    // Code keeps its own pieces: compact arguments and operators can be copied; a longer name holds no shorter one (review round 12).
    expect(q('c(1, 2, 3) creates a vector, also written "c(1,2,3)" in compact form. Write it compactly.', "c(1,2,3)")).toBe(true);
    expect(q("What does the R operator `::` look like when you type it?", "::")).toBe(true);
    expect(q("my_head( df ) is our wrapper for custom previews. What base call shows the first rows?", "head(df)")).toBe(false);
    expect(q("The change was minus 25 percent. What was it last year?", "-30%")).toBe(false);
    expect(q("The 3rd lap took 3 minutes. Which lap had 3 meters of rain?", "3 meters")).toBe(true);
    expect(q("Who finished 3rd? How many meters behind?", "3 meters")).toBe(false);
    expect(q("The tour lasts 25 minutes. How long is it?", "25 minutes")).toBe(true);
    expect(q("The 2024 model has a 3D camera. How many meters can it see?", "3 meters")).toBe(false);
    // A minus set apart from its digits may be a subtraction or a sign, so both readings count as shown.
    expect(q("The report reads − 25 percent. What was the signed change?", "-25%")).toBe(true);
    expect(q("The report reads 100 − 25 percent. What is the discount?", "25%")).toBe(true);
    expect(q("The report reads − 30 percent. What was the signed change?", "-25%")).toBe(false);
    // Code keeps its case, as the grader does: "true" does not show "TRUE".
    expect(q("JavaScript uses true. What case-sensitive constant represents the same logical value in R?", "TRUE")).toBe(false);
    expect(q("In R, TRUE is the logical constant. Which constant is it?", "TRUE")).toBe(true);
    // A long question is still checked quickly.
    const long = "The survey of the river basin covered many plots and seasons. ".repeat(12) + "How many plots had 25 percent cover?";
    const started = performance.now();
    q(long, "25%");
    q(long, "head(df)");
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("an answer counts toward proof only on the due date the drill read, while it is still the card's (review round 4)", () => {
    const lib = emptyLibrary();
    const card = { id: "c", srs: { ...newSrs(), state: "review" as const, due: "2026-03-08T05:00:00.000Z" } } as Card;
    const withCard = (due: string) => ({ ...lib, cards: [{ ...card, srs: { ...card.srs, due } }] });
    expect(stillDue(withCard("2026-03-08T05:00:00.000Z"), "c", "2026-03-08T05:00:00.000Z")).toBe("2026-03-08T05:00:00.000Z");
    // A Practice Test or another tab reviewed it since: its due date moved on.
    expect(stillDue(withCard("2026-03-20T05:00:00.000Z"), "c", "2026-03-08T05:00:00.000Z")).toBeUndefined();
    expect(stillDue(withCard("2026-03-08T05:00:00.000Z"), "c", undefined)).toBeUndefined();
    expect(stillDue(lib, "c", "2026-03-08T05:00:00.000Z")).toBeUndefined();
  });

  it("opening a source page helps every card of the drill from that page (review round 2)", () => {
    const pageOf = new Map([
      ["a", "p1"],
      ["b", "p1"],
      ["c", "p2"],
    ]);
    expect(helpedBySource(pageOf, ["a"]).sort()).toEqual(["a", "b"]);
    expect(helpedBySource(pageOf, ["d"])).toEqual(["d"]);
  });

  it("an answer printed in the question is not recall", () => {
    expect(answerShown({ id: "x", cardIds: ["c"], projectId: "p", type: "type", prompt: "A queue is first in, first ____ (a queue).", accepted: ["out"], answer: "queue" })).toBe(true);
    expect(answerShown({ id: "x", cardIds: ["c"], projectId: "p", type: "type", prompt: "A ____ serves items first in, first out.", accepted: ["queue"], answer: "queue" })).toBe(false);
    expect(answerShown({ id: "x", cardIds: ["c"], projectId: "p", type: "term-type", definition: "Returns the first six rows of head(df)", accepted: ["head(df)"], answer: "head(df)" })).toBe(true);
    // As the grader reads it: code spacing does not hide it, nor do case and punctuation.
    expect(answerShown({ id: "x", cardIds: ["c"], projectId: "p", type: "term-type", definition: "Like head ( df ), shows the first rows", accepted: ["head(df)"], answer: "head(df)" })).toBe(true);
    expect(answerShown({ id: "x", cardIds: ["c"], projectId: "p", type: "type", prompt: "The ____ (a QUEUE!) serves first in, first out.", accepted: ["queue"], answer: "Queue" })).toBe(true);
    // A quote's opening words are shown, so typing the quote is helped.
    expect(answerShown({ id: "x", cardIds: ["c"], projectId: "p", type: "q-recall", target: "The proof takes practice.", starts: "The proof takes" })).toBe(true);
  });

  it("a class fact with a key word is typed in the lane even when it has no wrong choices", () => {
    // "halves" is a key word (on two cards); the class card has no wrong choices of its own.
    const lone = fact("c1", "Binary search halves the range of a sorted list each step.", { cloze: "halves", projectId: "cls" });
    const pool = [lone, ...cards.filter((c) => c.id !== "f1").map((c) => ({ ...c, srs: { ...c.srs, due: new Date(2026, 3, 1).toISOString() } }))];
    const ex = buildPractice(pool, now, () => 0.3, 12, { recall: new Set(["c1"]), projectTypes: new Map([["cls", "class"]]) });
    expect(ex.find((e) => e.cardIds[0] === "c1")).toMatchObject({ type: "type", answer: "halves" });
  });
});
