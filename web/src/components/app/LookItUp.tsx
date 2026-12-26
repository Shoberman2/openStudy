"use client";

// Look It Up (spec 54.7), inside a theme's sheet: nothing is asked before the button is pressed, then each
// source shows its own answer. "Add" keeps one in the theme's More to Know.
import { useEffect, useRef, useState } from "react";
import { logEvent } from "@/engine/library";
import { isKept, keepFound, lookupWords } from "@/engine/lookup-online";
import type { Lesson, Library } from "@/engine/types";
import { GROUPS, lookUpOnline, type GroupAnswer, type LookupGroup } from "@/lib/look-up";

const NAMES: Record<LookupGroup, string> = { explained: "Explained", books: "Books", research: "Research" };

export function LookItUp({ lib, lesson, update }: { lib: Library; lesson: Lesson; update: (fn: (l: Library) => Library) => void }) {
  const set = lib.projects.find((p) => p.id === lesson.projectId);
  const [words, setWords] = useState(() => lookupWords(lesson, lib.cards, set));
  /** Absent: not asked. "asking": on its way. */
  const [answers, setAnswers] = useState<Partial<Record<LookupGroup, GroupAnswer | "asking">>>({});
  /** Read out when every source has answered. */
  const [said, setSaid] = useState("");
  const search = useRef<AbortController | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    return () => search.current?.abort();
  }, []);

  const asking = GROUPS.some((g) => answers[g] === "asking");
  const go = async () => {
    const q = words.trim();
    if (!q || asking) return;
    search.current?.abort();
    const mine = new AbortController();
    search.current = mine;
    setSaid("");
    setAnswers({ explained: "asking", books: "asking", research: "asking" });
    const found = await lookUpOnline(q, { title: set?.title, author: set?.author }, (group, answer) => setAnswers((a) => ({ ...a, [group]: answer })), mine.signal);
    if (mine.signal.aborted) return;
    setSaid(`${found} found`);
    update((l) => logEvent(l, "lookup_searched", { found }));
  };

  return (
    <div className="[overflow-wrap:anywhere]">
      <h3 className="pr-10 text-[24px] font-black leading-tight">{lesson.title}</h3>
      <form
        className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <input ref={field} className="input min-w-0 flex-1" value={words} onChange={(e) => setWords(e.target.value)} aria-label="What to look up" enterKeyHint="search" autoComplete="off" />
        <button className="btn flex-none sm:min-w-[132px]" disabled={!words.trim()} aria-disabled={asking || undefined}>
          {asking ? "Looking" : "Look it up"}
        </button>
      </form>
      <p className="sr-only" role="status">
        {said}
      </p>
      {GROUPS.filter((g) => answers[g] !== undefined).map((g) => (
        <section key={g} className="mt-8" aria-label={NAMES[g]} aria-busy={answers[g] === "asking"}>
          <h4 className="text-[20px] font-black">{NAMES[g]}</h4>
          <Answer answer={answers[g]!} lesson={lesson} onAdd={(f) => update((l) => keepFound(l, lesson.id, f))} />
        </section>
      ))}
    </div>
  );
}

function Answer({ answer, lesson, onAdd }: { answer: GroupAnswer | "asking"; lesson: Lesson; onAdd: (f: NonNullable<GroupAnswer>[number]) => void }) {
  if (answer === "asking")
    return (
      <div className="mt-3 space-y-2.5" aria-hidden>
        <div className="h-4 w-2/5 animate-pulse rounded-full bg-shelf" />
        <div className="h-4 w-4/5 animate-pulse rounded-full bg-shelf" />
      </div>
    );
  if (!answer?.length)
    return (
      <p className="mt-2 text-[16px] text-muted">{answer ? "Nothing found" : "Not answering right now"}</p>
    );
  return (
    <ul className="mt-3 space-y-6">
      {answer.map((f) => (
        <li key={f.url}>
          <p className="text-[17px] font-extrabold leading-snug">{f.title}</p>
          <p className="mt-1 text-[16px] leading-relaxed">{f.text}</p>
          <div className="flex items-center gap-6">
            {/* One button before and after, so the focus stays on it. */}
            <Add kept={isKept(lesson, f.url)} title={f.title} onAdd={() => onAdd(f)} />
            <a href={f.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center text-[16px] font-bold text-muted hover:text-ink hover:underline">
              {f.source}
              <span className="sr-only">: {f.title}</span>
            </a>
          </div>
        </li>
      ))}
    </ul>
  );
}

const Add = ({ kept, title, onAdd }: { kept: boolean; title: string; onAdd: () => void }) => (
  <button className={`min-h-[44px] text-[16px] font-extrabold ${kept ? "cursor-default text-muted" : "text-blue hover:underline"}`} aria-disabled={kept || undefined} onClick={() => !kept && onAdd()}>
    {kept ? "Added" : "Add"}
    <span className="sr-only"> {title}</span>
  </button>
);
