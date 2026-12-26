"use client";

// A written theme's own steps in a drill (spec 54.6): the teaching step, and the question asked alone with
// help to ask for. Each brings its own button, so Enter, focus and the footer follow the step.
import { Check } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { openGrade, type SelfMark } from "@/engine/drill-written";
import type { CheckResult, Exercise } from "@/engine/exercises";
import { coveredPoints } from "@/engine/study";
import type { Grade } from "@/engine/types";
import type { Source } from "./SessionPlayer";
import { Choices } from "./Choices";

type Teach = Extract<Exercise, { type: "teach" }>;
type Ask = Extract<Exercise, { type: "ask" }>;
export type Help = "hint" | "choices";

/**
 * Enter moves on from anywhere on the step, its text field included, where Shift+Enter is a new line. A
 * focused button or link keeps its own Enter, and a held key never runs through several steps.
 */
function useEnter(go: (() => void) | null) {
  useEffect(() => {
    if (!go) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.repeat || e.defaultPrevented) return;
      if ((e.target as HTMLElement | null)?.closest?.("button, a, summary, [role=dialog]")) return;
      e.preventDefault();
      go();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);
}

/** Typing starts at once on a computer. On a phone the keyboard would cover half the question, so it waits for a tap. */
export const typesAtOnce = () => typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;

/**
 * Room under a written question for the panel with its answer, so everything above it can be scrolled clear:
 * the panel's text takes at most 38dvh (then it scrolls), its buttons and edges at most 200px.
 */
export const UNDER_PANEL = "pb-[calc(38dvh+200px)]";

/** A step's text, with its one button always in view under it. `answered`: the answer's panel stands there instead. */
export function Shell({ full, answered = false, children, footer }: { full: boolean; answered?: boolean; children: ReactNode; footer: ReactNode }) {
  return (
    <>
      <div className={full ? `anim-fade mx-auto w-full max-w-[640px] px-4 pt-6 sm:pt-10 ${answered ? UNDER_PANEL : "pb-36"}` : "anim-fade px-5 pt-4 pb-5 sm:px-6"}>{children}</div>
      {footer && (
        <div className={full ? "fixed inset-x-0 bottom-0 z-30 bg-paper" : ""}>
          <div className={full ? "mx-auto flex w-full max-w-[640px] justify-end px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] sm:py-6" : "px-5 pb-5 sm:px-6"}>{footer}</div>
        </div>
      )}
    </>
  );
}

export const PRIMARY = "btn w-full sm:w-auto sm:min-w-[200px]";

/** What the learner wrote before the answer was shown, kept to compare with it. */
export const Wrote = ({ text }: { text: string }) =>
  text.trim() ? (
    <p className="rounded-[14px] bg-shelf px-4 py-3 text-[16px] leading-snug whitespace-pre-line [overflow-wrap:anywhere]" aria-label="What you wrote">
      {text.trim()}
    </p>
  ) : null;

function Field({ value, onChange, placeholder, label, hold }: { value: string; onChange: (v: string) => void; placeholder: string; label: string; hold?: RefObject<HTMLTextAreaElement | null> }) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = hold ?? own;
  useEffect(() => {
    if (typesAtOnce()) ref.current?.focus({ preventScroll: true });
  }, [ref]);
  return <textarea ref={ref} className="input min-h-[120px] max-h-[40dvh] resize-none [field-sizing:content]" value={value} placeholder={placeholder} aria-label={label} enterKeyHint="done" onChange={(e) => onChange(e.target.value)} />;
}

/**
 * A heading that takes the focus when its step opens, unless the field took it: a screen reader reads it
 * out. The step starts at its top, however far the last one was scrolled.
 */
export function useStepFocus<T extends HTMLElement>(when: unknown, full = true) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!full) return;
    window.scrollTo({ top: 0 });
    if (document.activeElement?.tagName !== "TEXTAREA") ref.current?.focus({ preventScroll: true });
  }, [when, full]);
  return ref;
}

