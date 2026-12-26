"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Exercise } from "@/engine/exercises";
import { PRACTICE_TEST_READY_LESSONS, READY_LEVEL, readyLessonCount } from "@/engine/plan";
import { buildFromCards, buildPracticeTest, scoreTest, type TestResult } from "@/engine/session";
import type { Grade } from "@/engine/types";
import { applyGrades, finishPractice, finishTest, withCelebration } from "@/lib/actions";
import { rememberedCards, type Celebration } from "@/engine/celebrate";
import { openRun } from "@/engine/pilot";
import { memoryPoint } from "@/lib/drill-log";
import { useWrittenLog } from "@/lib/written-drill";
import { useLibrary } from "@/lib/store";
import { streakOf } from "@/engine/streak";
import { freeToStudy } from "@/engine/lookup";
import { PlusGate } from "@/components/app/PlusGate";
import { Loading } from "@/components/app/AppChrome";
import { Ring } from "@/components/ui/basics";
import { SessionPlayer, type AttemptInfo, type SessionSummary } from "@/components/exercise/SessionPlayer";
import { TestPlayer, type TestAnswer } from "@/components/exercise/TestPlayer";
import { SessionComplete } from "@/components/exercise/SessionComplete";

function TestPageSession() {
  const { projectId } = useParams<{ projectId: string }>();
  const { lib, ready, update } = useLibrary();
  const router = useRouter();
  const [exercises, setExercises] = useState<Exercise[] | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [review, setReview] = useState<Exercise[] | null>(null);
  const built = useRef(false);
  // The library's reset id when the test began: after a Reset in any tab, its results save nothing (spec 21).
  const began = useRef<string | undefined>(undefined);
  const project = lib.projects.find((p) => p.id === projectId);

  useEffect(() => {
    if (!ready || built.current || !project) return;
    built.current = true;
    began.current = lib.webStudy?.resetId;
    const lessons = lib.lessons.filter((l) => l.projectId === project.id);
    setExercises(buildPracticeTest(lessons, lib.cards.filter((c) => c.projectId === project.id), Math.random, 20, { projectType: project.type }));
  }, [ready, project, lib.lessons, lib.cards, lib.webStudy?.resetId]);

  const onDone = useCallback(
    (answers: TestAnswer[]) => {
      const cards = lib.cards.filter((c) => c.projectId === projectId);
      const r = scoreTest(answers, cards);
      const grades: Record<string, Grade> = {};
      for (const a of answers) for (const id of a.ex.cardIds) grades[id] ??= a.grade;
      // XP from memory (spec 27): each first answer typed right, on a card not asked earlier in the test.
      const seen = new Set<string>();
      let xp = 0;
      for (const a of answers) {
        xp += memoryPoint({ ex: a.ex, verdict: a.verdict, first: true }, seen);
        for (const id of a.ex.cardIds) seen.add(id);
      }
      const props = { projectId, accuracy: Math.round(r.accuracy * 100) / 100, weakLessons: r.weakLessons.join(","), questions: r.total };
      update((l) => (l.webStudy?.resetId !== began.current ? l : finishTest(l, grades, xp, props)));
      setResult(r);
    },
    [lib.cards, projectId, update],
  );

  const [reviewDone, setReviewDone] = useState<{ xp: number; s: SessionSummary; celebration: Celebration | null } | null>(null);
  // The review's cards, and those already remembered when it began (spec 28).
  // The review records no proof of recall (spec 26), so it celebrates no idea as Remembered; its moment
  // goes to the pilot run it began in.
  const reviewCards = useRef<{ ids: string[]; remembered: Set<string>; run: string }>({ ids: [], remembered: new Set(), run: "" });
  // XP from memory in the review of misses (spec 27).
  const missXP = useRef({ xp: 0, seen: new Set<string>() });
  const onMissAttempt = useCallback((a: AttemptInfo) => {
    const t = missXP.current;
    t.xp += memoryPoint(a, t.seen);
    for (const id of a.ex.cardIds) t.seen.add(id);
  }, []);
  const onReviewDone = useCallback(
    (s: SessionSummary) => {
      const xp = missXP.current.xp;
      // One clock read for the finish and its moment, so midnight cannot split them.
      const now = new Date();
      let celebration: Celebration | null = null;
      update((l) => {
        if (l.webStudy?.resetId !== began.current) return l;
        const out = withCelebration(l, finishPractice(l, s, review?.length ?? 0, xp, now), { rememberedBefore: reviewCards.current.remembered, cardIds: reviewCards.current.ids, now, session: "", run: reviewCards.current.run });
        celebration = out.celebration;
        return out.lib;
      });
      setReviewDone({ xp, s, celebration });
    },
    [update, review],
  );
  const onGraded = useCallback((g: Record<string, Grade>) => update((l) => applyGrades(l, g)), [update]);
  const written = useWrittenLog(update);

  if (!ready) return <Loading />;
  if (!project)
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="font-bold text-muted">This project is not on your shelf.</p>
        <Link href="/app" className="btn">
          Home
        </Link>
      </div>
    );
  if (reviewDone) {
    return (
      <SessionComplete
        title="Misses reviewed"
        accuracy={reviewDone.s.accuracy}
        seconds={reviewDone.s.seconds}
        xp={reviewDone.xp}
        asked={reviewDone.s.asked}
        fromMemory={reviewDone.s.fromMemory}
        streak={streakOf(lib)}
        celebration={reviewDone.celebration}
        onContinue={() => router.push(`/app/p/${project.id}`)}
      />
    );
  }
  if (review) return <SessionPlayer exercises={review} onGraded={onGraded} onAttempt={onMissAttempt} {...written} onFinish={onReviewDone} onClose={() => router.push(`/app/p/${project.id}`)} />;
  if (result) {
    const titleOf = (id: string) => lib.lessons.find((l) => l.id === id)?.title ?? "Lesson";
    const orderOf = (id: string) => lib.lessons.find((l) => l.id === id)?.order ?? 0;
    const missed = lib.cards.filter((c) => result.missedCardIds.includes(c.id));
    return (
      <div className="flex min-h-dvh flex-col">
        <main className="anim-fade mx-auto w-full max-w-[640px] flex-1 px-4 pb-44 pt-12 sm:pt-16">
          <div className="flex flex-col items-center text-center">
            <Ring value={result.accuracy} size={132} stroke={14} color={result.accuracy >= 0.7 ? "var(--green)" : "var(--red)"}>
              <div>
                <div className="text-[32px] font-black leading-none">{Math.round(result.accuracy * 100)}%</div>
                <div className="mt-1 text-[13px] font-extrabold text-muted">
                  {result.correct} of {result.total}
                </div>
              </div>
            </Ring>
            <h1 className="mt-6 text-[28px] font-black leading-tight tracking-tight">Practice test done</h1>
            <p className="mt-1 text-muted">{project.title}</p>
          </div>
          <section className="card mt-8 p-5" aria-label="Accuracy by lesson">
            <h2 className="mb-3 font-black">By topic</h2>
            <ul className="grid grid-cols-1 gap-3.5">
              {result.perLesson
                .slice()
                .sort((a, b) => orderOf(a.lessonId) - orderOf(b.lessonId))
                .map((l) => (
                  <li key={l.lessonId}>
                    <div className="mb-1 flex items-baseline justify-between gap-3">
                      <span className="truncate font-bold">{titleOf(l.lessonId)}</span>
                      <span className={`flex-none text-[14px] font-extrabold ${l.accuracy >= 0.7 ? "text-green" : "text-red"}`}>
                        {l.correct} of {l.total}
                      </span>
                    </div>
                    <div className="progress !h-3">
                      <span style={{ width: `${Math.max(4, l.accuracy * 100)}%`, ["--fill" as string]: l.accuracy >= 0.7 ? "var(--green)" : "var(--red)" }} />
                    </div>
                  </li>
                ))}
            </ul>
            {result.weakLessons.length > 0 && (
              <p className="mt-4 text-[14px] font-bold text-muted">Lessons under 70% move to the front of your plan.</p>
            )}
          </section>
        </main>
        <div className="fixed inset-x-0 bottom-0 border-t-2 border-line bg-paper">
          <div className="mx-auto flex w-full max-w-[640px] flex-col-reverse gap-3 px-4 py-4 sm:flex-row sm:justify-end sm:py-6">
            <Link href={`/app/p/${project.id}`} className="btn btn-secondary sm:min-w-[160px]">
              Back to project
            </Link>
            {missed.length > 0 && buildFromCards(missed, lib.cards.filter((c) => c.projectId === project.id), () => 0.5, { projectType: project.type }).length > 0 && (
              <button
                className="btn sm:min-w-[200px]"
                onClick={() => {
                  const ex = buildFromCards(missed, lib.cards.filter((c) => c.projectId === project.id), Math.random, { projectType: project.type });
                  const ids = ex.flatMap((e) => e.cardIds);
                  reviewCards.current = { ids, remembered: rememberedCards(lib, ids), run: openRun(lib)?.id ?? "" };
                  setReview(ex);
                }}
              >
                Review your misses
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
  if (!exercises) return <Loading />;
  if (!exercises.length)
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="font-bold text-muted">No cards to test yet.</p>
        <Link href={`/app/p/${project.id}`} className="btn">
          Back
        </Link>
      </div>
    );
  return <TestPlayer exercises={exercises} title={project.title} onDone={onDone} onClose={() => router.push(`/app/p/${project.id}`)} />;
}

/** Practice tests on your own projects need OpenStudy Plus (spec 11.5). */
export default function TestPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { lib, ready } = useLibrary();
  if (!ready) return <Loading />;
  const project = lib.projects.find((p) => p.id === projectId);
  if (project && readyLessonCount(lib.lessons.filter((l) => l.projectId === projectId)) < PRACTICE_TEST_READY_LESSONS) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="font-bold text-muted">Reach level {READY_LEVEL} in {PRACTICE_TEST_READY_LESSONS} topics to take your practice test.</p>
        <Link href={`/app/p/${project.id}`} className="btn">
          Back to project
        </Link>
      </div>
    );
  }
  return (
    <PlusGate locked={!!project && !freeToStudy(project)} from="test">
      <TestPageSession key={projectId} />
    </PlusGate>
  );
}
