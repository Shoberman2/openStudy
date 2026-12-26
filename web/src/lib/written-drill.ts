"use client";

// What the drill screens share for written questions (spec 54.6): the page an exercise came from, and
// what is counted when the idea is uncovered, help is asked for, or a question is turned down.
import { useMemo } from "react";
import { flagQuestion } from "@/engine/drill-written";
import type { Exercise } from "@/engine/exercises";
import { logEvent } from "@/engine/library";
import type { Library } from "@/engine/types";
import type { Source } from "@/components/exercise/SessionPlayer";

/**
 * The page behind an exercise, for its source sheet. A written question keeps its question and answer in
 * one string (`statement`), which is no source: without a page it has none.
 */
export function sourceOf(lib: Pick<Library, "projects" | "pages" | "cards">, ex: Exercise): Source | null {
  const project = lib.projects.find((p) => p.id === ex.projectId);
  if (!project) return null;
  const card = lib.cards.find((c) => c.id === ex.cardIds[0]);
  const pageId = ex.type === "teach" ? ex.quote?.pageId : card?.pageId;
  const page = pageId ? lib.pages.find((p) => p.id === pageId) : undefined;
  if (!page && (ex.type === "teach" || card?.by)) return null;
  return { book: project.title, header: page?.header, text: page?.text ?? card?.statement, image: page?.image, pageNumber: page?.pageNumber };
}

/** The player's callbacks for written questions, the same in every drill. */
export function useWrittenLog(update: (fn: (l: Library) => Library) => void) {
  return useMemo(
    () => ({
      onTeach: (tried: boolean) => update((l) => logEvent(l, "teach_shown", { tried })),
      onHelp: (step: "hint" | "choices") => update((l) => logEvent(l, "help_used", { step })),
      onFlag: (cardId: string) => update((l) => flagQuestion(l, cardId)),
    }),
    [update],
  );
}
