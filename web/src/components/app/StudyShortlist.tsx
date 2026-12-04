"use client";

// "Worth Practicing First" (spec 18): up to three ideas from the pile, each with the sentence it came from.
// Star, Skip and Undo (spec 23) steer what is suggested; they never change a card or its schedule.
import type { StudyIdea } from "@/engine/salience";

export type IdeaDecision = { key: string; title: string; d: "star" | "skip" | "unstar" };

export function StudyShortlist({
  from,
  ideas,
  starting,
  onStart,
  onDecide,
  onSource,
  last,
  onUndo,
}: {
  from: string;
  ideas: StudyIdea[];
  starting: boolean;
  onStart: () => void;
  onDecide?: (idea: StudyIdea, d: "star" | "skip" | null) => void;
  onSource?: (idea: StudyIdea) => void;
  last?: IdeaDecision | null;
  onUndo?: () => void;
}) {
  return (
    <section className="mb-12" aria-label="Worth Practicing First" data-testid="shortlist">
      <h1 className="text-[32px] font-black leading-tight tracking-tight">Worth Practicing First</h1>
      <p className="mt-1 text-[16px] text-muted">From {from}</p>
      <ul className="mt-5 grid grid-cols-1 gap-3">
        {ideas.map((idea) => (
          <li key={idea.key} className="rounded-[16px] bg-shelf px-4 pt-3 pb-1" data-testid="shortlist-idea">
            <span className={`block text-[18px] font-extrabold ${idea.typed && /[^A-Za-z\s]/.test(idea.title) ? "font-mono" : ""}`}>{idea.title}</span>
            <span className="mt-1 block text-[16px] text-muted">{idea.source.length > 180 ? `${idea.source.slice(0, 177).trimEnd()}...` : idea.source}</span>
            {onDecide && (
              <span className="-ml-2 mt-1 flex flex-wrap">
                <button
                  className={`h-11 rounded-[10px] px-2 text-[15px] font-extrabold hover:bg-paper ${idea.starred ? "text-ink" : "text-muted"}`}
                  aria-pressed={!!idea.starred}
                  aria-label={idea.starred ? `Starred: ${idea.title}` : `Star ${idea.title}`}
                  onClick={() => onDecide(idea, idea.starred ? null : "star")}
                >
                  {idea.starred ? "Starred" : "Star"}
                </button>
                <button className="h-11 rounded-[10px] px-2 text-[15px] font-extrabold text-muted hover:bg-paper" aria-label={`Skip ${idea.title}`} onClick={() => onDecide(idea, "skip")}>
                  Skip
                </button>
                {onSource && (
                  <button className="h-11 rounded-[10px] px-2 text-[15px] font-extrabold text-muted hover:bg-paper" aria-label={`View source of ${idea.title}`} onClick={() => onSource(idea)}>
                    View source
                  </button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      <div aria-live="polite">
        {last && onUndo && (
          <p className="mt-3 flex items-center gap-1 text-[15px] text-muted">
            <span>
              {last.d === "skip" ? "Skipped" : last.d === "star" ? "Starred" : "Star removed from"} {last.title}.
            </span>
            <button className="h-11 rounded-[10px] px-2 font-extrabold text-ink hover:bg-shelf" onClick={onUndo}>
              Undo
            </button>
          </p>
        )}
      </div>
      <button className="btn btn-block mt-5" onClick={onStart} disabled={starting} aria-busy={starting}>
        {starting ? "Building your drill" : "Start this drill"}
      </button>
    </section>
  );
}
