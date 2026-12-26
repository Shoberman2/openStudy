"use client";

// The device-only study log for one drill (spec 23): pilot events while a pilot run is open, and
// study days always. A study day needs a finished drill on your own material with at least one
// first try at a typed-from-memory answer on a card that was new or due when the drill began.
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Exercise } from "@/engine/exercises";
import { questionsIn } from "@/engine/drill-written";
import { isCode, typedCodeTokens } from "@/engine/code";
import { daysBetween, markExposed, proofDay, provable, recordStudyAttempt } from "@/engine/mastery";
import { appendPilotEvent, openRun, recordActivity } from "@/engine/pilot";
import { recordStreakDay, streakOf } from "@/engine/streak";
import { isDue } from "@/engine/srs";
import { QUANTITY_RIGHT, checkTyped, quantity, quantityOff } from "@/engine/check";
import { containsTerm, normalizeAnswer } from "@/engine/text";
import type { Card, Library } from "@/engine/types";
import { newId } from "@/engine/util";
import type { AttemptInfo } from "@/components/exercise/SessionPlayer";

/** Typed from memory: the answer is produced, not picked from choices. */
export const PRODUCTION = new Set<Exercise["type"]>(["type", "term-type", "q-recall"]);

export type Eligibility = "new" | "due" | "early";
/** A finished drill: its XP from memory, its proof session (spec 26) and the pilot run it began in ("" for none). */
export type DrillEnd = { xp: number; session: string; run: string };

/** Snapshotted when the drill starts, before any answer moves the card's schedule. */
export function eligibilityOf(card: Card | undefined, now: Date): Eligibility {
  if (!card) return "early";
  if (card.srs.state === "new") return "new";
  return isDue(card.srs, now) ? "due" : "early";
}

type Track = {
  id: string;
  started: number;
  sample: boolean;
  /** Per card, from the library as it was when the drill began. */
  eligible: Map<string, Eligibility>;
  /** Per card, when it was due as the drill began (absent for a new card). */
  dueAt: Map<string, string>;
  /** Cards already answered in this drill: a later typed answer for one of them was helped. */
  seen: Set<string>;
  sampleCards: Set<string>;
  /** Your own facts and definitions in this drill: the cards that can earn proof (spec 26). */
  proofCards: Set<string>;
  /** The page each card of this drill came from: reading a page's source helps every card from it. */
  pageOf: Map<string, string>;
  /** The Reset epoch the drill began under; nothing is written once another Reset happened. */
  resetId: string | undefined;
  /** The pilot run the drill began in ("" when none): its events never go into a later run. */
  run: string;
  firstProduction: boolean;
  qualifying: number;
  answered: number;
  /** XP from memory (spec 27): first answers typed right, unhelped. */
  xp: number;
};

/** sessionStorage handoff from "Start this drill" to the drill it opens. */
export const SHORTLIST_HANDOFF = "openstudy.pilot.shortlist";

export function takeShortlistHandoff(lessonId: string): string | undefined {
  try {
    const raw = sessionStorage.getItem(SHORTLIST_HANDOFF);
    if (!raw) return undefined;
    const h = JSON.parse(raw) as { lessonId?: string; id?: string };
    if (h.lessonId !== lessonId || typeof h.id !== "string") return undefined;
    sessionStorage.removeItem(SHORTLIST_HANDOFF);
    return h.id;
  } catch {
    return undefined;
  }
}

