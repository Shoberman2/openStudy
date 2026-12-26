// Proof of learning (spec 26). Pure: attempts in, stages out. A stage is earned only by committed first
// answers, never by levels, XP, accuracy or self-checks, and nothing is backfilled.
//
// Remembered: correct, unaided answers from memory on two different local dates, each given when the
//   card was due (not early, not on first sight), one of them at least 7 local dates after the date of
//   first exposure (calendar dates, so a clock change never moves it).
// Applied: then a correct, unaided first try at a checked problem in a new context, on a later date.
// Connected: then a correct, unaided first try at a checked contrast or combined problem, on a later date.
import type { Card, Exposure, Library, ProofAttempt, WebStudy } from "./types";
import { localDay } from "./util";

export type Stage = "remembered" | "applied" | "connected";
export const STAGES: Stage[] = ["remembered", "applied", "connected"];
export const STAGE_COPY: Record<Stage, string> = { remembered: "Remembered", applied: "Applied", connected: "Connected" };

const DAY_MS = 86_400_000;
/** Whole calendar days from one local date (YYYY-MM-DD) to another. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
/** Days after first exposure that one qualifying recall must come at least. */
export const REMEMBER_AFTER_DAYS = 7;
/** Proof attempts are kept this long; older ones no longer decide anything a learner sees. */
export const PROOF_KEEP_DAYS = 400;

const web = (lib: Library): WebStudy => lib.webStudy ?? { schema: 1 };
const own = (m: object | undefined, k: string) => !!m && Object.prototype.hasOwnProperty.call(m, k);
const put = <V>(m: Record<string, V>, k: string, v: V) => Object.defineProperty(m, k, { value: v, enumerable: true, writable: true, configurable: true });

export const proofKey = (a: Pick<ProofAttempt, "session" | "card" | "mode" | "variant">) => `${a.session}|${a.card}|${a.mode}|${a.variant ?? ""}`;

/**
 * Records a committed first answer. The first answer for a card, mode and variant in a session is the
 * one kept: a second submit (double click, Enter), a retry after a miss or a re-queued question adds nothing.
 */
export function recordStudyAttempt(lib: Library, a: ProofAttempt, now: Date = new Date()): Library {
  const proofs = web(lib).proofs ?? {};
  const key = proofKey(a);
  if (own(proofs, key)) return lib;
  const cutoff = now.getTime() - PROOF_KEEP_DAYS * DAY_MS;
  const next: Record<string, ProofAttempt> = {};
  for (const [k, v] of Object.entries(proofs)) if (Date.parse(v.at) >= cutoff) put(next, k, v);
  put(next, key, a);
  return { ...lib, webStudy: { ...web(lib), schema: 1, proofs: next } };
}

/** First exposure: the first time each card is studied in the proof lane. Later sessions keep the first. */
export function markExposed(lib: Library, cardIds: string[], now: Date = new Date()): Library {
  const current = web(lib).exposures ?? {};
  const fresh = [...new Set(cardIds)].filter((id) => !own(current, id));
  if (!fresh.length) return lib;
  const exposures = { ...current };
  for (const id of fresh) put(exposures, id, { at: now.toISOString(), day: localDay(now) });
  return { ...lib, webStudy: { ...web(lib), schema: 1, exposures } };
}

export type ConceptStatus = {
  stage: Stage | null;
  /** Local dates each stage was reached. */
  rememberedOn?: string;
  appliedOn?: string;
  connectedOn?: string;
  /** Dates with a correct, unaided answer from memory given when due (toward Remembered). */
  recallDays: string[];
  firstExposure?: Exposure;
  /** Has evidence and is due for review now: the evidence stays, the review is still owed. */
  reviewDue: boolean;
};

const unaidedRight = (a: ProofAttempt) => a.verdict === "correct" && !a.assisted;

/**
 * The stage a card has earned from its attempts (any order). `exposure` is its first exposure.
 * `due`: whether the card is due for review now (owed whatever its stage, once it has been studied).
 */
