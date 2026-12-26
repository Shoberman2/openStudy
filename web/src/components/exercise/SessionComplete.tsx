"use client";

// End of a session (spec 17.2, 27, 28): the moment, if any, how it went, the XP from memory and the
// streak, an optional follow-up, one Continue.
import { Check, Flame } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { celebrationWords, type Celebration } from "@/engine/celebrate";
import type { Streak } from "@/engine/streak";
import { Ring } from "@/components/ui/basics";

/** The moment's ring (spec 28): it fills from where it was, once, with a light tap on phones that have one. */
function CelebrationRing({ kind, from, to }: { kind: Celebration["kind"]; from: number; to: number }) {
  const [value, setValue] = useState(from);
  useEffect(() => {
    let second = 0;
    // Two frames, so the ring is drawn where it was before it fills.
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setValue(to));
    });
    if ("vibrate" in navigator) navigator.vibrate(12);
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [to]);
  const streak = kind === "streak";
  return (
    <div className="mb-6" aria-hidden data-testid="celebration">
      <Ring value={value} size={112} stroke={10} color={streak ? "var(--yellow)" : "var(--green)"}>
        {streak ? <Flame size={44} strokeWidth={2.5} className="text-yellow" /> : <Check size={48} strokeWidth={3} className="text-green" />}
      </Ring>
    </div>
  );
}

/** The quiet line under the streak: what tomorrow brings, and a free repair when one was used. */
export function streakNote(s: Streak): string {
  const next = `Come back tomorrow for day ${s.current + 1}.`;
  return s.repairedYesterday ? `You missed yesterday, so it was repaired for free. ${next}` : next;
}

const STAT = "text-[16px] font-bold text-muted";
const VALUE = "num mt-1 text-[30px] font-black";

export function SessionComplete({
  title,
  accuracy,
  seconds,
  level,
  xp,
  asked = 0,
  fromMemory = 0,
  streak,
  celebration,
  children,
  onContinue,
}: {
  title: string;
  accuracy: number;
  seconds: number;
  level?: number;
  /** XP from memory earned in this drill (spec 27). */
  xp?: number;
  /**
   * Written questions asked alone, and those answered with no help (spec 54.6). Any at all, and the screen
   * leads with what came from memory instead of accuracy.
   */
  asked?: number;
  fromMemory?: number;
  /** The streak as the library has it now, this drill counted (and a change from another tab, as it arrives). */
  streak?: Streak;
  /** The one moment this drill reached (spec 28). */
  celebration?: Celebration | null;
  /** One follow-up question shown under the result, such as the exam date after a first drill. */
  children?: ReactNode;
  onContinue: () => void;
}) {
  const words = celebration ? celebrationWords(celebration) : null;
  const mm = Math.floor(seconds / 60);
  const ss = String(seconds % 60).padStart(2, "0");
  const time = (
    <div>
      <dt className={STAT}>Time</dt>
      <dd className={VALUE}>
        {mm}:{ss}
      </dd>
    </div>
  );
  const days = streak && (
    <div>
      <dt className={STAT}>Streak</dt>
      <dd className={`${VALUE} flex items-center justify-center gap-1.5`}>
        <Flame size={26} strokeWidth={2.75} className="text-yellow" aria-hidden />
        {streak.current} day{streak.current === 1 ? "" : "s"}
      </dd>
    </div>
  );
  return (
    <div className="flex min-h-dvh flex-col">
      <main className="anim-fade mx-auto flex w-full max-w-[640px] flex-1 flex-col items-center px-4 pb-40 pt-16 text-center sm:pt-24">
        {celebration && words && <CelebrationRing kind={celebration.kind} from={words.from} to={words.to} />}
        <h1 className="text-[32px] font-black leading-tight tracking-tight">{words?.title ?? title}</h1>
        {words ? <p className="mt-1 max-w-[440px] text-[17px] text-muted">{words.line}</p> : level !== undefined && <p className="mt-1 text-[17px] text-muted">Level {level} of 5</p>}
        {asked > 0 ? (
          <dl className="mt-10 grid w-full max-w-[440px] grid-cols-2 gap-x-12 gap-y-10">
            <div className="col-span-2">
              <dt className="text-[17px] font-bold text-muted">From memory</dt>
              <dd className="num mt-1 text-[56px] font-black leading-none tracking-tight">
                {fromMemory} of {asked}
              </dd>
            </div>
            {time}
            {days}
            {/* Typed answers in the same review keep their XP (spec 27). */}
            {!!xp && (
              <div className="col-span-2">
                <dt className={STAT}>Typed answers</dt>
                <dd className={VALUE}>{xp} XP</dd>
              </div>
            )}
          </dl>
        ) : (
          <dl className={`mt-10 grid gap-x-12 gap-y-8 ${xp !== undefined && streak ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2"}`}>
            <div>
              <dt className={STAT}>Accuracy</dt>
              <dd className={VALUE}>{Math.round(accuracy * 100)}%</dd>
            </div>
            {time}
            {xp !== undefined && streak && (
              <div>
                <dt className={STAT}>From memory</dt>
                <dd className={VALUE}>{xp} XP</dd>
              </div>
            )}
            {xp !== undefined && days}
          </dl>
        )}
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
