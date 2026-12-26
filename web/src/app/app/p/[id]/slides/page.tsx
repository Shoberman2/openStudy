"use client";

// A study set as a slideshow (spec 45): one idea per slide, a chapter at a time, a question to close
// each chapter. Arrow keys, a swipe or the buttons move through it; it can fill the screen.
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { currentLesson, openTopics, logEvent, projectLessons } from "@/engine/library";
import { bookSlides, studyBook, type Slide } from "@/engine/studybook";
import { useLibrary } from "@/lib/store";
import { BackHeader, Loading, Page } from "@/components/app/AppChrome";
import { useImageUrl } from "@/components/app/SourceImage";
import { Paragraphs } from "@/components/exercise/Written";

export default function SlidesPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { lib, ready, update } = useLibrary();
  const slides = useMemo(() => {
    const book = ready ? studyBook(lib, id) : null;
    return book ? { book, list: bookSlides(book) } : null;
  }, [ready, lib, id]);
  const [chosen, setAt] = useState(0);
  const [full, setFull] = useState(false);
  // The iPhone has no full screen for a page, so the button only shows where it works.
  const [canFull, setCanFull] = useState(() => typeof document !== "undefined" && !!document.fullscreenEnabled);
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLElement>(null);
  const logged = useRef({ opened: false, done: false });
  const total = slides?.list.length ?? 0;
  // The deck is rebuilt when the set changes (a page deleted in another tab): stay on a slide it has.
  const at = Math.max(0, Math.min(chosen, total - 1));
  const last = total > 0 && at === total - 1;
  const next = currentLesson(openTopics(lib, projectLessons(lib, id)));

  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  useEffect(() => {
    if (!slides || logged.current.opened) return;
    logged.current.opened = true;
    update((l) => logEvent(l, "slides_opened", { lessons: slides.book.chapters.length, count: slides.list.length }));
  }, [slides, update]);
  useEffect(() => {
    if (!last || logged.current.done) return;
    logged.current.done = true;
    update((l) => logEvent(l, "slides_done", { count: total }));
  }, [last, total, update]);

  const go = useCallback((d: number) => setAt((i) => Math.max(0, Math.min(total - 1, Math.min(i, total - 1) + d))), [total]);
  // Every slide starts at its first line, however far the last one was scrolled.
  useEffect(() => {
    stage.current?.scrollTo(0, 0);
  }, [at]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const onButton = e.target instanceof HTMLElement && !!e.target.closest("button, a, input, summary");
      if (e.key === "ArrowRight" || e.key === "PageDown" || (e.key === " " && !onButton)) go(1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
      else if (e.key === "Home") setAt(0);
      else if (e.key === "End") setAt(Math.max(0, total - 1));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [go, total]);

  // A swipe sideways moves a slide; a scroll up or down does not.
  const start = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => (start.current = { x: e.clientX, y: e.clientY });
  const onPointerUp = (e: React.PointerEvent) => {
    const s = start.current;
    start.current = null;
    if (!s || e.pointerType === "mouse") return;
    const dx = e.clientX - s.x;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(e.clientY - s.y)) go(dx < 0 ? 1 : -1);
  };

  if (!ready) return <Loading />;
  const back = `/app/p/${id}`;
  if (!slides)
    return (
      <>
        <BackHeader href={lib.projects.some((p) => p.id === id) ? back : "/app"} title="Slides" />
        <Page>
          <p className="py-10 text-center text-[17px] text-muted">There is nothing to show yet. Once this set has a topic with cards, it can be played as slides.</p>
        </Page>
      </>
    );

  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.current?.requestFullscreen().catch(() => setCanFull(false));
  };
  const slide = slides.list[at];
  const n = "chapter" in slide ? slide.chapter : undefined;
  const chapter = n ? slides.book.chapters[n - 1] : undefined;

  return (
    <div ref={root} className="fixed inset-0 z-30 flex flex-col bg-paper" data-testid="slideshow">
      <div className="h-1.5 w-full bg-shelf" aria-hidden>
        <div className="h-full rounded-r-full bg-blue transition-[width] duration-200" style={{ width: `${((at + 1) / total) * 100}%` }} />
      </div>
      <div className="mx-auto flex h-14 w-full max-w-[1000px] items-center justify-between gap-3 px-4">
        <Link href={back} className="inline-flex min-h-11 items-center rounded-full px-3 text-[16px] font-bold text-muted hover:bg-shelf hover:text-ink">
          Close
        </Link>
        <span className="num text-[16px] font-bold text-muted" aria-live="polite">
          {at + 1} of {total}
        </span>
        {canFull ? (
          <button className="inline-flex min-h-11 items-center rounded-full px-3 text-[16px] font-bold text-muted hover:bg-shelf hover:text-ink" onClick={toggleFull}>
            {full ? "Exit full screen" : "Full screen"}
          </button>
        ) : (
          <span className="w-[72px]" aria-hidden />
        )}
      </div>
      {/* A short slide sits in the middle; a tall one starts at its first line and scrolls. */}
      <main
        ref={stage}
        className="flex min-h-0 flex-1 touch-pan-y flex-col items-center overflow-y-auto px-6 py-6 [overflow-wrap:anywhere]"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        aria-roledescription="slide"
        aria-label={`Slide ${at + 1} of ${total}`}
      >
        <div className="my-auto flex w-full justify-center">
          {/* Keyed by what the slide is, so a different slide at the same place (the deck changed) starts fresh. */}
        <SlideView key={`${at}:${JSON.stringify(slide)}`} slide={slide} />
        </div>
      </main>
      {/* Which chapter this slide is from, under the slide, never above its words. */}
      <p className="mx-auto w-full max-w-[640px] truncate px-4 text-center text-[16px] font-bold text-muted" aria-hidden={!chapter}>
        {chapter ? `Chapter ${chapter.n}: ${chapter.title}` : "\u00a0"}
      </p>
      <div className="mx-auto flex w-full max-w-[640px] gap-3 px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3">
        <button className="btn btn-secondary flex-1" disabled={at === 0} onClick={() => go(-1)}>
          Back
        </button>
        {last ? (
          <button className="btn flex-1" onClick={() => router.push(next ? `/app/learn/${next.id}` : back)}>
            Practice now
          </button>
        ) : (
          <button className="btn flex-1" onClick={() => go(1)}>
            Next
          </button>
        )}
      </div>
    </div>
  );
}

