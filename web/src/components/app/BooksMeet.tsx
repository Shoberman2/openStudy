"use client";

// Where Your Books Meet on Home (spec 54.6): the newest connections an assistant found between two sets,
// each as its two themes, their sets and one sentence on how they meet. One opens on both ideas and its question.
import Link from "next/link";
import { useRef, useState, type RefObject } from "react";
import { linkCard } from "@/engine/drill-written";
import { logEvent } from "@/engine/library";
import { shownLinks, type ShownLink } from "@/engine/study";
import type { Library } from "@/engine/types";
import { Sheet } from "@/components/ui/basics";

const FIRST = 3;

export function BooksMeet({ lib, update }: { lib: Library; update: (fn: (l: Library) => Library) => void }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const links = shownLinks(lib);
  if (!links.length) return null;
  const titles = new Map(lib.projects.map((p) => [p.id, p.title]));
  const setOf = (id: string) => titles.get(id) ?? "";
  const link = links.find((k) => k.id === open);
  return (
    <section className="mt-12" aria-label="Where your books meet">
      <h2 className="text-[22px] font-black">Where Your Books Meet</h2>
      <ul ref={list} className="mt-3 grid grid-cols-1 gap-2">
        {(all ? links : links.slice(0, FIRST)).map((k) => (
          <li key={k.id}>
            <button
              className="block w-full rounded-[14px] px-3 py-3 text-left [overflow-wrap:anywhere] hover:bg-shelf"
              onClick={(e) => {
                opener.current = e.currentTarget;
                setOpen(k.id);
                update((l) => logEvent(l, "link_opened"));
              }}
            >
              {[k.from, k.to].map((l) => (
                <span key={l.id} className="mt-2 block leading-snug first:mt-0">
                  <span className="block text-[18px] font-extrabold">{l.title}</span>
                  <span className="mt-0.5 block text-[16px] text-muted">{setOf(l.projectId)}</span>
                </span>
              ))}
              <span className="mt-2 block text-[16px] leading-relaxed">{k.how}</span>
            </button>
          </li>
        ))}
      </ul>
      {!all && links.length > FIRST && (
        <button
          className="mt-1 min-h-[44px] px-3 text-[16px] font-extrabold text-blue hover:underline"
          onClick={() => {
            setAll(true);
            // The button is gone: the focus goes to the first connection it added.
            requestAnimationFrame(() => list.current?.querySelectorAll("button")[FIRST]?.focus());
          }}
        >
          See all
        </button>
      )}
      <LinkSheet link={link} asks={!!link && !!linkCard(lib.cards, link.id)} setOf={setOf} returnFocus={opener} onClose={() => setOpen(null)} />
    </section>
  );
}

/** Both ideas, how they meet, and the connection's own question when it has one. */
function LinkSheet({ link, asks, setOf, returnFocus, onClose }: { link?: ShownLink; asks: boolean; setOf: (id: string) => string; returnFocus: RefObject<HTMLElement | null>; onClose: () => void }) {
  return (
    <Sheet
      open={!!link}
      onClose={onClose}
      label={link ? `${link.from.title} and ${link.to.title}` : ""}
      returnFocus={returnFocus}
      footer={
        link && asks ? (
          <Link href={`/app/practice?link=${encodeURIComponent(link.id)}`} className="btn btn-block">
            Answer a question
          </Link>
        ) : null
      }
    >
      {link && (
        <div className="space-y-7 [overflow-wrap:anywhere]">
          {[link.from, link.to].map((l) => (
            <div key={l.id}>
              <h3 className="pr-10 text-[22px] font-black leading-tight">{l.title}</h3>
              <p className="mt-1 text-[16px] text-muted">{setOf(l.projectId)}</p>
              <p className="mt-2 text-[17px] leading-relaxed">{l.idea ?? l.summary}</p>
            </div>
          ))}
          <p className="text-[18px] font-extrabold leading-snug">{link.how}</p>
        </div>
      )}
    </Sheet>
  );
}