export function conceptStatus(attempts: ProofAttempt[], exposure: Exposure | undefined, due = false): ConceptStatus {
  const out: ConceptStatus = { stage: null, recallDays: [], firstExposure: exposure, reviewDue: false };
  if (!exposure) return out;
  out.reviewDue = due;
  const sorted = attempts.slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  // Remembered: walk the qualifying recalls in time order until both conditions hold.
  let late = false;
  const recalls = sorted.filter((a) => a.mode === "recall");
  for (const a of sorted) {
    if (a.mode !== "recall" || !unaidedRight(a) || !a.dueAt) continue;
    const due = Date.parse(a.dueAt);
    const at = Date.parse(a.at);
    // Answered early (before it was due), or on the date it was first studied (first sight): no credit.
    if (at < due || a.day <= exposure.day) continue;
    // The due date this session read was still current: no other session answered the card, typed or
    // chosen, since this one began (or since the card fell due, if earlier). Otherwise another tab
    // reviewed it and moved its due date while this one still showed the old one.
    const since = Math.min(a.began ? Date.parse(a.began) : due, due);
    if (recalls.some((b) => b.session !== a.session && Date.parse(b.at) >= since && Date.parse(b.at) < at)) continue;
    if (!out.recallDays.includes(a.day)) out.recallDays.push(a.day);
    if (daysBetween(exposure.day, a.day) >= REMEMBER_AFTER_DAYS) late = true;
    if (!out.rememberedOn && out.recallDays.length >= 2 && late) out.rememberedOn = a.day;
  }
  if (!out.rememberedOn) return out;

  // A checked variant counts only on its first try ever: once seen, it is never unseen again.
  const seen = new Set<string>();
  const firstTries = sorted.filter((a) => {
    if (a.mode === "recall" || !a.variant) return false;
    const k = `${a.mode}|${a.variant}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  out.appliedOn = firstTries.find((a) => a.mode === "apply" && unaidedRight(a) && a.day > out.rememberedOn!)?.day;
  if (out.appliedOn) out.connectedOn = firstTries.find((a) => a.mode === "connect" && unaidedRight(a) && a.day > out.appliedOn!)?.day;
  out.stage = out.connectedOn ? "connected" : out.appliedOn ? "applied" : "remembered";
  return out;
}

/** Every card's attempts, grouped once. Attempts older than PROOF_KEEP_DAYS decide nothing, pruned or not. */
export function attemptsByCard(lib: Library, now: Date = new Date()): Map<string, ProofAttempt[]> {
  const by = new Map<string, ProofAttempt[]>();
  const cutoff = now.getTime() - PROOF_KEEP_DAYS * DAY_MS;
  for (const a of Object.values(web(lib).proofs ?? {})) {
    if (Date.parse(a.at) < cutoff) continue;
    const list = by.get(a.card);
    if (list) list.push(a);
    else by.set(a.card, [a]);
  }
  return by;
}

/** A card's status in the library now. */
export function cardStatus(lib: Library, card: Card, now: Date = new Date(), grouped = attemptsByCard(lib, now)): ConceptStatus {
  const exposures = web(lib).exposures ?? {};
  const due = card.srs.state !== "new" && Date.parse(card.srs.due) <= now.getTime();
  return conceptStatus(grouped.get(card.id) ?? [], own(exposures, card.id) ? exposures[card.id] : undefined, due);
}

export type TopicEvidence = {
  /** The lowest stage among the topic's studied cards; null until every one of them has one. */
  stage: Stage | null;
  studied: number;
  counts: Record<Stage, number>;
  reviewDue: number;
};

/**
 * A topic's evidence: only cards that have been studied in the proof lane count (spec 26). A written
 * question is marked by the learner, so it proves nothing and holds no topic back (spec 54).
 */
export function topicEvidence(lib: Library, lessonId: string, now: Date = new Date()): TopicEvidence {
  const grouped = attemptsByCard(lib, now);
  const exposures = web(lib).exposures ?? {};
  const counts: Record<Stage, number> = { remembered: 0, applied: 0, connected: 0 };
  let studied = 0;
  let lowest: number | null = Infinity;
  let reviewDue = 0;
  for (const c of lib.cards) {
    if (c.lessonId !== lessonId || c.by || !own(exposures, c.id)) continue;
    studied++;
    const s = cardStatus(lib, c, now, grouped);
    if (s.reviewDue) reviewDue++;
    if (!s.stage) {
      lowest = null;
      continue;
    }
    const i = STAGES.indexOf(s.stage);
    for (let k = 0; k <= i; k++) counts[STAGES[k]]++;
    if (lowest !== null) lowest = Math.min(lowest, i);
  }
  return { stage: studied && lowest !== null && lowest !== Infinity ? STAGES[lowest] : null, studied, counts, reviewDue };
}

/**
 * Cards that can earn proof (spec 26): your own facts and definitions. A quote's question shows its
 * opening words and a picture is never typed, so neither is part of proof of recall yet.
 */
export const provable = (c: Pick<Card, "kind">) => c.kind === "fact";

/** Today's local date, for attempts recorded now. */
export const proofDay = (now: Date = new Date()) => localDay(now);
