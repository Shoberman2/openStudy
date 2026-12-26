"use client";

import { isCode } from "@/engine/code";
import { CircleCheck, CircleX, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { checkAnswer, type Answer, type CheckResult, type Exercise } from "@/engine/exercises";
import { isWrittenQuestion } from "@/engine/drill-written";
import { answerCurrent, answeredAny, current, dropCard, isFinished, passTeach, progress, startSession, type SessionState } from "@/engine/session";
import type { Grade } from "@/engine/types";
import { ProgressBar, Sheet } from "@/components/ui/basics";
import { ExerciseView, instructionFor } from "./ExerciseView";
import { AskStep, FlagButton, TeachStep, UNDER_PANEL, type Help } from "./Written";
import { SourceThumb } from "@/components/app/SourceImage";

export type Source = { book: string; header?: string; text?: string; image?: string; pageNumber?: number };

export type SessionSummary = {
  total: number;
  correctFirst: number;
  applyCorrect: number;
  mistakes: number;
  accuracy: number;
  seconds: number;
  maxCombo: number;
  /** Written questions asked alone (spec 54.6), and those answered with no help and at least half right. */
  asked?: number;
  fromMemory?: number;
};

/** One checked answer, for the device-only study log (spec 23). `first`: the first try at this exercise in the session. */
export type AttemptInfo = { ex: Exercise; verdict: CheckResult["verdict"]; first: boolean };

type Props = {
  exercises: Exercise[];
  mode?: "full" | "embedded";
  sourceFor?: (ex: Exercise) => Source | null;
  onGraded?: (grades: Record<string, Grade>) => void;
  onAttempt?: (a: AttemptInfo) => void;
  /** The source page was opened for this exercise (spec 26: reading it helps every card from that page). */
  onSource?: (ex: Exercise) => void;
  /** A written theme's idea was uncovered; `tried`: something was written first (spec 54.6). */
  onTeach?: (tried: boolean) => void;
  /** Help was asked for on a question asked alone. */
  onHelp?: (step: Help) => void;
  /** "Not a good question": its card is never asked again. Without this the player does not offer it. */
  onFlag?: (cardId: string) => void;
  onFinish: (s: SessionSummary) => void;
  onClose?: () => void;
};

export function SessionPlayer({ exercises, mode = "full", sourceFor, onGraded, onAttempt, onSource, onTeach, onHelp, onFlag, onFinish, onClose }: Props) {
  const [state, setState] = useState<SessionState>(() => startSession(exercises));
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [pending, setPending] = useState<SessionState | null>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  // A missed exercise comes back with the same id (mistakes re-queue). Counting attempts gives every
  // showing a fresh view, so the last try's filled blanks or selection never linger while the answer
  // has been cleared (that left Check disabled with no way forward).
  const [attempt, setAttempt] = useState(0);
  // The question on screen was turned down ("Not a good question").
  const [flagged, setFlagged] = useState(false);
  const ex = current(state);
  const full = mode === "full";
  // A picture exercise shows its whole page, so every card of the drill from that page is helped from
  // then on, as if the source were opened (spec 26).
  useEffect(() => {
    if (ex?.type === "picture") onSource?.(ex);
  }, [ex, onSource]);

  /** Grades an answer and logs it; the state it leads to is shown once the learner moves on. */
  const commit = useCallback(
    (ans: Answer) => {
      if (!ex) return null;
      const r = checkAnswer(ex, ans);
      const first = !state.attempts[ex.id];
      // Help on a question asked alone: a hint or its choices shown before the answer.
      const helped = ex.type === "ask" && (ans.kind === "choice" || (ans.kind === "recall" && ans.helped));
      const { state: next, newlyGraded } = answerCurrent(state, r.verdict, r.grade, helped);
      // The attempt is logged before the grade moves the card on, so the log still sees the due date
      // this drill read (spec 26: an answer on a due date another tab already moved earns nothing).
      onAttempt?.({ ex, verdict: r.verdict, first });
      if (Object.keys(newlyGraded).length) onGraded?.(newlyGraded);
      if (typeof navigator !== "undefined" && "vibrate" in navigator && full) {
        try {
          navigator.vibrate(r.verdict === "wrong" ? [30, 40, 30] : 12);
        } catch {
          /* ignore */
        }
      }
      return { r, next };
    },
    [ex, state, onGraded, onAttempt, full],
  );

  const check = useCallback(
    (a?: Answer) => {
      const ans = a ?? answer;
      if (!ans || result) return;
      const done = commit(ans);
      if (!done) return;
      setResult(done.r);
      setPending(done.next);
    },
    [answer, result, commit],
  );

  const moveOn = useCallback(
    (to: SessionState) => {
      // A question turned down does not come back later in the drill.
      const next = flagged && ex?.cardIds[0] ? dropCard(to, ex.cardIds[0]) : to;
      // The source sheet belongs to the question just answered; it never stays open over the next one.
      setSourceOpen(false);
      setResult(null);
      setAnswer(null);
      setFlagged(false);
      setAttempt((n) => n + 1);
      setState(next);
      setPending(null);
      if (isFinished(next)) {
        // Every question was turned down and none answered: there is no result to show.
        if (onClose && !answeredAny(next)) return onClose();
        onFinish({
          total: next.total,
          correctFirst: next.correctFirst,
          applyCorrect: next.applyCorrect,
          mistakes: next.mistakes,
          accuracy: next.total ? (next.correctFirst + next.applyCorrect) / next.total : 0,
          seconds: Math.round((Date.now() - next.startedAt) / 1000),
          maxCombo: next.maxCombo,
          asked: next.asked,
          fromMemory: next.fromMemory,
        });
      }
    },
    [ex, flagged, onFinish, onClose],
  );
  const next = useCallback(() => {
    if (pending) moveOn(pending);
  }, [pending, moveOn]);

  // A written theme's own steps (spec 54.6).
  const choose = useCallback((value: string) => check({ kind: "choice", value }), [check]);
  const grade = useCallback(
    (g: Grade, helped: boolean) => {
      const done = commit({ kind: "recall", grade: g, helped });
      if (done) moveOn(done.next);
    },
    [commit, moveOn],
  );
  // Turned down before it was marked: passed as it is, with no grade, miss or recall counted.
  const skip = useCallback(() => moveOn(state), [moveOn, state]);
  const taught = useCallback(() => moveOn(passTeach(state)), [moveOn, state]);
  const shownIdea = useCallback((tried: boolean) => onTeach?.(tried), [onTeach]);
  const helpUsed = useCallback((step: Help) => onHelp?.(step), [onHelp]);
  const ownSteps = ex?.type === "teach" || ex?.type === "ask";

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      // While the source sheet is open, Enter is the sheet's: it never moves the drill on underneath it.
      if (sourceOpen) return;
      // A written theme's own steps take Enter themselves until their question is answered.
      if (ownSteps && !result) return;
      if (e.key === "Enter" && !e.shiftKey) {
        if (result) {
          e.preventDefault();
          next();
        } else if (answer && tag !== "TEXTAREA") {
          e.preventDefault();
          check();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, result, answer, next, check, sourceOpen, ownSteps]);

  // Opt-in hook for automated browser tests (localStorage "os-debug" = "1").
  useEffect(() => {
    try {
      if (localStorage.getItem("os-debug") === "1") (window as unknown as { __osEx?: Exercise }).__osEx = ex;
    } catch {
      /* ignore */
    }
  }, [ex]);

  const source = useMemo(() => (ex && sourceFor ? sourceFor(ex) : null), [ex, sourceFor]);
  const shown = pending ?? state;
  const autoChecked = ex?.type === "match" || ex?.type === "flash" || ex?.type === "explain" || ex?.type === "picture";

  if (!ex) {
    // Nothing playable (an empty build): say so instead of a blank screen.
    if (!exercises.length)
      return (
        <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
          <p className="font-bold text-muted">No questions to practice here yet.</p>
          {onClose && (
            <button className="btn" onClick={onClose}>
              Back
            </button>
          )}
        </div>
      );
    return null;
  }

  const openSource = () => {
    setSourceOpen(true);
    onSource?.(ex);
  };
  const flagButton =
    onFlag && ex.cardIds[0] && isWrittenQuestion(ex) ? (
      <FlagButton
        flagged={flagged}
        onFlag={() => {
          setFlagged(true);
          onFlag(ex.cardIds[0]);
        }}
      />
    ) : null;

  const body = ownSteps ? (
    ex.type === "teach" ? (
      <TeachStep key={ex.id} ex={ex} source={source} full={full} paused={sourceOpen} onShown={shownIdea} onDone={taught} onSource={openSource} />
    ) : ex.type === "ask" ? (
      <AskStep key={`${ex.id}:${attempt}`} ex={ex} result={result} full={full} paused={sourceOpen} flag={{ flagged, button: flagButton }} onHelp={helpUsed} onChoose={choose} onGrade={grade} onSkip={skip} />
    ) : null
  ) : (
    <div className={full ? `mx-auto w-full max-w-[640px] px-4 pt-6 sm:pt-10 ${result && isWrittenQuestion(ex) ? UNDER_PANEL : "pb-48"}` : "px-5 pt-4 pb-5 sm:px-6"}>
      {/* A plain question needs no "Choose the right answer" line; other instructions say what to do. */}
      {instructionFor(ex) !== "Choose the right answer" && <p className="kicker mb-3">{instructionFor(ex)}</p>}
      <ExerciseView
        key={`${ex.id}:${attempt}`}
        ex={ex}
        result={result}
        onAnswer={setAnswer}
        onSubmit={(a) => check(a)}
        compact={!full}
        image={source?.image ? { key: source.image, pageNumber: source.pageNumber } : undefined}
        onReveal={() => onSource?.(ex)}
      />
    </div>
  );

  const footer = result ? (
    <Feedback result={result} source={ex.type === "picture" ? null : source} onSource={openSource} onSeen={() => onSource?.(ex)} onContinue={next} full={full} written={isWrittenQuestion(ex)} flag={flagButton} flagged={flagged} />
  ) : ownSteps ? null : (
    <div className={full ? "bg-paper" : ""}>
      <div className={full ? "mx-auto flex w-full max-w-[640px] justify-end px-4 py-4 sm:py-6" : "px-5 pb-5 sm:px-6"}>
        {!autoChecked && (
          <button className={`btn btn-green ${full ? "w-full sm:w-auto sm:min-w-[180px]" : "btn-block"}`} disabled={!answer} onClick={() => check()}>
            Check
          </button>
        )}
      </div>
    </div>
  );

  const sheet = source && (
    <Sheet open={sourceOpen} onClose={() => setSourceOpen(false)} label="Source page">
      <p className="kicker">From</p>
      <p className="mb-4 pr-8 text-[20px] font-extrabold">{source.book}</p>
      {source.image && <SourceThumb imageKey={source.image} pageNumber={source.pageNumber} className="mb-4" />}
      <div className="rounded-[14px] border-2 border-line bg-[var(--page-paper)] p-5">
        {source.header && <p className="mb-3 text-center text-[13px] font-bold text-muted">{source.header}</p>}
        <p className="serif text-[18px] leading-relaxed whitespace-pre-line">{source.text}</p>
      </div>
    </Sheet>
  );

  if (!full) {
    return (
      <div>
        <div className="flex items-center gap-3 px-5 pt-5 sm:px-6">
          <div className="flex-1">
            <ProgressBar value={progress(shown)} color="green" label="Progress" />
          </div>
        </div>
        {body}
        {footer}
        {sheet}
      </div>
    );
  }

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 bg-paper">
        <div className="mx-auto flex w-full max-w-[640px] items-center gap-3 px-4 py-4">
          <button onClick={onClose} aria-label="Close session" className="-ml-1 rounded-full p-1.5 text-muted hover:bg-shelf">
            <X size={26} strokeWidth={2.75} />
          </button>
          <div className="flex-1">
            <ProgressBar value={progress(shown)} color="green" label="Lesson progress" />
          </div>
        </div>
      </header>
      {body}
      <div className="fixed inset-x-0 bottom-0 z-30">{footer}</div>
      {sheet}
    </div>
  );
}

