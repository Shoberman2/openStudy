import { afterAll, describe, expect, it } from "vitest";
import { applyDelta, diffLibrary } from "./delta";
import { emptyLibrary, normalizeLibrary } from "./library";
import { conceptStatus, daysBetween, markExposed, PROOF_KEEP_DAYS, proofKey, recordStudyAttempt, topicEvidence } from "./mastery";
import { newSrs } from "./srs";
import type { Card, Exposure, Library, ProofAttempt } from "./types";
import { localDay } from "./util";

// Fixed clocks in a zone with daylight saving time (spring forward on 2026-03-08), set before any date below.
const zone = process.env.TZ;
process.env.TZ = "America/New_York";
afterAll(() => {
  process.env.TZ = zone;
});

const at = (local: string) => new Date(local).toISOString();
let n = 0;
/** A correct, unaided recall from memory, answered at `when` (local time), due at `due`. */
const recall = (when: string, extra: Partial<ProofAttempt> = {}): ProofAttempt => ({
  card: "c1",
  mode: "recall",
  session: `s${n++}`,
  at: at(when),
  day: localDay(new Date(when)),
  dueAt: at(when.slice(0, 10) + "T00:00:00"),
  assisted: false,
  verdict: "correct",
  ...extra,
});
/** A first exposure at `local` time, with its local date then. */
const ex = (local: string): Exposure => ({ at: at(local), day: localDay(new Date(local)) });
const exposed = ex("2026-03-01T09:00:00");

