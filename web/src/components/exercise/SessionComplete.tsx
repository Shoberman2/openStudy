"use client";

// End of a session (spec 17.2, 27): how it went, the XP from memory and the streak, an optional
// follow-up, one Continue.
import { Flame } from "lucide-react";
import type { ReactNode } from "react";
import type { Streak } from "@/engine/streak";

/** The quiet line under the streak: what tomorrow brings, and a free repair when one was used. */
export function streakNote(s: Streak): string {
  const next = `Come back tomorrow for day ${s.current + 1}.`;
  return s.repairedYesterday ? `You missed yesterday, so it was repaired for free. ${next}` : next;
}

export function SessionComplete({
  title,
  accuracy,
  seconds,
  level,
  xp,
  streak,
  children,
  onContinue,
}: {
  title: string;
  accuracy: number;
  seconds: number;
  level?: number;
  /** XP from memory earned in this drill (spec 27). */
  xp?: number;
  /** The streak as the library has it now, this drill counted (and a change from another tab, as it arrives). */
  streak?: Streak;
  /** One follow-up question shown under the result, such as the exam date after a first drill. */
  children?: ReactNode;
  onContinue: () => void;
}) {
  const mm = Math.floor(seconds / 60);
  const ss = String(seconds % 60).padStart(2, "0");
  return (
    <div className="flex min-h-dvh flex-col">
      <main className="anim-fade mx-auto flex w-full max-w-[640px] flex-1 flex-col items-center px-4 pb-40 pt-16 text-center sm:pt-24">
        <h1 className="text-[32px] font-black leading-tight tracking-tight">{title}</h1>
        {level !== undefined && <p className="mt-1 text-[17px] text-muted">Level {level} of 5</p>}
        <dl className={`mt-10 grid gap-x-12 gap-y-8 ${xp !== undefined && streak ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2"}`}>
          <div>
            <dt className="text-[16px] font-bold text-muted">Accuracy</dt>
            <dd className="num mt-1 text-[30px] font-black">{Math.round(accuracy * 100)}%</dd>
          </div>
          <div>
            <dt className="text-[16px] font-bold text-muted">Time</dt>
            <dd className="num mt-1 text-[30px] font-black">
              {mm}:{ss}
            </dd>
          </div>
          {xp !== undefined && streak && (
            <>
              <div>
                <dt className="text-[16px] font-bold text-muted">From memory</dt>
                <dd className="num mt-1 text-[30px] font-black">{xp} XP</dd>
              </div>
              <div>
                <dt className="text-[16px] font-bold text-muted">Streak</dt>
                <dd className="num mt-1 flex items-center justify-center gap-1.5 text-[30px] font-black">
                  <Flame size={26} strokeWidth={2.75} className="text-yellow" aria-hidden />
                  {streak.current} day{streak.current === 1 ? "" : "s"}
                </dd>
              </div>
            </>
          )}
        </dl>
        {xp !== undefined && streak && streak.current > 0 && <p className="mt-8 max-w-[420px] text-[17px] text-muted">{streakNote(streak)}</p>}
        {children && <div className="mt-12 w-full max-w-[420px] text-left">{children}</div>}
      </main>
      <div className="fixed inset-x-0 bottom-0 bg-paper">
        <div className="mx-auto flex w-full max-w-[640px] justify-end px-4 py-4 sm:py-6">
          <button autoFocus className="btn w-full sm:w-auto sm:min-w-[180px]" onClick={onContinue}>
            Continue
          </button>
        </div>
      </div>
    </div>
  );
}