const big = "text-[clamp(28px,4.6vw,56px)] font-black leading-[1.08] tracking-tight";
const statement = "text-[clamp(24px,3.6vw,44px)] font-extrabold leading-[1.2] tracking-tight";

function SlideView({ slide }: { slide: Slide }) {
  switch (slide.kind) {
    case "title":
      return (
        <div className="max-w-[900px] text-center">
          <h1 className="text-[clamp(36px,6.5vw,80px)] font-black leading-[1.02] tracking-tight">{slide.title}</h1>
          {slide.author && <p className="mt-4 text-[clamp(18px,2.2vw,26px)] font-bold text-muted">{slide.author}</p>}
          <p className="mt-2 text-[clamp(16px,1.8vw,22px)] text-muted">{slide.line}</p>
        </div>
      );
    case "chapter":
      return (
        <div className="max-w-[900px] text-center">
          <h2 className={big}>
            Chapter {slide.n}: {slide.title}
          </h2>
          {slide.summary && <p className="mt-5 text-[clamp(18px,2.4vw,28px)] font-semibold leading-snug text-muted">{slide.summary}</p>}
        </div>
      );
    case "idea":
      return <p className={`max-w-[900px] text-center ${statement}`}>{slide.text}</p>;
    // A theme written from the pages (spec 54.6): its explanation, then each question's answer as a point.
    case "teach":
      return <Paragraphs text={slide.text} className="max-w-[820px] text-[clamp(20px,2.6vw,32px)] font-semibold leading-relaxed" />;
    case "points":
      return (
        <dl className="w-full max-w-[820px] space-y-6">
          {slide.points.map((p, i) => (
            <div key={i}>
              <dt className="text-[clamp(22px,3vw,36px)] font-black leading-tight">{p.about}</dt>
              <dd className="mt-1 text-[clamp(18px,2.2vw,26px)] font-semibold leading-snug text-muted">{p.text}</dd>
            </div>
          ))}
        </dl>
      );
    case "terms":
      return (
        <dl className="w-full max-w-[820px] space-y-6">
          {slide.terms.map((t, i) => (
            <div key={i}>
              <dt className={`text-[clamp(22px,3vw,36px)] font-black leading-tight ${t.code ? "code" : ""}`}>{t.term}</dt>
              <dd className="mt-1 text-[clamp(18px,2.2vw,26px)] font-semibold leading-snug text-muted">{t.definition}</dd>
            </div>
          ))}
        </dl>
      );
    case "figure":
      return <FigureSlide image={slide.figure.image} caption={slide.figure.caption} />;
    case "question":
      return <QuestionSlide prompt={slide.question.prompt} choices={slide.question.choices} answer={slide.question.answer} />;
    case "quote":
      return (
        <figure className="max-w-[880px] text-center">
          <blockquote className="serif text-[clamp(26px,4vw,50px)] leading-[1.2]">{slide.quote.text}</blockquote>
          {slide.quote.by && <figcaption className="mt-5 text-[clamp(16px,2vw,22px)] font-bold text-muted">{slide.quote.by}</figcaption>}
        </figure>
      );
    case "recap":
      return (
        <div className="w-full max-w-[820px]">
          <h2 className={`${big} text-center`}>What to Remember</h2>
          <ul className="mt-8 list-disc space-y-4 pl-7 text-[clamp(18px,2.3vw,26px)] font-bold leading-snug marker:text-blue">
            {slide.lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </div>
      );
  }
}

function FigureSlide({ image, caption }: { image: string; caption: string }) {
  const url = useImageUrl(image);
  return (
    <figure className="flex max-h-full w-full max-w-[900px] flex-col items-center">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={caption || "A page from your notes"} className="max-h-[62vh] rounded-[16px] border-2 border-line object-contain" />
      ) : (
        <p className="text-[18px] text-muted">This picture is on the device it was added from.</p>
      )}
      {caption && <figcaption className="mt-4 text-center text-[clamp(18px,2.2vw,26px)] font-bold">{caption}</figcaption>}
    </figure>
  );
}

