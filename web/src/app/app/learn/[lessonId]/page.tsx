"use client";

import { LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Exercise } from "@/engine/exercises";
import { logEvent } from "@/engine/library";
import { addDays, localDay } from "@/engine/util";
import { buildSession, conceptExercises } from "@/engine/session";
import type { Card, Grade } from "@/engine/types";
import { applyWrittenConcepts, needsWrittenConcepts, writerInput, writerPages } from "@/engine/written";
import { applyGrades, finishLesson, withCelebration } from "@/lib/actions";
import { rememberedCards, type Celebration } from "@/engine/celebrate";
import { writeConcepts } from "@/lib/ai";
import { useLibrary } from "@/lib/store";
import { streakOf } from "@/engine/streak";
import { takeShortlistHandoff, useDrillLog } from "@/lib/drill-log";
import { PlusGate } from "@/components/app/PlusGate";
import { Loading } from "@/components/app/AppChrome";
import { SessionPlayer, type SessionSummary, type Source } from "@/components/exercise/SessionPlayer";
import { SessionComplete } from "@/components/exercise/SessionComplete";

function LearnPageSession() {
  const { lessonId } = useParams<{ lessonId: string }>();
  const { lib, ready, update } = useLibrary();
  const router = useRouter();
  const [exercises, setExercises] = useState<Exercise[] | null>(null);
  const [done, setDone] = useState<{ xp: number; s: SessionSummary; celebration: Celebration | null } | null>(null);
  // The drill's cards, and those already remembered when it began (spec 28).
  const drillCards = useRef<{ ids: string[]; remembered: Set<string> }>({ ids: [], remembered: new Set() });
  // Spec 17.2: a class study set without an exam date asks for one after a drill, not in onboarding.
  const [askExam, setAskExam] = useState(false);
  const built = useRef(false);
  // The library's reset id when the drill began: after a Reset in any tab, its finish saves nothing (spec 21).
  const began = useRef<string | undefined>(undefined);
  const drill = useDrillLog(update);
  const lesson = lib.lessons.find((l) => l.id === lessonId);
  const project = lesson ? lib.projects.find((p) => p.id === lesson.projectId) : undefined;

  useEffect(() => {
    if (!ready || built.current || !lesson || !project) return;
    built.current = true;
    began.current = lib.webStudy?.resetId;
    const start = (cards: Card[]) => {
      const ex = buildSession(lesson, cards, lib.profile, new Date(), Math.random, cards.filter((c) => c.projectId === lesson.projectId), { projectType: project.type });
      setExercises(ex);
      const ids = ex.flatMap((e) => e.cardIds);
      drillCards.current = { ids, remembered: rememberedCards(lib, ids) };
      drill.start(ex, lib, { kind: "lesson", cards, shortlist: takeShortlistHandoff(lesson.id) });
      update((l) => logEvent(l, "session_start", { lessonKind: lesson.kind, level: lesson.level, concepts: conceptExercises(ex, cards), projectId: lesson.projectId, lessonId: lesson.id }));
    };
    if (!needsWrittenConcepts(lib, lesson.id)) return start(lib.cards);
    // Spec 13.6: a model rewrites the lesson as questions about ideas the first time it is opened.
    void writeConcepts({ title: lesson.title }, { title: project.title, type: project.type }, writerInput(lib, lesson.id), writerPages(lib, lesson.id)).then((written) => {
      let cards = lib.cards;
      update((l) => {
        const next = applyWrittenConcepts(l, lesson.id, written ?? [], written ? "server" : "none");
        cards = next.cards;
        return next;
      });
      start(cards);
    });
  }, [ready, lesson, project, lib, update, drill]);

  const sourceFor = useCallback(
    (ex: Exercise): Source | null => {
      const card = lib.cards.find((c) => c.id === ex.cardIds[0]);
      const page = card?.pageId ? lib.pages.find((p) => p.id === card.pageId) : undefined;
      if (!project) return null;
      return { book: project.title, header: page?.header, text: page?.text ?? card?.statement, image: page?.image, pageNumber: page?.pageNumber };
    },
    [lib.cards, lib.pages, project],
  );

  const onGraded = useCallback((g: Record<string, Grade>) => update((l) => applyGrades(l, g)), [update]);
  const onFinish = useCallback(
    (s: SessionSummary) => {
      // One clock read for the pilot log, the finish and its moment, so midnight cannot split them.
      const now = new Date();
      const { xp, session, run } = drill.finish(now);
      let celebration: Celebration | null = null;
      update((l) => {
        if (l.webStudy?.resetId !== began.current) return l;
        const out = withCelebration(l, finishLesson(l, lessonId, s, xp, now), { rememberedBefore: drillCards.current.remembered, cardIds: drillCards.current.ids, lessonId, now, session, run });
        celebration = out.celebration;
        return out.lib;
      });
      setDone({ xp, s, celebration });
      const firstDrill = !lib.lessons.some((l) => l.projectId === project?.id && l.sessions > 0);
      setAskExam(!!project && !project.sample && project.type !== "book" && !project.goalDate && firstDrill);
    },
    [update, lessonId, project, lib, drill],
  );

  if (!ready) return <Loading />;
  if (!lesson || !project)
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="font-bold text-muted">This lesson does not exist anymore.</p>
        <Link href="/app" className="btn">
          Home
        </Link>
      </div>
    );
  if (done) {
    return (
      <SessionComplete
        title={`${lesson.title} done`}
        accuracy={done.s.accuracy}
        seconds={done.s.seconds}
        level={lesson.level}
        xp={done.xp}
        streak={streakOf(lib)}
        celebration={done.celebration}
        onContinue={() => router.push(`/app/p/${project.id}`)}
      >
        {askExam && (
          <label className="block rounded-[16px] bg-shelf p-4">
            <span className="block text-[16px] font-extrabold">Got an exam for {project.title}?</span>
            <span className="block text-[15px] text-muted">Add the date and your plan works back from it.</span>
            <input
              type="date"
              aria-label="Exam date"
              min={localDay(addDays(new Date(), 1))}
              value={project.goalDate ?? ""}
              onChange={(e) => update((l) => ({ ...l, projects: l.projects.map((x) => (x.id === project.id ? { ...x, goalDate: e.target.value || undefined } : x)) }))}
              className="input mt-3"
            />
          </label>
        )}
      </SessionComplete>
    );
  }
  // Shown until the writer is done: applying its result marks the lesson as written (spec 13.6).
  if (!exercises && needsWrittenConcepts(lib, lesson.id))
    return (
      <div className="flex min-h-dvh items-center justify-center gap-3 p-6 font-bold text-muted" aria-busy="true">
        <LoaderCircle className="animate-spin" size={22} /> Writing questions for {lesson.title}
      </div>
    );
  if (!exercises) return <Loading />;
  if (!exercises.length)
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="font-bold text-muted">No cards in this lesson yet.</p>
        <Link href={`/app/p/${project.id}`} className="btn">
          Back to the study set
        </Link>
      </div>
    );
  return <SessionPlayer exercises={exercises} sourceFor={sourceFor} onGraded={onGraded} onAttempt={drill.attempt} onSource={drill.source} onFinish={onFinish} onClose={() => router.push(`/app/p/${project.id}`)} />;
}

/** Studying your own projects needs OpenStudy Plus (spec 11.5); sample projects stay open. */
export default function LearnPage() {
  const { lessonId } = useParams<{ lessonId: string }>();
  const { lib, ready } = useLibrary();
  if (!ready) return <Loading />;
  const lesson = lib.lessons.find((l) => l.id === lessonId);
  const project = lesson ? lib.projects.find((p) => p.id === lesson.projectId) : undefined;
  return (
    <PlusGate locked={!!project && !project.sample} from="lesson">
      <LearnPageSession key={lessonId} />
    </PlusGate>
  );
}