/**
 * `onSeen`: the page image was opened full size, which shows the page like the source sheet does. `written`:
 * a written question says why its answer is right, in plain ink; its text scrolls on a small screen, so
 * Continue never leaves it, and its page is one press away instead of a picture in the way.
 */
function Feedback({
  result,
  source,
  onSource,
  onSeen,
  onContinue,
  full,
  written,
  flag,
  flagged,
}: {
  result: CheckResult;
  source: Source | null;
  onSource: () => void;
  onSeen: () => void;
  onContinue: () => void;
  full: boolean;
  written: boolean;
  flag: ReactNode;
  flagged: boolean;
}) {
  const ok = result.verdict !== "wrong";
  const tone = ok ? "green" : "red";
  const goOn = useRef<HTMLButtonElement>(null);
  // Its button is gone once it is pressed: the focus goes to what comes next.
  useEffect(() => {
    if (flagged) goOn.current?.focus({ preventScroll: true });
  }, [flagged]);
  const continueButton = (
    <button ref={goOn} autoFocus={full} className={`btn btn-${tone} ${full ? "w-full sm:w-auto sm:min-w-[180px]" : "btn-block sm:w-auto sm:min-w-[160px]"}`} onClick={onContinue}>
      Continue
    </button>
  );
  const heading = (
    <div className={`flex items-center gap-2.5 text-[22px] font-black ${ok ? "text-green" : "text-red"}`}>
      {ok ? <CircleCheck size={28} strokeWidth={2.75} /> : <CircleX size={28} strokeWidth={2.75} />}
      {ok ? (result.verdict === "close" ? "Correct, almost" : "Correct") : "Not quite"}
    </div>
  );
  const solution = !ok && !result.diff && (
    <p className="mt-2 font-bold text-red">
      <span className="opacity-80">Correct answer: </span>
      <span className={isCode(result.solution) ? "code" : undefined}>{result.solution}</span>
    </p>
  );
  return (
    <div
      className={`${full ? "anim-slide-up" : "anim-fade rounded-b-[18px]"} ${ok ? "bg-green-soft" : "bg-red-soft"}`}
      role="status"
      aria-live="polite"
    >
      {written ? (
        <div className={full ? "mx-auto w-full max-w-[640px] px-4 pt-5 pb-[max(12px,env(safe-area-inset-bottom))] sm:pt-6 sm:pb-5" : "px-5 py-5 sm:px-6"}>
          <div className={full ? "max-h-[38dvh] overflow-y-auto" : ""}>
            {heading}
            {solution}
            {result.why && <p className="mt-2 text-[17px] leading-relaxed text-ink">{result.why}</p>}
          </div>
          <div className="mt-4 flex flex-col gap-1 sm:flex-row-reverse sm:items-center sm:justify-between sm:gap-6">
            {continueButton}
            {(source || flag) && (
              <div className="flex flex-wrap items-center justify-between gap-x-6 sm:justify-start">
                {source && (
                  <button onClick={onSource} onKeyDown={(e) => e.key === "Enter" && e.stopPropagation()} className="min-h-[44px] text-left text-[16px] font-bold text-muted hover:text-ink hover:underline">
                    See the page
                  </button>
                )}
                {flag}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className={full ? "mx-auto w-full max-w-[640px] px-4 py-5 sm:py-6" : "px-5 py-5 sm:px-6"}>
          {heading}
          {result.note && <p className={`mt-1.5 font-bold ${ok ? "text-green" : "text-red"}`}>{result.note}</p>}
          {solution}
          {result.diff && (
            <p className="serif mt-2 text-[18px] leading-relaxed">
              {result.diff.map((d, i) => (
                <span key={i} className={d.status === "missing" ? "font-semibold text-red underline decoration-2 underline-offset-4" : d.status === "extra" ? "text-muted line-through" : ""}>
                  {d.word}{" "}
                </span>
              ))}
            </p>
          )}
          {source?.image && <SourceThumb imageKey={source.image} pageNumber={source.pageNumber} className="mt-3" onOpen={onSeen} />}
          <div className={`mt-4 flex flex-col-reverse gap-3 sm:flex-row sm:items-center ${source ? "sm:justify-between" : "sm:justify-end"}`}>
            {source && (
              <button onClick={onSource} className={`flex items-center gap-2 text-left text-[15px] font-bold ${ok ? "text-green" : "text-red"} hover:underline`}>
                <span className="line-clamp-1">From {source.book}</span>
              </button>
            )}
            {continueButton}
          </div>
        </div>
      )}
    </div>
  );
}