/** "What do you already remember about this?", then the idea, its explanation and its quote. Nothing here is graded. */
export function TeachStep({ ex, source, full, paused, onShown, onDone, onSource }: { ex: Teach; source: Source | null; full: boolean; paused: boolean; onShown: (tried: boolean) => void; onDone: () => void; onSource: () => void }) {
  const [text, setText] = useState("");
  const [shown, setShown] = useState(false);
  const heading = useStepFocus<HTMLHeadingElement>(ex.id, full);
  const idea = useRef<HTMLParagraphElement>(null);
  const show = useCallback(() => {
    setShown(true);
    onShown(!!text.trim());
  }, [onShown, text]);
  useEnter(paused ? null : shown ? onDone : show);
  useEffect(() => {
    if (!shown) return;
    idea.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [shown]);

  if (!shown)
    return (
      <Shell key="before" full={full} footer={<button className={PRIMARY} onClick={show}>Show me</button>}>
        <h1 ref={heading} tabIndex={-1} className="text-[30px] font-black leading-tight tracking-tight outline-none">
          {ex.title}
        </h1>
        <p className="mt-3 mb-6 text-[19px] leading-snug">What do you already remember about this?</p>
        <Field value={text} onChange={setText} placeholder="Write what comes to mind" label="What you remember" />
      </Shell>
    );
  return (
    <Shell key="after" full={full} footer={<button className={PRIMARY} onClick={onDone}>Start the questions</button>}>
      <h1 className="text-[30px] font-black leading-tight tracking-tight">{ex.title}</h1>
      {text.trim() && (
        <div className="mt-5">
          <Wrote text={text} />
        </div>
      )}
      <p ref={idea} tabIndex={-1} className="mt-5 text-[22px] font-extrabold leading-snug outline-none">
        {ex.idea}
      </p>
      {ex.teach && <Paragraphs text={ex.teach} className="mt-4 text-[18px] leading-relaxed" />}
      {ex.quote && (
        <figure className="mt-8">
          <blockquote className="serif text-[20px] leading-relaxed">“{ex.quote.text}”</blockquote>
          {source && (
            <figcaption className="mt-1">
              <button className="min-h-[44px] text-left text-[16px] font-bold text-muted hover:text-ink" onClick={onSource}>
                {source.book}
                {source.pageNumber ? `, page ${source.pageNumber}` : ""}
              </button>
            </figcaption>
          )}
        </figure>
      )}
    </Shell>
  );
}

export function Paragraphs({ text, className = "" }: { text: string; className?: string }) {
  return (
    <div className={`${className} space-y-3`}>
      {text.split(/\n{2,}/).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  );
}

const MARKS: [SelfMark, string][] = [
  ["forgot", "Forgot"],
  ["almost", "Almost"],
  ["knew", "Knew it"],
];

/**
 * A written question asked alone. Help comes in steps, only when asked for: a hint, then the choices (picking
 * one answers it at once), then the answer, which the learner marks against its points or in one word.
 */
export function AskStep({
  ex,
  result,
  full,
  paused,
  flag,
  onHelp,
  onChoose,
  onGrade,
  onSkip,
}: {
  ex: Ask;
  result: CheckResult | null;
  full: boolean;
  paused: boolean;
  flag: { flagged: boolean; button: ReactNode };
  onHelp: (step: Help) => void;
  onChoose: (value: string) => void;
  onGrade: (grade: Grade, helped: boolean) => void;
  /** Past a question that was turned down: it is no answer, so nothing is graded. */
  onSkip: () => void;
}) {
  const [text, setText] = useState("");
  const [hint, setHint] = useState(false);
  const [choices, setChoices] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [ticked, setTicked] = useState<boolean[]>([]);
  const [mark, setMark] = useState<SelfMark | null>(null);
  const question = useStepFocus<HTMLHeadingElement>(ex.id, full);
  const answer = useRef<HTMLParagraphElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const goOn = useRef<HTMLButtonElement>(null);
  const helped = hint || choices;

  const show = useCallback(() => {
    setTicked(coveredPoints(text, ex.points, ex.prompt));
    setShown(true);
  }, [ex, text]);
  // A question turned down needs no mark: it is not coming back.
  const { flagged } = flag;
  const canGo = ex.points.length > 0 || mark !== null || flagged;
  const go = useCallback(() => {
    if (flagged) onSkip();
    else if (canGo) onGrade(openGrade({ ticked, mark, helped }), helped);
  }, [canGo, flagged, onGrade, onSkip, ticked, mark, helped]);
  useEnter(paused || result ? null : shown ? go : show);
  useEffect(() => {
    if (shown) answer.current?.focus({ preventScroll: true });
  }, [shown]);
  // Its button is gone once it is pressed: the focus goes to what comes next.
  useEffect(() => {
    if (flagged) goOn.current?.focus({ preventScroll: true });
  }, [flagged]);
  const pick = useCallback(
    (value: string) => {
      setPicked(value);
      onChoose(value);
    },
    [onChoose],
  );

  // The ladder's next step, while there is one.
  const next: { step: Help; label: string } | null = !hint && !choices && ex.hint ? { step: "hint", label: "I need a hint" } : !choices && ex.options ? { step: "choices", label: "Show me the choices" } : null;
  const help = () => {
    if (!next) return;
    if (next.step === "hint") {
      setHint(true);
      if (typesAtOnce()) field.current?.focus({ preventScroll: true });
    } else setChoices(true);
    onHelp(next.step);
  };

  const footer = result ? null : shown ? (
    <button ref={goOn} className={PRIMARY} disabled={!canGo} onClick={go}>
      Continue
    </button>
  ) : (
    <button className={PRIMARY} onClick={show}>
      Show the answer
    </button>
  );
  return (
    <Shell full={full} answered={!!result} footer={footer}>
      <h1 ref={question} tabIndex={-1} className="text-[26px] font-extrabold leading-snug tracking-tight outline-none">
        {ex.prompt}
      </h1>
      <p className={hint && !shown ? "mt-4 text-[17px] text-muted" : "sr-only"} role="status">
        {hint && !shown ? ex.hint : ""}
      </p>
      {shown ? (
        <div className="anim-fade mt-6 space-y-6">
          <Wrote text={text} />
          <p ref={answer} tabIndex={-1} className="text-[19px] font-bold leading-snug outline-none">
            {ex.answer}
          </p>
          {ex.points.length > 0 && (
            <fieldset>
              <legend className="mb-1 text-[17px] text-muted">Tick what you had</legend>
              {ex.points.map((p, i) => (
                <PointRow key={i} text={p} on={!!ticked[i]} onChange={(on) => setTicked((t) => ex.points.map((_, j) => (j === i ? on : !!t[j])))} />
              ))}
            </fieldset>
          )}
          {ex.why && <p className="text-[17px] leading-relaxed">{ex.why}</p>}
          {!ex.points.length && <SelfMarks value={mark} onChange={setMark} />}
          {flag.button}
        </div>
      ) : choices && ex.options ? (
        <div className="anim-fade mt-6">
          <Choices options={ex.options} answer={ex.answer} picked={picked} verdict={result ? (result.verdict === "wrong" ? "wrong" : "right") : null} onPick={pick} autoFocus />
        </div>
      ) : (
        <div className="mt-6">
          <Field value={text} onChange={setText} placeholder="Say it in your own words" label="Your answer" hold={field} />
        </div>
      )}
      {!shown && !result && next && (
        <button className="mt-3 min-h-[44px] text-[17px] font-extrabold text-blue hover:underline" onClick={help}>
          {next.label}
        </button>
      )}
    </Shell>
  );
}

/** A row with a check the learner can press: a real checkbox underneath, so Space toggles it and Enter still moves on. */
export function PointRow({ text, on, onChange, children }: { text: string; on: boolean; onChange: (on: boolean) => void; children?: ReactNode }) {
  return (
    <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-[12px] py-2.5 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue">
      <input type="checkbox" className="sr-only" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className={`mt-px flex h-6 w-6 flex-none items-center justify-center rounded-full border-2 transition-colors ${on ? "anim-pop border-green bg-green text-white" : "border-[var(--line-strong)]"}`} aria-hidden>
        {on && <Check size={15} strokeWidth={3.5} />}
      </span>
      <span className={`min-w-0 flex-1 text-[17px] leading-snug ${on ? "font-bold" : ""}`}>
        {text}
        {children}
      </span>
    </label>
  );
}

function SelfMarks({ value, onChange }: { value: SelfMark | null; onChange: (m: SelfMark) => void }) {
  return (
    <fieldset>
      <legend className="sr-only">How well did you know it?</legend>
      <div className="grid grid-cols-3 gap-1 rounded-full bg-shelf p-1">
        {MARKS.map(([m, label]) => (
          <label
            key={m}
            className={`flex h-11 cursor-pointer items-center justify-center rounded-full text-[16px] font-extrabold transition-colors has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-blue ${value === m ? "bg-paper text-ink shadow-sm" : "text-muted"}`}
          >
            <input type="radio" name="mark" className="sr-only" checked={value === m} onChange={() => onChange(m)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** "Not a good question": quiet, under every answered written question. Enter on it presses it instead of moving on. */
export function FlagButton({ flagged, onFlag, className = "" }: { flagged: boolean; onFlag: () => void; className?: string }) {
  return (
    <span className={`inline-flex min-h-[44px] items-center text-[16px] font-bold text-muted ${className}`} role="status">
      {flagged ? (
        "We will not ask it again."
      ) : (
        <button type="button" className="min-h-[44px] hover:text-ink hover:underline" onClick={onFlag} onKeyDown={(e) => e.key === "Enter" && e.stopPropagation()}>
          Not a good question
        </button>
      )}
    </span>
  );
}