export function useDrillLog(update: (fn: (l: Library) => Library) => void) {
  const track = useRef<Track | null>(null);
  // A screen left while its questions were still being written never showed a drill, so its late start is not one.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const start = useCallback(
    (exercises: Exercise[], lib: Library, opts: { kind: "lesson" | "review" | "connection"; shortlist?: string; cards?: Card[] }) => {
      if (!exercises.length || !mounted.current) return;
      const now = new Date();
      const byId = new Map((opts.cards ?? lib.cards).map((c) => [c.id, c]));
      const sampleProjects = new Set(lib.projects.filter((p) => p.sample).map((p) => p.id));
      const eligible = new Map<string, Eligibility>();
      const dueAt = new Map<string, string>();
      const sampleCards = new Set<string>();
      const proofCards = new Set<string>();
      const pageOf = new Map<string, string>();
      for (const e of exercises)
        for (const id of e.cardIds) {
          const card = byId.get(id);
          if (card?.pageId) pageOf.set(id, card.pageId);
          eligible.set(id, eligibilityOf(card, now));
          if (card && card.srs.state !== "new") dueAt.set(id, card.srs.due);
          if (!card || sampleProjects.has(card.projectId)) sampleCards.add(id);
          else if (provable(card)) proofCards.add(id);
        }
      const t: Track = {
        id: newId(),
        started: now.getTime(),
        sample: exercises.every((e) => sampleProjects.has(e.projectId)),
        eligible,
        dueAt,
        seen: new Set(),
        sampleCards,
        proofCards,
        pageOf,
        resetId: lib.webStudy?.resetId,
        // Set from the stored library when the start is recorded below (the passed copy can be older).
        run: "",
        firstProduction: false,
        qualifying: 0,
        answered: 0,
        xp: 0,
      };
      track.current = t;
      const n = { new: 0, due: 0, early: 0 };
      for (const v of eligible.values()) n[v]++;
      // First exposure (spec 26): every card of your own material that can earn proof (a fact or a
      // definition) shown in this drill, even if it is left.
      const own = [...t.proofCards];
      update((l) => {
        t.run = openRun(l)?.id ?? "";
        return appendPilotEvent(
          l.webStudy?.resetId === t.resetId ? markExposed(l, own, now) : l,
          "drill_started",
          {
            session: t.id,
            kind: opts.kind,
            sample: t.sample,
            shortlist: opts.shortlist,
            // A written theme's teaching step is not a question (spec 54.6).
            items: questionsIn(exercises).length,
            production: exercises.filter((e) => PRODUCTION.has(e.type)).length,
            eligible_new: n.new,
            eligible_due: n.due,
            eligible_early: n.early,
          },
          now,
          `${t.id}:start`,
          t.run,
        );
      });
    },
    [update],
  );

  const attempt = useCallback(
    (a: AttemptInfo) => {
      const t = track.current;
      if (!t) return;
      // Helped: a card already answered in this drill, or an answer printed in the question.
      t.xp += memoryPoint(a, t.seen);
      const assisted = a.ex.cardIds.some((id) => t.seen.has(id)) || answerShown(a.ex);
      for (const id of a.ex.cardIds) t.seen.add(id);
      if (!a.first) return;
      t.answered++;
      if (!PRODUCTION.has(a.ex.type)) {
        // A chosen answer still reviews the card (moves its due date), so it is kept as a review that
        // proves nothing: another tab's typed answer on the old due date then earns no credit.
        const chosen = chosenChange(t, a, new Date());
        if (chosen) update(chosen);
        return;
      }
      const proof = proofChange(t, a, assisted, new Date());
      if (proof) update(proof);
      const eligible = a.ex.cardIds.every((id) => t.eligible.get(id) === "new" || t.eligible.get(id) === "due");
      // Sample cards never count toward a study day, even inside a mixed review.
      if (eligible && !a.ex.cardIds.some((id) => t.sampleCards.has(id))) t.qualifying++;
      if (t.firstProduction) return;
      t.firstProduction = true;
      const now = new Date();
      // Logged at once, so an abandoned drill still shows its first typed answer.
      update((l) =>
        l.webStudy?.resetId !== t.resetId
          ? l
          : appendPilotEvent(
              l,
              "first_production_submitted",
              { session: t.id, mode: a.ex.type, verdict: a.verdict, eligible, assisted, ms: now.getTime() - t.started },
              now,
              `${t.id}:first`,
              t.run,
            ),
      );
    },
    [update],
  );

  /** The source page was opened: every card of this drill from that page counts as helped from now on (spec 26). */
  const source = useCallback((ex: Exercise) => {
    const t = track.current;
    if (!t) return;
    for (const id of helpedBySource(t.pageOf, ex.cardIds)) t.seen.add(id);
  }, []);

  /**
   * Ends the drill and returns its XP from memory, its proof session and the pilot run it began in
   * (0 and "" when no drill was started).
   */
  const finish = useCallback((now: Date = new Date()): DrillEnd => {
    const t = track.current;
    if (!t) return { xp: 0, session: "", run: "" };
    track.current = null;
    update((l) => {
      if (l.webStudy?.resetId !== t.resetId) return l;
      // The streak as this drill leaves it (the page records the day with the rest of the finish).
      const before = streakOf(l, now);
      const after = streakOf(recordStreakDay(l, now), now);
      const next = appendPilotEvent(
        l,
        "drill_finished",
        {
          session: t.id,
          qualifying: t.qualifying,
          answered: t.answered,
          seconds: Math.round((now.getTime() - t.started) / 1000),
          xp: t.xp,
          streak: after.current,
          streak_day: !before.studiedToday,
          repaired: !before.studiedToday && after.repairedYesterday,
        },
        now,
        `${t.id}:finish`,
        t.run,
      );
      return t.sample ? next : recordActivity(next, t.qualifying, now, t.id);
    });
    return { xp: t.xp, session: t.id, run: t.run };
  }, [update]);

  return useMemo(() => ({ start, attempt, source, finish }), [start, attempt, source, finish]);
}

