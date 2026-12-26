"use client";

// A study set whose themes were written from its pages (spec 54.6): what it is about, its themes with the
// idea of each and where it meets another set, and the sheet of one theme.
import { Check } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type RefObject } from "react";
import { openTopics } from "@/engine/library";
import { isWrittenLesson, shownLinks } from "@/engine/study";
import type { Lesson, Library, Project } from "@/engine/types";
import { Paragraphs } from "@/components/exercise/Written";
import { Ring, Sheet } from "@/components/ui/basics";
import { LookItUp } from "./LookItUp";
import { ImageViewer, useImageUrl } from "./SourceImage";

/** The quiet action under a text: words only, big enough to press. */
export const QUIET = "min-h-[44px] text-left text-[17px] font-extrabold text-blue hover:underline";

/** Only an address on the web is ever a link. */
const isWeb = (url: string) => /^https?:\/\/[^/\s]/i.test(url) && URL.canParse(url);
const siteOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

/** "Meets <theme> in <set>": a set's title, or nothing when it is gone. */
const setTitle = (lib: Pick<Library, "projects">, id: string) => lib.projects.find((p) => p.id === id)?.title ?? "";

export const startLabel = (l: Lesson) => (l.sessions === 0 ? "Start" : l.level >= 5 ? "Practice again" : "Continue");

