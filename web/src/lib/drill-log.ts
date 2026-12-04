"use client";

// The device-only study log for one drill (spec 23): pilot events while a pilot run is open, and
// study days always. A study day needs a finished drill on your own material with at least one
// first try at a typed-from-memory answer on a card that was new or due when the drill began.
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Exercise } from "@/engine/exercises";
import { appendPilotEvent, openRun, recordActivity } from "@/engine/pilot";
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

type Track = {
  id: string;
  started: number;
  sample: boolean;
  /** Per card, from the library as it was when the drill began. */
  eligible: Map<string, Eligibility>;
  sampleCards: Set<string>;
  /** The Reset epoch the drill began under; nothing is written once another Reset happened. */
  resetId: string | undefined;
  /** The pilot run the drill began in ("" when none): its events never go into a later run. */
  run: string;
  firstProduction: boolean;
  qualifying: number;
  answered: number;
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
      const sampleCards = new Set<string>();
      for (const e of exercises)
        for (const id of e.cardIds) {
          const card = byId.get(id);
          eligible.set(id, eligibilityOf(card, now));
          if (!card || sampleProjects.has(card.projectId)) sampleCards.add(id);
        }
      const t: Track = {
        id: newId(),
        started: now.getTime(),
        sample: exercises.every((e) => sampleProjects.has(e.projectId)),
        eligible,
        sampleCards,
        resetId: lib.webStudy?.resetId,
        // Set from the stored library when the start is recorded below (the passed copy can be older).
        run: "",
        firstProduction: false,
        qualifying: 0,
        answered: 0,
      };
      track.current = t;
      const n = { new: 0, due: 0, early: 0 };
      for (const v of eligible.values()) n[v]++;
      update((l) => {
        t.run = openRun(l)?.id ?? "";
        return appendPilotEvent(
          l,
          "drill_started",
          {
            session: t.id,
            kind: opts.kind,
            sample: t.sample,
            shortlist: opts.shortlist,
            items: exercises.length,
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
      if (!t || !a.first) return;
      t.answered++;
      if (!PRODUCTION.has(a.ex.type)) return;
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
              { session: t.id, mode: a.ex.type, verdict: a.verdict, eligible, assisted: false, ms: now.getTime() - t.started },
              now,
              `${t.id}:first`,
              t.run,
            ),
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
      if (l.webStudy?.resetId !== t.resetId) return l;
      const next = appendPilotEvent(
        l,
        "drill_finished",
        { session: t.id, qualifying: t.qualifying, answered: t.answered, seconds: Math.round((now.getTime() - t.started) / 1000) },
        now,
        `${t.id}:finish`,
        t.run,
      );
      return t.sample ? next : recordActivity(next, t.qualifying, now, t.id);
    });
  }, [update]);

  return useMemo(() => ({ start, attempt, finish }), [start, attempt, finish]);
}
