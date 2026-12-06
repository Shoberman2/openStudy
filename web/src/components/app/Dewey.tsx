"use client";

// Dewey (spec 46): OpenStudy's owl in a graduation cap. Tap Dewey on Home to ask anything about your notes;
// the answer comes from the notes, with where it came from (spec 10.7).
import { useRef, useState } from "react";
import type { Library } from "@/engine/types";
import { Sheet } from "@/components/ui/basics";
import { useImportQueue } from "@/lib/import-queue";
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

/**
 * "Ask Dewey" on Home: a round button with the owl in the bottom-right corner, as the assistant is on
 * every Spencer product (spec 46). It opens a sheet that asks your notes.
 */
export function AskDewey({ lib, update }: { lib: Library; update: (fn: (l: Library) => Library) => void }) {
  const [open, setOpen] = useState(false);
  // Closing the sheet gives keyboard focus back to this button, also in Safari, where a click does not focus a button.
  const card = useRef<HTMLButtonElement>(null);
  // While files are read, the import line runs along the bottom: the owl sits above it.
  const { reading } = useImportQueue();
  return (
    <>
      <button
        ref={card}
        type="button"
        onClick={() => setOpen(true)}
        className={`fixed right-4 z-30 grid h-14 w-14 place-items-center rounded-full border-2 border-line bg-paper shadow-[0_8px_24px_rgba(20,22,27,0.10)] transition-[transform,box-shadow] duration-150 hover:-translate-y-px hover:shadow-[0_10px_28px_rgba(20,22,27,0.14)] active:translate-y-[1px] lg:right-6 ${
          reading ? "bottom-[calc(env(safe-area-inset-bottom)+72px)]" : "bottom-[calc(env(safe-area-inset-bottom)+20px)] lg:bottom-6"
        }`}
        aria-label={`Ask ${DEWEY}, the owl, about your notes`}
        data-testid="ask-dewey"
      >
        <DeweyImage size={34} />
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