/** What the book or course is about: four lines, the rest and where it was looked up behind "More". */
export function AboutSet({ about }: { about: NonNullable<Project["about"]> }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const text = useRef<HTMLDivElement>(null);
  const sources = (about.sources ?? []).filter((s) => s.title && isWeb(s.url));
  useEffect(() => {
    const el = text.current;
    if (!el || open) return;
    const seen = new ResizeObserver(() => setCut(el.scrollHeight > el.clientHeight + 1));
    seen.observe(el);
    return () => seen.disconnect();
  }, [open]);
  return (
    <div className="mt-4">
      <div ref={text} className={`whitespace-pre-line text-[17px] leading-relaxed ${open ? "" : "line-clamp-4"}`}>
        {about.text}
      </div>
      {open && sources.length > 0 && (
        <ul className="mt-3 space-y-1" aria-label="Sources">
          {sources.map((s) => (
            <li key={s.url} className="text-[16px]">
              <a href={s.url} target="_blank" rel="noopener noreferrer" className="font-bold text-blue hover:underline">
                {s.title}
              </a>
              <span className="text-muted">, {siteOf(s.url)}</span>
            </li>
          ))}
        </ul>
      )}
      {(cut || open || sources.length > 0) && (
        <button className="min-h-[44px] text-[16px] font-extrabold text-blue hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

/**
 * The path of a set with written themes (spec 28, 54.6): a ring per topic, its idea as a whole sentence,
 * and the theme of another set it meets.
 */
export function ThemePath({ lib, lessons, nextId, listRef, onOpen }: { lib: Library; lessons: Lesson[]; nextId?: string; listRef?: RefObject<HTMLUListElement | null>; onOpen: (l: Lesson, row: HTMLElement) => void }) {
  return (
    <ul ref={listRef} className="mt-6 grid scroll-mt-20 grid-cols-1 gap-2" aria-label="Topics">
      {lessons.map((l, i) => {
        const meets = shownLinks(lib, l.id);
        const sentence = l.idea ?? l.summary;
        return (
          <li key={l.id} className="relative">
            {i < lessons.length - 1 && <span aria-hidden className={`pointer-events-none absolute bottom-[-18px] left-[32.5px] top-[58px] w-[3px] rounded-full ${l.level > 0 ? "bg-green" : "bg-line"}`} />}
            <button className="flex w-full items-start gap-4 rounded-[14px] px-3 py-3 text-left hover:bg-shelf" onClick={(e) => onOpen(l, e.currentTarget)}>
              <span className="flex-none" aria-hidden>
                <Ring value={l.level / 5} size={44} stroke={5} color="var(--green)">
                  {l.level > 0 ? <Check size={20} strokeWidth={3} className="text-green" /> : nextId === l.id ? <span className="block h-3.5 w-3.5 rounded-full bg-blue" /> : null}
                </Ring>
              </span>
              <span className="min-w-0 flex-1 pt-0.5 [overflow-wrap:anywhere]">
                <span className="block text-[18px] font-extrabold leading-snug">
                  {l.title}
                  <span className="sr-only">, level {l.level} of 5</span>
                </span>
                {sentence && <span className="mt-1 block text-[16px] leading-snug text-muted">{sentence}</span>}
                {meets[0] && (
                  <span className="mt-1.5 block text-[16px] font-bold leading-snug text-blue">
                    Meets {meets[0].to.title} in {setTitle(lib, meets[0].to.projectId)}
                    {meets.length > 1 ? `, and ${meets.length - 1} more` : ""}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** What a theme's sheet shows: the theme, or Look It Up for it. `back`: it came back from there. */
export type ThemeAt = { id: string; view: "theme" | "look"; back?: boolean };

/**
 * One theme, opened from the set `home`: a connection leads on to a theme of another set in the same sheet,
 * and Look It Up is a second view of it, so closing that returns to the theme.
 */
export function ThemeSheet({
  lib,
  update,
  at,
  home,
  returnFocus,
  onGo,
}: {
  lib: Library;
  update: (fn: (l: Library) => Library) => void;
  at: ThemeAt | null;
  home: string;
  returnFocus: RefObject<HTMLElement | null>;
  onGo: (at: ThemeAt | null) => void;
}) {
  // The page's picture, full screen. It stands outside the sheet, and Escape closes it before the sheet.
  const [picture, setPicture] = useState<string | null>(null);
  const lesson = at ? lib.lessons.find((l) => l.id === at.id && isWrittenLesson(l)) : undefined;
  const looking = !!lesson && at?.view === "look";
  return (
    <>
      <Sheet
        open={!!lesson}
        onClose={() => {
          if (picture) return;
          onGo(looking ? { id: lesson.id, view: "theme", back: true } : null);
        }}
        label={looking ? "Look it up" : (lesson?.title ?? "")}
        returnFocus={returnFocus}
        footer={
          lesson && !looking && openTopics(lib, [lesson]).length > 0 ? (
            <Link href={`/app/learn/${lesson.id}`} className="btn btn-block">
              {startLabel(lesson)}
            </Link>
          ) : null
        }
      >
        {lesson &&
          (looking ? (
            <LookItUp key={lesson.id} lib={lib} lesson={lesson} update={update} />
          ) : (
            <Theme key={lesson.id} lib={lib} lesson={lesson} home={home} back={!!at?.back} onPicture={setPicture} onTheme={(id) => onGo({ id, view: "theme" })} onLookUp={() => onGo({ id: lesson.id, view: "look" })} />
          ))}
      </Sheet>
      {picture && <ImageViewer url={picture} onClose={() => setPicture(null)} />}
    </>
  );
}

function Theme({ lib, lesson, home, back, onPicture, onTheme, onLookUp }: { lib: Library; lesson: Lesson; home: string; back: boolean; onPicture: (url: string) => void; onTheme: (id: string) => void; onLookUp: () => void }) {
  // Reading an explanation again is not remembering it: once studied, it waits to be asked for.
  const [shown, setShown] = useState(lesson.sessions === 0);
  const pressed = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const more = useRef<HTMLHeadingElement>(null);
  // A theme opens at its title; back from looking something up, at what was kept.
  useEffect(() => {
    const to = back ? (more.current ?? heading.current) : heading.current;
    to?.focus({ preventScroll: true });
    to?.scrollIntoView({ block: to === heading.current ? "end" : "start" });
  }, [back]);
  useEffect(() => {
    if (shown && pressed.current) body.current?.focus({ preventScroll: true });
  }, [shown]);
  const meets = shownLinks(lib, lesson.id);
  return (
    <div className="[overflow-wrap:anywhere]">
      <h3 ref={heading} tabIndex={-1} className="pr-10 text-[24px] font-black leading-tight outline-none">
        {lesson.title}
      </h3>
      {lesson.projectId !== home && <p className="mt-1 text-[16px] text-muted">{setTitle(lib, lesson.projectId)}</p>}
      <p className="mt-3 text-[18px] font-bold leading-snug">{lesson.idea ?? lesson.summary}</p>
      {(lesson.teach || lesson.quote) &&
        (shown ? (
          <div ref={body} tabIndex={-1} className="mt-4 outline-none">
            {lesson.teach && <Paragraphs text={lesson.teach} className="text-[17px] leading-relaxed" />}
            {lesson.quote && <Quote lib={lib} quote={lesson.quote} onPicture={onPicture} />}
          </div>
        ) : (
          <button
            className={`${QUIET} mt-2`}
            onClick={() => {
              pressed.current = true;
              setShown(true);
            }}
          >
            Show the explanation
          </button>
        ))}

      {!!lesson.more?.length && (
        <section className="mt-9">
          <h4 ref={more} tabIndex={-1} className="scroll-mt-5 text-[20px] font-black outline-none">
            More to Know
          </h4>
          <ul className="mt-3 space-y-5">
            {lesson.more.map((m) => (
              <li key={m.id}>
                <p className="text-[17px] font-extrabold leading-snug">{m.title}</p>
                <Paragraphs text={m.text} className="mt-1 text-[16px] leading-relaxed" />
                {isWeb(m.url) && (
                  <a href={m.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center text-[16px] font-bold text-blue hover:underline">
                    {m.source || siteOf(m.url)}
                    <span className="sr-only">: {m.title}</span>
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {meets.length > 0 && (
        <section className="mt-9">
          <h4 className="text-[20px] font-black">Where It Meets</h4>
          <ul className="mt-3 space-y-6">
            {meets.map((k) => (
              <li key={k.id}>
                {/* Room to tap above and below the words, without moving the lines around them. */}
                <button className="-my-2.5 block py-2.5 text-left text-[17px] font-extrabold leading-snug text-blue hover:underline" onClick={() => onTheme(k.to.id)}>
                  {k.to.title}
                </button>
                <p className="mt-0.5 text-[16px] text-muted">{setTitle(lib, k.to.projectId)}</p>
                <p className="mt-1.5 text-[17px] leading-relaxed">{k.how}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <button className={`${QUIET} mt-6`} onClick={onLookUp}>
        Look it up
      </button>
    </div>
  );
}

/** The quote, with a small picture of its page when this device has it; pressing the picture shows the page. */
function Quote({ lib, quote, onPicture }: { lib: Library; quote: NonNullable<Lesson["quote"]>; onPicture: (url: string) => void }) {
  const page = quote.pageId ? lib.pages.find((p) => p.id === quote.pageId) : undefined;
  const url = useImageUrl(page?.image);
  const where = page?.pageNumber ? `Page ${page.pageNumber}` : "";
  return (
    <figure className="mt-6">
      <blockquote className="serif text-[20px] leading-relaxed">“{quote.text}”</blockquote>
      {url ? (
        <figcaption className="mt-3">
          <button className="flex items-center gap-3 text-left" aria-label="Open the page" onClick={() => onPicture(url)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url} alt="" className="max-h-[96px] w-auto max-w-[120px] rounded-[10px] border-2 border-line object-cover object-top" />
            {where && <span className="text-[16px] font-bold text-muted">{where}</span>}
          </button>
        </figcaption>
      ) : (
        where && <figcaption className="mt-2 text-[16px] font-bold text-muted">{where}</figcaption>
      )}
    </figure>
  );
}