/**
 * Proof of recall (spec 26): the first typed answer from memory for each card of your own material in
 * a drill, kept whether or not a pilot run is open; a pilot run also logs it, without the answer.
 */
function proofChange(t: Track, a: AttemptInfo, assisted: boolean, now: Date): ((l: Library) => Library) | null {
  const cards = a.ex.cardIds.filter((id) => t.proofCards.has(id));
  if (!cards.length) return null;
  return (l) => {
    if (l.webStudy?.resetId !== t.resetId) return l;
    let next = l;
    for (const card of cards) {
      const dueAt = stillDue(next, card, t.eligible.get(card) === "new" ? undefined : t.dueAt.get(card));
      next = recordStudyAttempt(
        next,
        { card, mode: "recall", session: t.id, at: now.toISOString(), day: proofDay(now), dueAt, began: new Date(t.started).toISOString(), assisted, verdict: a.verdict },
        now,
      );
      const seenAt = next.webStudy?.exposures;
      const exposed = seenAt && Object.prototype.hasOwnProperty.call(seenAt, card) ? seenAt[card] : undefined;
      next = appendPilotEvent(
        next,
        "proof_attempted",
        {
          session: t.id,
          card,
          proof: "recall",
          mode: a.ex.type,
          due: t.eligible.get(card),
          assisted,
          verdict: a.verdict,
          exposed_days: exposed ? daysBetween(exposed.day, proofDay(now)) : undefined,
        },
        now,
        `${t.id}:proof:${card}`,
        t.run,
      );
    }
    return next;
  };
}

/**
 * A first answer picked from choices (or a self-check) on your own facts: it reviews the card, so it is
 * kept, marked chosen and helped, never as proof. "apply" never reviews a card, so it leaves nothing.
 */
function chosenChange(t: Track, a: AttemptInfo, now: Date): ((l: Library) => Library) | null {
  if (a.ex.type === "apply") return null;
  const cards = a.ex.cardIds.filter((id) => t.proofCards.has(id));
  if (!cards.length) return null;
  const began = new Date(t.started).toISOString();
  return (l) => {
    if (l.webStudy?.resetId !== t.resetId) return l;
    let next = l;
    for (const card of cards)
      next = recordStudyAttempt(next, { card, mode: "recall", session: t.id, at: now.toISOString(), day: proofDay(now), began, assisted: true, chosen: true, verdict: a.verdict }, now);
    return next;
  };
}

