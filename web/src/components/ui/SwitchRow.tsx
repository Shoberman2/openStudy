"use client";

import { useId } from "react";

/** Something that is on or off: what it does on the left, the switch on the right. The whole row turns it. */
export function SwitchRow({ on, onChange, label, note, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; note?: string; disabled?: boolean }) {
  const id = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={`${id}-label`}
      aria-describedby={note ? `${id}-note` : undefined}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="flex min-h-11 w-full cursor-pointer items-start justify-between gap-4 rounded-[12px] text-left focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-blue disabled:cursor-default"
    >
      <span className="min-w-0 pt-1">
        <span id={`${id}-label`} className="block text-[17px] font-bold leading-snug text-balance">
          {label}
        </span>
        {note && (
          <span id={`${id}-note`} className="mt-1 block text-[16px] leading-snug text-balance text-muted">
            {note}
          </span>
        )}
      </span>
      <span aria-hidden className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${on ? "bg-blue" : "bg-line"}`}>
        <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${on ? "left-7" : "left-1"}`} />
      </span>
    </button>
  );
}
