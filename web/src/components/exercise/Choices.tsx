"use client";

import { useEffect, useRef } from "react";
import { isCode } from "@/engine/code";

/** The number on a choice, on screens wide enough for a keyboard. */
export function KeyHint({ n }: { n: number }) {
  return (
    <span className="hidden sm:inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border-2 border-current text-[13px] font-extrabold opacity-40" aria-hidden>
      {n}
    </span>
  );
}

/** The choices of a written question (spec 54.6). The number keys pick one too. `verdict` is set once it has been answered. */
export function Choices({ options, answer, picked, verdict, onPick, autoFocus = false }: { options: string[]; answer: string; picked: string | null; verdict: "right" | "wrong" | null; onPick: (value: string) => void; autoFocus?: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (autoFocus) list.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [autoFocus]);
  useEffect(() => {
    if (verdict) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || el?.closest?.("input, textarea, [role=dialog]")) return;
      const value = options[Number(e.key) - 1];
      if (value === undefined) return;
      e.preventDefault();
      onPick(value);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [options, onPick, verdict]);
  return (
    <div ref={list} className="grid grid-cols-1 gap-2.5" role="group" aria-label="Choices">
      {options.map((o, i) => {
        const state = verdict ? (o === answer ? "is-correct" : o === picked ? "is-wrong" : "") : picked === o ? "is-selected" : "";
        const moves = verdict === "right" && o === answer ? "anim-pop" : verdict === "wrong" && o === picked ? "anim-shake" : "";
        return (
          <button key={o} type="button" disabled={!!verdict} aria-pressed={verdict ? undefined : picked === o} className={`tile ${state} ${moves}`} onClick={() => onPick(o)}>
            <KeyHint n={i + 1} />
            <span className={isCode(o) ? "code" : undefined}>{o}</span>
          </button>
        );
      })}
    </div>
  );
}
