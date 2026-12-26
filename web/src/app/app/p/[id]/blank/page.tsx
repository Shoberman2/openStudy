"use client";

// The Blank Page (spec 54.6): only the set's title and an empty page to write on. The app marks the themes
// the answer brings back, the learner corrects the marks, and what is missing becomes the next drill.
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { blankThemes, bringBack } from "@/engine/drill-written";
import { logEvent } from "@/engine/library";
import { freeToStudy } from "@/engine/lookup";
import type { Lesson } from "@/engine/types";
import { useLibrary } from "@/lib/store";
import { BackHeader, Loading, Page } from "@/components/app/AppChrome";
import { PlusGate } from "@/components/app/PlusGate";
import { QUIET } from "@/components/app/WrittenSet";
import { PointRow, PRIMARY, Shell, typesAtOnce, Wrote } from "@/components/exercise/Written";

function Blank() {
  const { id } = useParams<{ id: string }>();
  const { lib, update } = useLibrary();
  const project = lib.projects.find((p) => p.id === id);
  const [text, setText] = useState("");
  // The themes as they were marked when the page was handed in, then as the learner corrects them.
  const [themes, setThemes] = useState<{ lesson: Lesson; recalled: boolean }[] | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const page = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (typesAtOnce()) page.current?.focus({ preventScroll: true });
  }, []);
  const handedIn = !!themes;
  useEffect(() => {
    if (!handedIn) return;
    heading.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [handedIn]);

  // Counted once, with the marks as they were left, when the learner goes on to the drill or back to the set.
  const counts = useRef<{ themes: number; recalled: number } | null>(null);
  useEffect(() => {
    counts.current = themes && { themes: themes.length, recalled: themes.filter((t) => t.recalled).length };
  }, [themes]);
  useEffect(
    () => () => {
      const done = counts.current;
      counts.current = null;
      if (done) update((l) => logEvent(l, "blank_page_done", done));
    },
    [update],
  );

  const back = `/app/p/${id}`;
  if (!project || !blankThemes(lib, id, "").length)
    return (
      <>
        <BackHeader href={project ? back : "/app"} title={project?.title} />
        <Page>
          <p className="py-10 text-center text-[17px] text-muted">{project ? "Finish a topic of this set first. What is left of it is for this page." : "This study set is gone."}</p>
        </Page>
      </>
    );

  if (!themes) {
    const handIn = () => setThemes(blankThemes(lib, id, text));
    return (
      <>
        <BackHeader href={back} />
        <Shell
          full
          footer={
            <button className={PRIMARY} onClick={handIn}>
              Show me what I remembered
            </button>
          }
        >
          <h1 className="text-[30px] font-black leading-tight tracking-tight">{project.title}</h1>
          <textarea
            ref={page}
            className="mt-5 block min-h-[50dvh] w-full resize-none bg-transparent text-[19px] leading-relaxed outline-none [field-sizing:content] placeholder:text-muted"
            value={text}
            placeholder="Write what comes to mind"
            aria-label={`What you still remember of ${project.title}`}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Enter is a new line on this page; with Command or Control it hands the page in.
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handIn();
            }}
          />
        </Shell>
      </>
    );
  }

  const recalled = themes.filter((t) => t.recalled).length;
  const missed = themes.filter((t) => !t.recalled).map((t) => t.lesson.id);
  const asks = bringBack(lib.cards, missed).length > 0;
  return (
    <>
      <BackHeader href={back} />
      <Shell
        full
        footer={
          asks ? (
            <Link href={`/app/practice?recall=${missed.map(encodeURIComponent).join(",")}`} className={PRIMARY}>
              Bring back the rest
            </Link>
          ) : (
            <Link href={back} className={PRIMARY}>
              Done
            </Link>
          )
        }
      >
        <h1 ref={heading} tabIndex={-1} className="text-[30px] font-black leading-tight tracking-tight outline-none">
          {recalled} of {themes.length} Came Back
        </h1>
        <div className="mt-5">
          <Wrote text={text} />
        </div>
        <fieldset className="mt-6">
          <legend className="mb-1 text-[17px] text-muted">Tick what you had</legend>
          <ul className="space-y-1">
            {themes.map(({ lesson, recalled: had }) => {
              const shown = had || opened.has(lesson.id);
              return (
                <li key={lesson.id}>
                  <PointRow text={lesson.title} on={had} onChange={(on) => setThemes((all) => all!.map((t) => (t.lesson.id === lesson.id ? { ...t, recalled: on } : t)))} />
                  <div className="-mt-1 pl-9">
                    {shown ? (
                      <p className="pb-2 text-[16px] leading-relaxed text-muted">{lesson.idea ?? lesson.summary}</p>
                    ) : (
                      <button className={`${QUIET} !text-[16px]`} onClick={() => setOpened((s) => new Set(s).add(lesson.id))}>
                        Show the idea
                        <span className="sr-only"> of {lesson.title}</span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </fieldset>
      </Shell>
    </>
  );
}

/** Studying your own projects needs OpenStudy Plus (spec 11.5), this page included. */
export default function BlankPage() {
  const { id } = useParams<{ id: string }>();
  const { lib, ready } = useLibrary();
  if (!ready) return <Loading />;
  const project = lib.projects.find((p) => p.id === id);
  return (
    <PlusGate locked={!!project && !freeToStudy(project)} from="lesson">
      <Blank key={id} />
    </PlusGate>
  );
}
