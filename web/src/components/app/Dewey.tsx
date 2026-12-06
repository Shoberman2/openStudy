"use client";

// Dewey (spec 46): OpenStudy's owl in a graduation cap. Tap Dewey on Home to ask anything about your notes;
// the answer comes from the notes, with where it came from (spec 10.7).
import { useRef, useState } from "react";
import type { Library } from "@/engine/types";
import { Sheet } from "@/components/ui/basics";
import { AskBox } from "./AskBox";

export const DEWEY = "Dewey";

/** Dewey's picture: transparent, no frame. `size` is its width; the art is 336 by 436. */
export function DeweyImage({ size }: { size: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src="/dewey.svg" alt="" width={size} height={Math.round((size * 436) / 336)} className="flex-none select-none" draggable={false} />
  );
}

/** Home's scope for a question (spec 10.7): every study set's pages, sample sets only when they are all there is. */
export function askAllPages(lib: Library) {
  const own = lib.projects.filter((p) => !p.sample);
  const ids = new Set((own.length ? own : lib.projects).map((p) => p.id));
  return lib.pages.filter((p) => p.projectId && ids.has(p.projectId));
}

/** "Ask Dewey" on Home: the owl opens a sheet that asks your notes. */
export function AskDewey({ lib, update }: { lib: Library; update: (fn: (l: Library) => Library) => void }) {
  const [open, setOpen] = useState(false);
  // Closing the sheet gives keyboard focus back to this card, also in Safari, where a click does not focus a button.
  const card = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={card}
        type="button"
        onClick={() => setOpen(true)}
        className="mt-10 flex w-full items-center gap-4 rounded-[16px] border-2 border-line p-4 text-left transition-transform hover:bg-shelf active:translate-y-[1px]"
        aria-label={`Ask ${DEWEY}, the owl, about your notes`}
        data-testid="ask-dewey"
      >
        <DeweyImage size={64} />
        <span className="min-w-0">
          <span className="block text-[20px] font-black">Ask {DEWEY}</span>
          <span className="block text-[16px] text-muted">Anything about your notes</span>
        </span>
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} label={`Ask ${DEWEY}`} returnFocus={card}>
        <div className="flex flex-col items-center pt-2 text-center">
          <DeweyImage size={96} />
          <h2 className="mt-3 text-[26px] font-black">Ask {DEWEY}</h2>
          <p className="mt-1 max-w-[380px] text-[16px] text-muted">{DEWEY} answers from your notes and shows where each answer came from.</p>
        </div>
        <div className="mt-5">
          <AskBox lib={lib} pages={askAllPages(lib)} scope="all" label="Ask about your notes" update={update} autoFocus />
        </div>
      </Sheet>
    </>
  );
}
