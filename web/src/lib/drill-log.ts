"use client";

// The device-only study log for one drill (spec 23): pilot events while a pilot run is open, and
// study days always. A study day needs a finished drill on your own material with at least one
// first try at a typed-from-memory answer on a card that was new or due when the drill began.
import { useCallback, useMemo, useRef } from "react";
import type { Exercise } from "@/engine/exercises";
import { appendPilotEvent, recordActivity } from "@/engine/pilot";
import { isDue } from "@/engine/srs";
import type { Card, Library } from "@/engine/types";
import { newId } from "@/engine/util";
import type { AttemptInfo } from "@/components/exercise/SessionPlayer";

/** Typed from memory: the answer is produced, not picked from choices. */
export const PRODUCTION = new Set<Exercise["type"]>(["type", "term-type", "q-recall"]);

export type Eligibility = "new" | "due" | "early";

/** Snapshotted when the drill starts, before any answer moves the card's schedule. */
export function eligibilityOf(card: Card | undefined, now: Date): Eligibility {
  if (!card) return "early";
  if (card.srs.state === "new") return "new";
  return isDue(card.srs, now) ? "due" : "early";
}

type Track = { id: string; started: number; sample: boolean; eligible: Map<string, Eligibility>; firstProduction: boolean; qualifying: number; answered: number };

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

  const start = useCallback(
    (exercises: Exercise[], cards: Card[], opts: { sample: boolean; kind: "lesson" | "review" | "connection"; shortlist?: string }) => {
      if (!exercises.length) return;
      const now = new Date();
      const byId = new Map(cards.map((c) => [c.id, c]));
      const eligible = new Map<string, Eligibility>();
      for (const e of exercises) for (const id of e.cardIds) eligible.set(id, eligibilityOf(byId.get(id), now));
      const t: Track = { id: newId(), started: now.getTime(), sample: opts.sample, eligible, firstProduction: false, qualifying: 0, answered: 0 };
      track.current = t;
      const n = { new: 0, due: 0, early: 0 };
      for (const v of eligible.values()) n[v]++;
      update((l) =>
        appendPilotEvent(
          l,
          "drill_started",
          {
            session: t.id,
            kind: opts.kind,
            sample: opts.sample,
            shortlist: opts.shortlist,
            items: exercises.length,
            production: exercises.filter((e) => PRODUCTION.has(e.type)).length,
            eligible_new: n.new,
            eligible_due: n.due,
            eligible_early: n.early,
          },
          now,
          `${t.id}:start`,
        ),
      );
    },
    [update],
  );

  const attempt = useCallback(
    (a: AttemptInfo) => {
      const t = track.current;
      if (!t || !a.first) return;
      t.answered++;
      if (!PRODUCTION.has(a.ex.type)) return;
      const eligible = a.ex.cardIds.every((id) => t.eligible.get(id) === "new" || t.eligible.get(id) === "due");
      if (eligible) t.qualifying++;
      if (t.firstProduction) return;
      t.firstProduction = true;
      const now = new Date();
      // Logged at once, so an abandoned drill still shows its first typed answer.
      update((l) =>
        appendPilotEvent(l, "first_production_submitted", { session: t.id, mode: a.ex.type, verdict: a.verdict, eligible, assisted: false, ms: now.getTime() - t.started }, now, `${t.id}:first`),
      );
    },
    [update],
  );

  const finish = useCallback(() => {
    const t = track.current;
    if (!t) return;
    track.current = null;
    const now = new Date();
    update((l) => {
      const next = appendPilotEvent(
        l,
        "drill_finished",
        { session: t.id, qualifying: t.qualifying, answered: t.answered, seconds: Math.round((now.getTime() - t.started) / 1000) },
        now,
        `${t.id}:finish`,
      );
      return t.sample ? next : recordActivity(next, t.qualifying, now);
    });
  }, [update]);

  return useMemo(() => ({ start, attempt, finish }), [start, attempt, finish]);
}