describe("Remembered (spec 26)", () => {
  it("needs two correct, unaided recalls on different dates, one at least 7 dates after first exposure", () => {
    expect(conceptStatus([recall("2026-03-02T09:00:00")], exposed).stage).toBeNull();
    const twoEarly = [recall("2026-03-02T09:00:00"), recall("2026-03-05T09:00:00")];
    expect(conceptStatus(twoEarly, exposed).stage).toBeNull();
    const s = conceptStatus([...twoEarly, recall("2026-03-08T08:00:00")], exposed);
    expect(s.stage).toBe("remembered");
    expect(s.rememberedOn).toBe("2026-03-08");
    expect(s.recallDays).toEqual(["2026-03-02", "2026-03-05", "2026-03-08"]);
  });

  it("counts calendar dates, so a daylight saving change never moves the 7-day line", () => {
    // 2026-03-01 09:00 to 2026-03-08 08:30 is under 168 hours, across the clock change, but 7 dates on.
    expect(daysBetween("2026-03-01", "2026-03-08")).toBe(7);
    expect(conceptStatus([recall("2026-03-03T09:00:00"), recall("2026-03-08T08:30:00")], exposed).rememberedOn).toBe("2026-03-08");
    expect(conceptStatus([recall("2026-03-03T09:00:00"), recall("2026-03-07T23:59:00")], exposed).stage).toBeNull();
    expect(conceptStatus([recall("2026-11-02T09:00:00"), recall("2026-11-08T00:01:00")], ex("2026-11-01T08:00:00")).rememberedOn).toBe("2026-11-08");
  });

  it("two recalls on one date count once", () => {
    expect(conceptStatus([recall("2026-03-09T09:00:00"), recall("2026-03-09T18:00:00")], exposed).stage).toBeNull();
  });

  it("gives no credit for help, a close or wrong answer, an early review, a new card, or an answer before first exposure", () => {
    const late = recall("2026-03-10T09:00:00");
    const one = recall("2026-03-03T09:00:00");
    expect(conceptStatus([one, late], exposed).stage).toBe("remembered");
    expect(conceptStatus([one, { ...late, assisted: true }], exposed).stage).toBeNull();
    expect(conceptStatus([one, { ...late, verdict: "close" }], exposed).stage).toBeNull();
    expect(conceptStatus([one, { ...late, verdict: "wrong" }], exposed).stage).toBeNull();
    // Reviewed before it was due.
    expect(conceptStatus([one, { ...late, dueAt: at("2026-03-12T00:00:00") }], exposed).stage).toBeNull();
    // A new card has no due time: first sight is not recall.
    expect(conceptStatus([{ ...one, dueAt: undefined }, late], exposed).stage).toBeNull();
    expect(conceptStatus([recall("2026-02-27T09:00:00"), late], exposed).stage).toBeNull();
    expect(conceptStatus([one, late], undefined).stage).toBeNull();
  });

  it("each time a card falls due, only the first answer after that counts, so a second tab's old due date earns nothing (review round 2)", () => {
    const first = recall("2026-03-03T09:00:00");
    const tabA = recall("2026-03-08T09:00:00", { dueAt: at("2026-03-08T00:00:00") });
    // Tab B opened on March 8 before tab A's answer moved the card on; it answers on March 9.
    const tabB = recall("2026-03-09T09:00:00", { dueAt: at("2026-03-08T00:00:00") });
    expect(conceptStatus([first, tabA, tabB], exposed).recallDays).toEqual(["2026-03-03", "2026-03-08"]);
    expect(conceptStatus([first, tabB], exposed).recallDays).toEqual(["2026-03-03", "2026-03-09"]);
    // A helped or wrong answer in between was the review all the same.
    expect(conceptStatus([first, { ...tabA, assisted: true }, tabB], exposed).recallDays).toEqual(["2026-03-03"]);
    expect(conceptStatus([first, { ...tabA, verdict: "wrong" }, tabB], exposed).recallDays).toEqual(["2026-03-03"]);
  });

  it("an answer in another tab after this drill began, even an early one, takes the credit away (review round 3)", () => {
    const first = recall("2026-03-03T09:00:00");
    // Tab A opens at 20:00 on March 9 showing the card due at midnight; tab B reviews it early at 21:00.
    const began = at("2026-03-09T20:00:00");
    const early = recall("2026-03-09T21:00:00", { dueAt: at("2026-03-10T00:00:00"), began: at("2026-03-09T20:30:00") });
    const tabA = recall("2026-03-10T01:00:00", { dueAt: at("2026-03-10T00:00:00"), began });
    expect(conceptStatus([first, tabA], exposed).recallDays).toEqual(["2026-03-03", "2026-03-10"]);
    expect(conceptStatus([first, early, tabA], exposed).recallDays).toEqual(["2026-03-03"]);
    // An answer before tab A began was there to be seen: tab A read the due date it left.
    expect(conceptStatus([first, { ...early, at: at("2026-03-09T19:00:00") }, tabA], exposed).recallDays).toEqual(["2026-03-03", "2026-03-10"]);
  });

  it("a chosen answer in another tab reviewed the card, so the old due date earns nothing (review round 3)", () => {
    const first = recall("2026-03-03T09:00:00");
    const chosen = recall("2026-03-08T09:00:00", { dueAt: undefined, assisted: true, chosen: true });
    const tabB = recall("2026-03-09T09:00:00", { dueAt: at("2026-03-08T00:00:00") });
    expect(conceptStatus([first, chosen, tabB], exposed).recallDays).toEqual(["2026-03-03"]);
    // A chosen answer is never proof itself.
    expect(conceptStatus([first, { ...chosen, dueAt: at("2026-03-08T00:00:00") }], exposed).recallDays).toEqual(["2026-03-03"]);
  });

  it("is not backfilled from levels, XP or accuracy: only recorded attempts count", () => {
    expect(conceptStatus([], exposed)).toMatchObject({ stage: null, recallDays: [] });
  });

  it("keeps the evidence when the card is due again, and says a review is owed, before Remembered too", () => {
    const s = conceptStatus([recall("2026-03-03T09:00:00"), recall("2026-03-10T09:00:00")], exposed, true);
    expect(s).toMatchObject({ stage: "remembered", reviewDue: true });
    expect(conceptStatus([recall("2026-03-03T09:00:00")], exposed, true)).toMatchObject({ stage: null, reviewDue: true });
  });

  it("an answer on the date of first exposure is first sight, even for a card that was already due", () => {
    // A card studied before proof of recall began: its first drill since is its first exposure.
    const firstDrill = recall("2026-03-01T10:00:00");
    expect(conceptStatus([firstDrill, recall("2026-03-08T09:00:00")], exposed).stage).toBeNull();
    expect(conceptStatus([firstDrill, recall("2026-03-02T09:00:00"), recall("2026-03-08T09:00:00")], exposed).rememberedOn).toBe("2026-03-08");
  });

  it("uses the local dates written when it happened, so moving to another time zone changes nothing", () => {
    // First studied at 01:00 UTC on March 1 (still February 28 in New York): its stored date stays March 1.
    const utc: Exposure = { at: "2026-03-01T01:00:00.000Z", day: "2026-03-01" };
    const answers = [recall("2026-03-02T09:00:00", { day: "2026-03-02" }), recall("2026-03-07T09:00:00", { day: "2026-03-07" })];
    expect(conceptStatus(answers, utc).stage).toBeNull();
  });
});

