"use client";

// What a set's studied ideas have proven (spec 26), per topic and per idea, with dates. Only answers
// recorded since proof of recall began count: nothing is inferred from levels, XP or accuracy.
import { Sheet } from "@/components/ui/basics";
import { askable } from "@/engine/drill-written";
import { projectLessons } from "@/engine/library";
import { attemptsByCard, cardStatus, STAGE_COPY, topicEvidence, type ConceptStatus } from "@/engine/mastery";
import { truncate } from "@/engine/text";
import type { Card, Library } from "@/engine/types";

const own = (m: object | undefined, k: string) => !!m && Object.prototype.hasOwnProperty.call(m, k);

/** Cards of this set studied since proof of recall began, without the questions that were turned down. */
export function studiedCards(lib: Library, projectId: string): Card[] {
  const seen = lib.webStudy?.exposures;
  return lib.cards.filter((c) => c.projectId === projectId && askable(c) && own(seen, c.id));
}

const dateText = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** The idea a card asks about, in a few words. */
const ideaOf = (c: Card) => c.term ?? c.concept ?? truncate(c.statement, 70);

function statusText(s: ConceptStatus): string {
  if (s.connectedOn) return `${STAGE_COPY.connected} ${dateText(s.connectedOn)}`;
  if (s.appliedOn) return `${STAGE_COPY.applied} ${dateText(s.appliedOn)}`;
  if (s.rememberedOn) return `${STAGE_COPY.remembered} ${dateText(s.rememberedOn)}`;
  const n = s.recallDays.length;
  return n ? `From memory on ${n} day${n === 1 ? "" : "s"}` : "Not yet from memory";
}

/** A written question (spec 54) is marked by the learner, which proves nothing: it shows how it went. */
function writtenText({ srs }: Card): string {
  if (srs.state === "new") return "Not answered yet";
  if (srs.state === "learning" || !srs.reps) return "Missed last time";
  return srs.reps === 1 ? "Right last time" : `Right ${srs.reps} times in a row`;
}

export function PracticeEvidence({ lib, projectId, open, onClose }: { lib: Library; projectId: string; open: boolean; onClose: () => void }) {
  if (!open) return null;
  const now = new Date();
  const grouped = attemptsByCard(lib, now);
  const studied = studiedCards(lib, projectId);
  const topics = projectLessons(lib, projectId)
    .map((l) => ({ l, ev: topicEvidence(lib, l.id, now), cards: studied.filter((c) => c.lessonId === l.id) }))
    .filter((t) => t.cards.length);
  const proven = studied.some((c) => !c.by);
  return (
    <Sheet open onClose={onClose} label="Practice evidence">
      <h3 className="pr-8 text-[24px] font-black leading-tight">Practice evidence</h3>
      {proven && (
        <p className="mt-2 text-[16px] text-muted">
          An idea is Remembered once you answer it correctly from memory, without help, on two later days when it is due, one of them a week or more after you first studied it.
        </p>
      )}
      {topics.map(({ l, ev, cards }) => (
        <section key={l.id} className="mt-6" aria-label={l.title} data-testid="evidence-topic">
          <div className="flex items-baseline justify-between gap-3">
            <h4 className="min-w-0 truncate text-[18px] font-extrabold">{l.title}</h4>
            {ev.stage && <span className="flex-none text-[15px] font-extrabold">{STAGE_COPY[ev.stage]}</span>}
          </div>
          <ul className="mt-2 grid gap-2">
            {cards.map((c) => {
              const s = cardStatus(lib, c, now, grouped);
              return (
                <li key={c.id} className="flex items-baseline justify-between gap-4">
                  <span className="min-w-0 flex-1 text-[16px] leading-snug">{ideaOf(c)}</span>
                  <span className="flex-none text-right text-[15px] text-muted">
                    <span className="block">{c.by ? writtenText(c) : statusText(s)}</span>
                    {s.reviewDue && <span className="block font-bold text-ink">Review due</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {proven && <p className="mt-7 text-[15px] font-bold text-muted">Application practice unavailable</p>}
    </Sheet>
  );
}