/**
 * The due date a drill read for a card, while it is still the card's: once another tab, a Practice Test
 * or another drill reviewed the card, its due date moved, and an answer on the old one earns nothing (spec 26).
 */
export function stillDue(lib: Library, card: string, read: string | undefined): string | undefined {
  if (read === undefined) return undefined;
  const c = lib.cards.find((x) => x.id === card);
  return c && c.srs.state !== "new" && c.srs.due === read ? read : undefined;
}

/**
 * XP from memory (spec 27): 1 for a first answer typed right (a typed answer, a term for its definition,
 * or the rest of a quote from its opening words, when they are not the whole quote) on a card not yet seen in the session, its source not
 * opened, and the answer not printed in the question. Choices, self-checks, retries and re-asked
 * questions earn nothing. `seen` is the session's cards answered (or whose page was opened) before this one.
 */
export function memoryPoint(a: AttemptInfo, seen: ReadonlySet<string>): number {
  if (!a.first || a.verdict !== "correct" || !PRODUCTION.has(a.ex.type)) return 0;
  if (a.ex.cardIds.some((id) => seen.has(id))) return 0;
  // A quote's opening words are its question, not its answer, unless they are the whole quote.
  if (a.ex.type === "q-recall") return a.ex.target.split(/\s+/).filter(Boolean).length > a.ex.starts.split(/\s+/).filter(Boolean).length ? 1 : 0;
  return answerShown(a.ex) ? 0 : 1;
}

/** The cards a source page shows the answers of: the exercise's own, and every card from the same page. */
export function helpedBySource(pageOf: Map<string, string>, cardIds: string[]): string[] {
  const pages = new Set(cardIds.map((id) => pageOf.get(id)).filter((p): p is string => !!p));
  return [...new Set([...cardIds, ...[...pageOf].filter(([, page]) => pages.has(page)).map(([id]) => id)])];
}

/**
 * A run of the question's words that the grader would mark correct as the answer: "25 percent" in the
 * question for the answer "25%", or a number written with commas. Copying it is not recall.
 */