describe("Applied and Connected (spec 26)", () => {
  const remembered = [recall("2026-03-03T09:00:00"), recall("2026-03-10T09:00:00")];
  const task = (mode: "apply" | "connect", when: string, variant: string, extra: Partial<ProofAttempt> = {}) => recall(when, { mode, variant, dueAt: undefined, ...extra });

  it("Applied needs a first correct, unaided try at a checked variant on a later date", () => {
    expect(conceptStatus([...remembered, task("apply", "2026-03-10T10:00:00", "v1")], exposed).stage).toBe("remembered");
    expect(conceptStatus([...remembered, task("apply", "2026-03-11T10:00:00", "v1")], exposed)).toMatchObject({ stage: "applied", appliedOn: "2026-03-11" });
    expect(conceptStatus([...remembered, task("apply", "2026-03-11T10:00:00", "v1", { assisted: true })], exposed).stage).toBe("remembered");
  });

  it("a variant counts only on its first try ever: once seen, a later right answer is not proof", () => {
    const missed = task("apply", "2026-03-11T10:00:00", "v1", { verdict: "wrong" });
    expect(conceptStatus([...remembered, missed, task("apply", "2026-03-12T10:00:00", "v1")], exposed).stage).toBe("remembered");
    expect(conceptStatus([...remembered, missed, task("apply", "2026-03-12T10:00:00", "v2")], exposed).appliedOn).toBe("2026-03-12");
    // A variant first seen before Remembered is used up too.
    const early = task("apply", "2026-03-04T10:00:00", "v3", { verdict: "wrong" });
    expect(conceptStatus([...remembered, early, task("apply", "2026-03-12T10:00:00", "v3")], exposed).stage).toBe("remembered");
  });

  it("Connected needs a checked contrast or combined problem on a date after Applied", () => {
    const applied = [...remembered, task("apply", "2026-03-11T10:00:00", "v1")];
    expect(conceptStatus([...applied, task("connect", "2026-03-11T11:00:00", "k1")], exposed).stage).toBe("applied");
    expect(conceptStatus([...applied, task("connect", "2026-03-12T11:00:00", "k1")], exposed)).toMatchObject({ stage: "connected", connectedOn: "2026-03-12" });
    // A connect problem alone, without Applied first, is not enough.
    expect(conceptStatus([...remembered, task("connect", "2026-03-12T11:00:00", "k1")], exposed).stage).toBe("remembered");
  });
});