function QuestionSlide({ prompt, choices, answer }: { prompt: string; choices: string[]; answer: string }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const done = shown || picked !== null;
  // The button pressed goes away (or is disabled), so the answer takes the focus and is read out.
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done) result.current?.focus();
  }, [done]);
  return (
    <div className="w-full max-w-[820px]">
      <p className={`text-center ${statement}`}>{prompt}</p>
      {choices.length > 0 ? (
        <div className="mt-8 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {choices.map((c) => (
            <button
              key={c}
              className={`tile !text-[18px] ${done && c === answer ? "is-correct" : picked === c ? "is-wrong" : ""}`}
              disabled={done}
              onClick={() => setPicked(c)}
            >
              {c}
            </button>
          ))}
        </div>
      ) : done ? (
        <p ref={result} tabIndex={-1} role="status" className="mt-8 text-center text-[clamp(20px,2.6vw,30px)] font-extrabold text-green outline-none">
          {answer}
        </p>
      ) : (
        <div className="mt-8 text-center">
          <button className="btn btn-secondary" onClick={() => setShown(true)}>
            Show answer
          </button>
        </div>
      )}
      {picked !== null && (
        <p
          ref={result}
          tabIndex={-1}
          className={`mt-5 text-center text-[18px] font-extrabold outline-none ${picked === answer ? "text-green" : "text-red"}`}
          role="status"
        >
          {picked === answer ? "Right." : `The answer is ${answer}.`}
        </p>
      )}
    </div>
  );
}