function gradedFrom(text: string, answer: string): boolean {
  // Words split at spaces, dashes, slashes and brackets ("result—25 percent" shows "25 percent"); and
  // again at anything that is not part of a word or a number ("result-25 percent", "result:25 percent"),
  // where a minus sign right before a number, after anything but a letter or digit, stays with it:
  // "change:-25 percent" shows "-25 percent", not "25 percent".
  const tokenizations = [text.split(/[\s—–/()[\]{}"“”]+/), [...text.matchAll(/(?:(?<![\p{L}\p{N}])[-−](?=\p{N}))?[\p{L}\p{N}%$€£¥.,'’]+/gu)].map((m) => m[0])];
  const want = answer.split(/\s+/).filter(Boolean).length + 3;
  for (const tokens of tokenizations) {
    const words = tokens.filter(Boolean);
    const longest = Math.min(words.length, want);
    for (let n = 1; n <= longest; n++)
      for (let i = 0; i + n <= words.length; i++) {
        const span = tidy(words.slice(i, i + n).join(" "));
        if (span && checkTyped(span, answer) === "correct") return true;
      }
  }
  return false;
}

/**
 * The answer, or part of it, is on screen before it is typed, so typing it is not recall (spec 26): it
 * is printed in the question as the grader reads it (code token by token, spacing ignored; text
 * normalized), or a quote's opening words are shown.
 */
export function answerShown(ex: Exercise): boolean {
  if (ex.type === "q-recall") return true;
  if (ex.type === "type") return printedIn(ex.prompt, ex.answer);
  if (ex.type === "term-type") return printedIn(ex.definition, ex.answer);
  return false;
}

const tidy = (s: string) => s.replace(/^[("'“‘]+|[)"'”’,.;:!?]+$/g, "");

const MULTIPLIER: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, trillion: 1e12 };
/** `short` names the same unit as `long`: same first letter, its letters in order ("kg" and "kilograms", "km" and "kilometers"). */
function abbreviates(short: string, long: string): boolean {
  if (!short || short[0] !== long[0]) return false;
  let i = 0;
  for (const ch of long) if (ch === short[i]) i++;
  return i === short.length;
}
/** The word on a number fits the answer's unit: "3m", "3-meter", "5kg" or "25km" may show it; "3D" or "3rd" does not. */
function unitFits(word: string, unit: string): boolean {
  const w = word.toLowerCase();
  const u = unit.toLowerCase().replace(/[^\p{L}]/gu, "");
  if (/^(?:st|nd|rd|th)$/.test(w)) return false;
  if (!w) return true;
  // A unit that is only a sign ("%") is not named by a word: "25kg" does not show "25%".
  if (!u) return !unit.trim();
  return abbreviates(w, u) || abbreviates(u, w);
}

/**
 * Each number in a text as it may be read, with the words after it. Digits inside a word ("IPv4") are
 * not a number, and ".25" is 0.25. A minus sign right before the digits ("-25", "change:-25", "−25") makes
 * it negative; one that may be a hyphen or a subtraction (after a letter or digit, as in "delta-25", or
 * apart from the digits, as in "− 25") gives both readings.
 */
function numberReadings(text: string, want: number): { value: number; word: string; spans: string[] }[] {
  const out: { value: number; word: string; spans: string[] }[] = [];
  // Commas only group thousands ("1,500"); "RGB(1,0,0)" is three numbers, not 100.
  for (const m of text.matchAll(/\d{1,3}(?:,\d{3})+(?!\d)(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+/g)) {
    const at = m.index;
    if (/[\p{L}\p{N}_]/u.test(text[at - 1] ?? "")) continue;
    const value = Number((m[0].startsWith(".") ? "0" : "") + m[0].replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    const close = /[-−]/.test(text[at - 1] ?? "") ? at - 1 : -1;
    const spaced = close < 0 && /[-−]/.test(text[at - 2] ?? "") && /\s/.test(text[at - 1] ?? "") ? at - 2 : -1;
    const sign = close >= 0 ? close : spaced;
    const glued = sign >= 0 && close >= 0 && !/[\p{L}\p{N}]/u.test(text[sign - 1] ?? "");
    // "minus 25" or "negative 25" may be a sign or a subtraction ("100 minus 25"): both readings.
    const said = sign < 0 && /(?:^|[^\p{L}])(?:minus|negative)\s+$/iu.test(text.slice(Math.max(0, at - 12), at));
    const values = sign < 0 && !said ? [value] : glued ? [-value] : [-value, value];
    // The number as written, then with the words after it ("25 percent", "1.5 million", "25%"), words
    // split at spaces, dashes, hyphens, slashes and brackets ("1.5 million—how" and "1.5-million-person"
    // show "1.5 million"). `word`: letters written onto the number ("km" in "25km", "D" in "3D") or
    // joined to it by a hyphen ("meter" in "3-meter").
    const after = text.slice(at + m[0].length);
    const suffix = after.match(/^[^\s—–\-/()[\]{}"“”,;]*/)![0];
    const word = suffix.match(/^\p{L}+/u)?.[0] ?? (suffix ? "" : (after.match(/^-(\p{L}+)/u)?.[1] ?? ""));
    const rest = after.slice(suffix.length).split(/[\s—–\-/()[\]{}"“”]+/).filter(Boolean).slice(0, want);
    // "1.5m", "20k" or "3bn" may also be millions, thousands or billions.
    const scale = MULTIPLIER[word.toLowerCase()];
    for (const v of values) {
      if (scale) out.push({ value: v * scale, word: "", spans: [] });
      const head = `${v < 0 ? "-" : ""}${m[0].startsWith(".") ? "0" : ""}${m[0]}`;
      const spans: string[] = [];
      // A word joined by a hyphen is read with the number: "3-D" is not "3" alone.
      for (let n = word && !suffix ? 1 : 0; n <= rest.length; n++) spans.push(tidy([head + suffix, ...rest.slice(0, n)].join(" ")));
      out.push({ value: v, word, spans });
    }
  }
  return out;
}

const ALNUM = /[\p{L}\p{N}]/u;
const SIGN = /[-−–+±]/;
/** Letters, digits and "_" make one name in code: "my_head" holds no "head". */
const IDENT = /[\p{L}\p{N}_]/u;
/**
 * Some piece of the question that a learner could copy and that the grader marks right: "±5%" for
 * "-5%", "head(df)" or "::" inside quotes or backticks. A piece never starts or ends inside a word (a
 * name, in code: "my_head" gives no "head"). For a number, it also never starts at a colon or a comma, at
 * the digits after a sign or a decimal point, or ends before a hyphen and a word ("IPv4", "3D", "3-D",
 * ".25%", "change:-25" and "RGB(1,0,0)" give no "4", "3", "25" or "100").
 */
function copyable(text: string, answer: string, kind: "quantity" | "code"): boolean {
  const word = kind === "code" ? IDENT : ALNUM;
  const inside = (k: number) => k > 0 && k < text.length && word.test(text[k - 1]) && word.test(text[k]);
  const max = answer.length * 2 + 20;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i]) || inside(i)) continue;
    if (kind === "quantity") {
      if (/[:;,!?]/.test(text[i]) || (text[i] === "." && /\p{N}/u.test(text[i + 1] ?? ""))) continue;
      if (/\p{N}/u.test(text[i]) && ((SIGN.test(text[i - 1] ?? "") && !ALNUM.test(text[i - 2] ?? "")) || /[.,]/.test(text[i - 1] ?? ""))) continue;
    }
    for (let j = i + 1; j <= Math.min(text.length, i + max); j++) {
      if (inside(j)) continue;
      const piece = text.slice(i, j).trim();
      if (!piece) continue;
      if (kind === "quantity") {
        // A number joined to a word by a hyphen is read with it: "3-D" gives no "3".
        if (/\p{N}/u.test(text[j - 1]) && text[j] === "-" && /\p{L}/u.test(text[j + 1] ?? "")) continue;
        // Commas inside a number only group thousands: "1,0,0" in "RGB(1,0,0)" is not 100.
        if (/\d,(?!\d{3}(?!\d))\d/.test(piece)) continue;
      }
      if (checkTyped(piece, answer) === "correct") return true;
    }
  }
  return false;
}

function printedIn(text: string, answer: string): boolean {
  // A quantity is shown when a piece of the question the grader would accept can be copied ("±5%"), its
  // number is in the question with the same sign ("-25" does not show "25%"), or words the grader would
  // accept for it are ("25 percent", "1.5 million").
  const q = quantity(answer);
  if (q) {
    if (copyable(text, answer, "quantity")) return true;
    const want = answer.split(/\s+/).filter(Boolean).length + 2;
    // A word on the number names what it counts: "3D" or "3rd" does not show "3 meters"; "3m", "3-meter" or "25km" do.
    // A number the grader would accept (within 2%, sign kept) shows it: "1.49m" shows "1,500,000 people".
    return numberReadings(text, want).some((r) => (quantityOff(r.value, q.n) <= QUANTITY_RIGHT && unitFits(r.word, q.unit)) || r.spans.some((s) => checkTyped(s, answer) === "correct"));
  }
  // Code is read as the grader reads it, case included: "true" in the question does not show "TRUE".
  if (isCode(answer)) {
    if (gradedFrom(text, answer) || copyable(text, answer, "code")) return true;
    const want = typedCodeTokens(answer);
    const have = typedCodeTokens(text);
    if (!want.length) return false;
    for (let i = 0; i + want.length <= have.length; i++) if (want.every((tok, j) => have[i + j] === tok)) return true;
    return false;
  }
  if (containsTerm(text, answer)) return true;
  if (gradedFrom(text, answer)) return true;
  const a = normalizeAnswer(answer);
  return !!a && containsTerm(normalizeAnswer(text), a);
}