describe("recording attempts (spec 26)", () => {
  const lib = emptyLibrary();
  it("keeps the first answer per session, card, mode and variant: a double submit or retry adds nothing", () => {
    const a = recall("2026-03-10T09:00:00", { session: "S" });
    const once = recordStudyAttempt(lib, a);
    expect(Object.keys(once.webStudy!.proofs!)).toEqual([proofKey(a)]);
    const again = recordStudyAttempt(once, { ...a, verdict: "wrong", at: at("2026-03-10T09:00:05") });
    expect(again).toBe(once);
    expect(again.webStudy!.proofs![proofKey(a)].verdict).toBe("correct");
  });

  it(`attempts older than ${PROOF_KEEP_DAYS} days decide nothing, before any pruning write`, () => {
    const card: Card = { id: "c1", lessonId: "L", projectId: "P", kind: "fact", statement: "Fact", srs: { ...newSrs(new Date("2026-03-01T09:00:00")), state: "review", due: at("2026-03-20T00:00:00") } };
    const proven = [recall("2026-03-03T09:00:00"), recall("2026-03-10T09:00:00")].reduce((l, a) => recordStudyAttempt(l, a, new Date("2026-03-10T10:00:00")), markExposed({ ...lib, cards: [card] }, ["c1"], new Date(exposed.at)));
    expect(topicEvidence(proven, "L", new Date("2026-04-01T09:00:00")).stage).toBe("remembered");
    expect(topicEvidence(proven, "L", new Date("2027-05-01T09:00:00")).stage).toBeNull();
  });

  it(`drops attempts older than ${PROOF_KEEP_DAYS} days`, () => {
    const old = recall("2025-01-01T09:00:00", { session: "old" });
    const kept = recordStudyAttempt(recordStudyAttempt(lib, old, new Date("2025-01-01T10:00:00")), recall("2026-03-10T09:00:00", { session: "new" }), new Date("2026-03-10T10:00:00"));
    expect(Object.values(kept.webStudy!.proofs!).map((p) => p.session)).toEqual(["new"]);
  });

  it("an id like __proto__ or constructor is just an id", () => {
    const odd = recordStudyAttempt(lib, recall("2026-03-10T09:00:00", { session: "__proto__", card: "constructor" }));
    expect(Object.keys(odd.webStudy!.proofs!)).toEqual(["__proto__|constructor|recall|"]);
    const seen = markExposed(lib, ["__proto__", "constructor"], new Date(exposed.at));
    expect(Object.keys(seen.webStudy!.exposures!).sort()).toEqual(["__proto__", "constructor"]);
  });

  it("proofs and first exposures survive being stored and read back; malformed ones are dropped", () => {
    const a = recall("2026-03-10T09:00:00", { session: "S", dueAt: at("2026-03-09T09:00:00") });
    const saved = markExposed(recordStudyAttempt(lib, a), ["a"], new Date(exposed.at));
    const raw = JSON.parse(JSON.stringify(saved));
    raw.webStudy.proofs.bad = { ...a, verdict: "maybe" };
    raw.webStudy.exposures.bad = "yesterday";
    raw.webStudy.proofs.impossible = { ...a, session: "T", day: "2026-04-31" };
    raw.webStudy.exposures.worse = { at: exposed.at, day: "2026-02-30" };
    // A month that does not exist is dropped too, and the rest still loads (review round 2).
    raw.webStudy.exposures.month = { at: exposed.at, day: "2026-13-01" };
    raw.webStudy.proofs.month = { ...a, session: "U", day: "2026-13-01" };
    // When its drill began and whether it was chosen are kept; a malformed one drops the attempt (review round 3).
    const kept = { ...a, session: "V", began: at("2026-03-10T08:50:00"), chosen: true as const };
    raw.webStudy.proofs[proofKey(kept)] = kept;
    raw.webStudy.proofs.badBegan = { ...a, session: "W", began: "soon" };
    raw.webStudy.proofs.badChosen = { ...a, session: "X", chosen: false };
    const back = normalizeLibrary(raw);
    expect(back.webStudy!.proofs).toEqual({ [proofKey(a)]: a, [proofKey(kept)]: kept });
    expect(back.webStudy!.exposures).toEqual({ a: exposed });
    // An id like __proto__ survives being stored and read back.
    const odd = normalizeLibrary(JSON.parse(JSON.stringify(markExposed(lib, ["__proto__"], new Date(exposed.at)))));
    expect(Object.keys(odd.webStudy!.exposures!)).toEqual(["__proto__"]);
  });

  it("two tabs that both first show a card keep the earlier exposure, in either fold order", () => {
    const late = markExposed(lib, ["a"], new Date("2026-03-02T00:00:30"));
    const early = markExposed(lib, ["a"], new Date("2026-03-01T23:59:30"));
    const dLate = diffLibrary(lib, late)!;
    const dEarly = diffLibrary(lib, early)!;
    expect(applyDelta(applyDelta(lib, dEarly), dLate).webStudy!.exposures!.a.day).toBe("2026-03-01");
    expect(applyDelta(applyDelta(lib, dLate), dEarly).webStudy!.exposures!.a.day).toBe("2026-03-01");
  });

  it("first exposure is the first time a card was studied; later drills keep it", () => {
    const first = markExposed(lib, ["a", "b"], new Date(exposed.at));
    const later = markExposed(first, ["b", "c"], new Date("2026-03-05T09:00:00"));
    expect(later.webStudy!.exposures).toEqual({ a: exposed, b: exposed, c: ex("2026-03-05T09:00:00") });
    expect(markExposed(later, ["a"])).toBe(later);
  });
});

describe("a topic's evidence (spec 26)", () => {
  const card = (id: string, lessonId = "L"): Card => ({ id, lessonId, projectId: "P", kind: "fact", statement: `Fact ${id}`, srs: { ...newSrs(new Date("2026-03-01T09:00:00")), state: "review", due: at("2026-03-20T00:00:00") } });
  const withCards = (...cards: Card[]): Library => ({ ...emptyLibrary(), cards });
  const proven = (lib: Library, id: string) =>
    [recall("2026-03-03T09:00:00", { card: id }), recall("2026-03-10T09:00:00", { card: id })].reduce((l, a) => recordStudyAttempt(l, a, new Date("2026-03-10T10:00:00")), lib);

  it("is the lowest stage among the topic's studied cards; cards never studied do not count", () => {
    let lib = markExposed(withCards(card("a"), card("b"), card("c"), card("x", "other")), ["a", "b", "x"], new Date(exposed.at));
    const now = new Date("2026-03-10T12:00:00");
    expect(topicEvidence(lib, "L", now)).toMatchObject({ stage: null, studied: 2 });
    lib = proven(lib, "a");
    expect(topicEvidence(lib, "L", now)).toMatchObject({ stage: null, counts: { remembered: 1, applied: 0, connected: 0 } });
    lib = proven(lib, "b");
    expect(topicEvidence(lib, "L", now)).toMatchObject({ stage: "remembered", studied: 2, counts: { remembered: 2 }, reviewDue: 0 });
    expect(topicEvidence(lib, "L", new Date("2026-03-21T09:00:00")).reviewDue).toBe(2);
  });
});
