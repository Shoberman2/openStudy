"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { asidePages } from "@/engine/importance";
import { withoutSkipped } from "@/engine/salience";
import { appendPilotEvent } from "@/engine/pilot";
import { markBuilt, nextBite, pagesGained, readingOrder, restrictBuild, STARTER_PAGES, unbuiltPageIds } from "@/engine/triage";
import { CHANGE_STOPPED } from "@/lib/library-sync";
import { buildLessons } from "@/lib/ai";
import { buildProject } from "@/engine/classbuilder";
import { isCode } from "@/engine/code";
import { currentLesson, defineWord, extendProject, logEvent, projectLessons, setFocus, wordsToDefine } from "@/engine/library";
import { PRACTICE_TEST_READY_LESSONS, READY_LEVEL, readyLessonCount } from "@/engine/plan";
import { LOOKED_UP_ID, pageSets } from "@/engine/lookup";
import { deleteSet, orphanImages } from "@/engine/remove";
import { studyBook } from "@/engine/studybook";
import { newSrs } from "@/engine/srs";
import { normalizeForDedupe, splitSentences, truncate, wordCount } from "@/engine/text";
import type { Lesson, Library, Page as LibPage, Project } from "@/engine/types";
import { newId } from "@/engine/util";
import { toBuildPages } from "@/lib/actions";
import { deleteImage } from "@/lib/images";
import { useLibrary } from "@/lib/store";
import { BackHeader, Loading, Page } from "@/components/app/AppChrome";
import { AskBox } from "@/components/app/AskBox";
import { PageThumb } from "@/components/app/PageThumb";
import { PracticeEvidence, studiedCards } from "@/components/app/PracticeEvidence";
import { ImageViewer, useImageUrl } from "@/components/app/SourceImage";
import { ProgressBar, Ring, Sheet } from "@/components/ui/basics";

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const { lib, ready, update, commitChange, resetEpoch } = useLibrary();
  const router = useRouter();
  const [tab, setTab] = useState<"topics" | "pages">("topics");
  const [open, setOpen] = useState<Lesson | null>(null);
  const [focusOpen, setFocusOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [confirmDeleteSet, setConfirmDeleteSet] = useState(false);
  const [deletingSet, setDeletingSet] = useState(false);
  const [deleteSetFailed, setDeleteSetFailed] = useState(false);

  if (!ready) return <Loading />;
  const project = lib.projects.find((p) => p.id === id);
  if (!project)
    return (
      <>
        <BackHeader href="/app" title="Not found" />
        <Page>
          <p className="py-10 text-center text-muted">This study set is gone.</p>
        </Page>
      </>
    );

  const lessons = projectLessons(lib, project.id);
  const next = currentLesson(lessons);
  const pages = lib.pages.filter((p) => p.projectId === project.id);
  const readyCount = readyLessonCount(lessons);
  const canTest = readyCount >= PRACTICE_TEST_READY_LESSONS;
  const cardCount = (lid: string) => lib.cards.filter((c) => c.lessonId === lid).length;
  const themes = lessons.filter((l) => l.kind === "theme");
  // The tiles show when there is a book to open, so they never lead to an empty one.
  const hasBook = themes.some((l) => cardCount(l.id) > 0) && !!studyBook(lib, project.id);
  // Spec 13.5: ask once, right after a set is built.
  // Asked once the first drill is done, so creating a set leads straight to questions (17.2).
  const askFocus = focusOpen || (!project.focusAsked && !project.sample && themes.length >= 2 && lessons.some((l) => l.sessions > 0));
  const focused = themes.filter((l) => (project.focusLessons ?? []).includes(l.id));
  // Find more ideas (spec 23): the next bite from pages filed into this set but not built yet.
  const waiting = unbuiltPageIds(lib, project.id);
  const findMore = async () => {
    setFinding(true);
    setSaveError(false);
    const since = resetEpoch();
    // The next 12 in reading order, so a set is built front to back.
    const ids = nextBite(lib, project.id);
    const bite = readingOrder(lib.pages.filter((p) => ids.includes(p.id)));
    // Only a book's contents, notes or index are left (spec 44): nothing in them to learn, so they stop waiting.
    const onlyAside = project.type !== "class" && lessons.length > 0 && asidePages(bite).size === bite.length;
    const { result } = onlyAside
      ? { result: { lessons: [], quotes: [] } }
      : await buildLessons({ title: project.title, author: project.author, type: project.type }, toBuildPages(bite), lib.profile);
    try {
      // Against what every tab has stored: pages another tab already built, moved or deleted are left out.
      await commitChange((l) => {
        const set = l.projects.find((p) => p.id === project.id);
        const still = new Set(set ? unbuiltPageIds(l, set.id) : []);
        const ok = new Set(ids.filter((id) => still.has(id)));
        if (!set || !ok.size) return l;
        const whole = ok.size === ids.length;
        // Ideas skipped on the shortlist stay out, whichever builder wrote them.
        const kept = withoutSkipped(restrictBuild(result, ok, whole), l.webStudy?.choices);
        const hasQuotes = l.lessons.some((x) => x.projectId === set.id && x.kind === "quotes");
        const quotes = hasQuotes || set.focus === "ideas+quotes" ? kept.quotes : [];
        // Part of the bite was built elsewhere meanwhile, and the topics for the rest may have gone with
        // it: only pages that gave something that is saved (after duplicates of existing cards were
        // dropped) count as built; the others wait for the next bite.
        const extended = extendProject(l, set.id, [], kept, quotes);
        const used = pagesGained(l, extended);
        const done = whole ? [...ok] : [...ok].filter((id) => used.has(id));
        if (!done.length) return l;
        const next = markBuilt(extended, done);
        const props = { pages: done.length, built: next.lessons.length - l.lessons.length };
        return appendPilotEvent(logEvent(next, "more_ideas_built", props), "more_ideas_built", props);
      }, since);
    } catch (e) {
      // Stopped by a Reset: nothing to say. Anything else could not be saved; the pages still wait.
      if (!(e instanceof Error && e.message === CHANGE_STOPPED)) setSaveError(true);
    } finally {
      setFinding(false);
    }
  };
  // The spot on Home follows the type; a change is counted to see how often Sort's type is wrong (spec 50).
  // Read and written against what every tab has stored, so two tabs never count one change twice.
  const setType = (t: "book" | "class" | "other") =>
    void commitChange((l) => {
      const set = l.projects.find((x) => x.id === project.id);
      const from = set ? (set.type ?? "book") : t;
      if (from === t) return l;
      return logEvent({ ...l, projects: l.projects.map((x) => (x.id === project.id ? { ...x, type: t } : x)) }, "set_type_changed", { from, type: t });
    }, resetEpoch()).catch(() => undefined);

  // Delete this set (spec 51): its pages, topics and cards go, then the images no page uses any more.
  const deleteThisSet = async () => {
    setDeletingSet(true);
    setDeleteSetFailed(false);
    const seen: { before?: Library } = {};
    try {
      const after = await commitChange((l) => {
        seen.before = l;
        return deleteSet(l, project.id);
      }, resetEpoch());
      if (seen.before) for (const key of orphanImages(seen.before, after)) void deleteImage(key);
      setDetailsOpen(false);
      router.replace("/app");
    } catch {
      setDeletingSet(false);
      setDeleteSetFailed(true);
    }
  };
  const closeDetails = () => {
    setDetailsOpen(false);
    setConfirmDeleteSet(false);
    setDeleteSetFailed(false);
  };

  return (
    <>
      <BackHeader
        href="/app"
        right={
          <button className="rounded-full px-3 py-2 text-[16px] font-bold text-muted hover:bg-shelf hover:text-ink" onClick={() => setDetailsOpen(true)}>
            Details
          </button>
        }
      />
      <Page>
        <section>
          <h1 className="text-[30px] font-black leading-tight tracking-tight">{project.title}</h1>
          <p className="mt-1 text-[16px] text-muted">
            {[project.author, `${lessons.length} topic${lessons.length === 1 ? "" : "s"}`, `${pages.length} page${pages.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
          </p>
          {next && (
            <Link href={`/app/learn/${next.id}`} className="btn btn-block mt-5">
              {next.sessions === 0 ? `Start ${next.title}` : `Continue ${next.title}`}
            </Link>
          )}
        </section>

        <section className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="block rounded-[16px] bg-shelf p-4">
            <span className="block text-[14px] font-bold text-muted">Exam date</span>
            <input
              type="date"
              value={project.goalDate ?? ""}
              aria-label="Goal date"
              data-testid="goal-date"
              onChange={(e) => update((l) => ({ ...l, projects: l.projects.map((x) => (x.id === project.id ? { ...x, goalDate: e.target.value || undefined } : x)) }))}
              className="mt-1 w-full min-w-0 bg-transparent text-[17px] font-extrabold text-ink outline-none"
            />
          </label>
          <div className="rounded-[16px] bg-shelf p-4">
            <span className="block text-[14px] font-bold text-muted">Practice test</span>
            {canTest ? (
              <Link href={`/app/test/${project.id}`} className="mt-1 block text-[17px] font-extrabold text-blue hover:underline" data-testid="practice-test">
                Take the practice test
              </Link>
            ) : (
              <span className="mt-1 block text-[16px] font-bold">
                Opens when {PRACTICE_TEST_READY_LESSONS} topics reach level {READY_LEVEL} ({readyCount} now)
              </span>
            )}
          </div>
          {/* The set as a book and as slides (spec 45), once a topic has cards to read. Prefetched in full
              when seen, so they open without a network too. */}
          {hasBook && (
            <div className="grid grid-cols-2 gap-4 sm:col-span-2">
              <Link href={`/app/p/${project.id}/book`} prefetch className="block rounded-[16px] bg-shelf p-4 hover:bg-line" data-testid="open-book">
                <span className="block text-[14px] font-bold text-muted">Book</span>
                <span className="mt-1 block text-[17px] font-extrabold text-blue">Read it</span>
              </Link>
              <Link href={`/app/p/${project.id}/slides`} prefetch className="block rounded-[16px] bg-shelf p-4 hover:bg-line" data-testid="open-slides">
                <span className="block text-[14px] font-bold text-muted">Slides</span>
                <span className="mt-1 block text-[17px] font-extrabold text-blue">Play them</span>
              </Link>
            </div>
          )}
        </section>

        {pages.length > 0 && (
          <div className="mt-6">
            <AskBox lib={lib} pages={pages} scope="project" label={`Ask about ${project.title}`} update={update} />
          </div>
        )}
        <WordsToDefine
          words={wordsToDefine(lib, project.id)}
          onSave={(w, definition) => update((l) => logEvent(defineWord(l, project.id, w.pageId, w.term, definition), "word_defined", { source: "user" }))}
        />

        <div className="mt-10 grid grid-cols-2 gap-1 rounded-full bg-shelf p-1" role="tablist">
          {(["topics", "pages"] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`h-10 rounded-full text-[16px] font-extrabold transition-colors ${tab === t ? "bg-paper text-ink shadow-sm" : "text-muted"}`}
            >
              {t === "topics" ? "Topics" : "Pages"}
            </button>
          ))}
        </div>

        {tab === "topics" ? (
          <div className="pb-10">
            {/* The path (spec 28): a ring per topic fills with its level, on a rail that is green past the topics begun. */}
            <ul className="mt-4 grid grid-cols-1 gap-1" aria-label="Topics">
              {lessons.map((l, i) => (
                <li key={l.id} className="relative">
                  {i < lessons.length - 1 && (
                    <span aria-hidden className={`pointer-events-none absolute left-[32.5px] top-[calc(50%+22px)] h-[calc(100%-40px)] w-[3px] rounded-full ${l.level > 0 ? "bg-green" : "bg-line"}`} />
                  )}
                  <button className="flex w-full items-center gap-4 rounded-[14px] px-3 py-3 text-left hover:bg-shelf" onClick={() => setOpen(l)} aria-label={`${l.title}, level ${l.level} of 5`}>
                    <span className="flex-none" aria-hidden>
                      <Ring value={l.level / 5} size={44} stroke={5} color="var(--green)">
                        {l.level > 0 ? <Check size={20} strokeWidth={3} className="text-green" /> : next?.id === l.id ? <span className="block h-3.5 w-3.5 rounded-full bg-blue" /> : null}
                      </Ring>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[17px] font-extrabold">{l.title}</span>
                      {next?.id === l.id ? (
                        <span className="block text-[15px] font-bold text-blue">Next up</span>
                      ) : l.level > 0 ? (
                        <span className="num block text-[15px] font-bold text-muted">{l.level >= 5 ? "Mastered" : `Level ${l.level} of 5`}</span>
                      ) : (
                        l.summary && <span className="block truncate text-[15px] text-muted">{l.summary}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
              {!lessons.length && !waiting.length && <p className="py-8 text-center text-muted">No topics yet. Add more notes to this study set.</p>}
            </ul>
            {studiedCards(lib, project.id).length > 0 && (
              <button className="btn btn-ghost btn-block mt-2" onClick={() => setEvidenceOpen(true)}>
                View practice evidence
              </button>
            )}
            {waiting.length > 0 && (
              <section className="mt-4 rounded-[16px] bg-shelf p-4" data-testid="more-ideas" aria-label="Find more ideas">
                <p className="font-extrabold">
                  {waiting.length} page{waiting.length === 1 ? "" : "s"} not in a topic yet
                </p>
                <p className="mt-1 text-[15px] text-muted">Topics are built {STARTER_PAGES} pages at a time, so reviews stay small.</p>
                {saveError && (
                  <p role="alert" className="mt-2 text-[15px] font-bold text-red">
                    Could not save. Storage may be full. Free some space and try again.
                  </p>
                )}
                <button className="btn btn-secondary btn-block mt-3" onClick={() => void findMore()} disabled={finding} aria-busy={finding}>
                  {finding ? "Finding ideas" : "Find more ideas"}
                </button>
              </section>
            )}
          </div>
        ) : (
          <PagesTab lib={lib} projectId={project.id} pages={pages} update={update} commitChange={commitChange} resetEpoch={resetEpoch} onMoved={(pid) => router.push(`/app/p/${pid}`)} />
        )}
      </Page>

      <PracticeEvidence lib={lib} projectId={project.id} open={evidenceOpen} onClose={() => setEvidenceOpen(false)} />

      {askFocus && (
        <FocusSheet
          key={project.id}
          project={project}
          themes={themes}
          onSave={(ids) => {
            update((l) => setFocus(l, project.id, ids));
            setFocusOpen(false);
          }}
        />
      )}

      <Sheet open={detailsOpen} onClose={closeDetails} label="Details">
        <h3 className="pr-8 text-[24px] font-black leading-tight">Details</h3>
        <p className="mt-5 text-[14px] font-bold text-muted">This is a</p>
        <div className="mt-2 grid grid-cols-3 gap-1 rounded-full bg-shelf p-1" role="radiogroup" aria-label="Project type">
          {(
            [
              ["class", "Class"],
              ["book", "Book"],
              ["other", "Other"],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              role="radio"
              aria-checked={(project.type ?? "book") === t}
              onClick={() => setType(t)}
              className={`h-10 rounded-full text-[16px] font-extrabold ${(project.type ?? "book") === t ? "bg-paper text-ink shadow-sm" : "text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {themes.length >= 2 && (
          <div className="mt-6" data-testid="focus-row">
            <p className="text-[14px] font-bold text-muted">Focus</p>
            <p className="mt-1 font-extrabold">{focused.map((l) => l.title).join(", ") || "Everything"}</p>
            <button
              className="mt-2 text-[16px] font-extrabold text-blue hover:underline"
              onClick={() => {
                closeDetails();
                setFocusOpen(true);
              }}
            >
              Change focus
            </button>
          </div>
        )}
        {project.id !== LOOKED_UP_ID && (
          <div className="mt-8">
            {!confirmDeleteSet ? (
              <button className="min-h-[44px] text-[16px] font-extrabold text-red hover:underline" onClick={() => setConfirmDeleteSet(true)}>
                Delete this set
              </button>
            ) : (
              <div className="rounded-[14px] bg-red-soft p-4" data-testid="delete-set-confirm">
                <p className="text-[16px] font-semibold">Delete {project.title}? Its pages, topics and progress are removed from this browser.</p>
                {deleteSetFailed && <p className="mt-2 text-[16px] font-semibold text-red">We could not delete it. Try again.</p>}
                <div className="mt-3 flex gap-2">
                  <button className="btn btn-red btn-sm" disabled={deletingSet} onClick={() => void deleteThisSet()}>
                    {deletingSet ? "Deleting…" : "Delete set"}
                  </button>
                  <button className="btn btn-secondary btn-sm" disabled={deletingSet} onClick={() => (setConfirmDeleteSet(false), setDeleteSetFailed(false))}>
                    Keep it
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </Sheet>

      <Sheet open={!!open} onClose={() => setOpen(null)} label="Topic">
        {open && (
          <div>
            <h3 className="pr-8 text-[24px] font-black leading-tight">{open.title}</h3>
            <p className="mt-2 text-muted">{open.summary}</p>
            <div className="mt-4 flex items-center gap-3">
              <div className="flex-1">
                <ProgressBar value={open.level / 5} color="yellow" label="Level" />
              </div>
              <span className="text-[15px] font-extrabold text-muted">Level {open.level} of 5</span>
            </div>
            <p className="mt-2 text-[15px] text-muted">
              {cardCount(open.id)} {open.kind === "quotes" ? "quotes" : "cards"}, {open.sessions} session{open.sessions === 1 ? "" : "s"} done
            </p>
            <LessonCards lib={lib} lessonId={open.id} />
            <Link href={`/app/learn/${open.id}`} className="btn btn-block mt-6">
              {open.sessions === 0 ? "Start" : open.level >= 5 ? "Practice again" : "Continue"}
            </Link>
          </div>
        )}
      </Sheet>
    </>
  );
}

/** "What do you want to focus on?" (spec 13.5). Closing it means everything. */
function FocusSheet({ project, themes, onSave }: { project: Project; themes: Lesson[]; onSave: (ids: string[]) => void }) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(project.focusLessons ?? []));
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <Sheet open onClose={() => onSave(project.focusAsked ? (project.focusLessons ?? []) : [])} label="Choose a focus">
      <h3 className="pr-8 text-[24px] font-black leading-tight">What do you want to focus on?</h3>
      <p className="mt-2 text-muted">{themes.length} topics found. Pick what matters most and we&apos;ll start there.</p>
      <div className="mt-5 grid grid-cols-1 gap-2.5">
        {themes.map((l) => (
          <button key={l.id} className="tile" aria-pressed={picked.has(l.id)} onClick={() => toggle(l.id)}>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-extrabold text-muted">{l.title}</span>
              <span className="mt-0.5 line-clamp-2 block font-bold leading-snug">{l.summary || l.title}</span>
            </span>
            {picked.has(l.id) && <Check size={20} strokeWidth={3} className="flex-none" />}
          </button>
        ))}
      </div>
      <button className="btn btn-block mt-6" disabled={!picked.size} onClick={() => onSave(themes.filter((l) => picked.has(l.id)).map((l) => l.id))}>
        Start with these
      </button>
      <button className="btn btn-secondary btn-block mt-3" onClick={() => onSave([])}>
        Everything
      </button>
    </Sheet>
  );
}

const CARD_LIST_MAX = 20;

/** The lesson's cards with the page image they came from (spec 11.1). */
function LessonCards({ lib, lessonId }: { lib: Library; lessonId: string }) {
  const cards = lib.cards.filter((c) => c.lessonId === lessonId);
  const pageById = new Map(lib.pages.map((p) => [p.id, p]));
  if (!cards.length) return null;
  return (
    <div className="mt-5">
      <p className="mb-2 text-[15px] font-extrabold">In this topic</p>
      <ul className="space-y-2">
        {cards.slice(0, CARD_LIST_MAX).map((c) => {
          const page = c.pageId ? pageById.get(c.pageId) : undefined;
          return (
            <li key={c.id} className="flex items-start gap-3 rounded-[12px] bg-shelf p-3">
              {page?.image && <CardThumb imageKey={page.image} />}
              <p className={`text-[15px] leading-snug ${c.kind === "quote" ? "serif" : "font-semibold"}`}>
                {c.kind === "picture" ? <span className="font-extrabold text-blue">Picture. </span> : null}
                {c.term ? <span className={`font-extrabold ${isCode(c.term) ? "code" : ""}`}>{c.term}: </span> : null}
                {truncate(c.term ? c.definition ?? "" : c.statement, 140)}
              </p>
            </li>
          );
        })}
      </ul>
      {cards.length > CARD_LIST_MAX && <p className="mt-2 text-[15px] font-bold text-muted">And {cards.length - CARD_LIST_MAX} more.</p>}
    </div>
  );
}

function CardThumb({ imageKey }: { imageKey: string }) {
  const url = useImageUrl(imageKey);
  const [open, setOpen] = useState(false);
  if (!url) return <span className="h-12 w-9 flex-none rounded-[6px] bg-shelf" />;
  return (
    <>
      <button onClick={() => setOpen(true)} aria-label="Open the page image" className="flex-none">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="" className="h-12 w-9 rounded-[6px] border-2 border-line object-cover object-top" />
      </button>
      {open && <ImageViewer url={url} onClose={() => setOpen(false)} />}
    </>
  );
}

function ensureQuotesLesson(lib: Library, projectId: string): { lib: Library; lessonId: string } {
  const lessons = projectLessons(lib, projectId);
  const existing = lessons.find((l) => l.kind === "quotes");
  if (existing) return { lib, lessonId: existing.id };
  const lessonId = newId();
  const firstTheme = lessons.find((l) => l.kind === "theme");
  const insertAt = firstTheme ? firstTheme.order + 1 : 0;
  const reordered = lib.lessons.map((l) => (l.projectId === projectId && l.order >= insertAt ? { ...l, order: l.order + 1 } : l));
  const lesson: Lesson = { id: lessonId, projectId, title: "Quotes", summary: "The lines worth knowing word for word.", kind: "quotes", order: insertAt, level: 0, sessions: 0 };
  return { lib: { ...lib, lessons: [...reordered, lesson], projects: lib.projects.map((p) => (p.id === projectId ? { ...p, quotesAsked: true, focus: "ideas+quotes" } : p)) }, lessonId };
}

function removePageCards(lib: Library, pageId: string): Library {
  const cards = lib.cards.filter((c) => c.pageId !== pageId);
  const used = new Set(cards.map((c) => c.lessonId));
  return { ...lib, cards, lessons: lib.lessons.filter((l) => used.has(l.id) || l.kind === "quotes") };
}

function PagesTab({
  lib,
  projectId,
  pages,
  update,
  commitChange,
  resetEpoch,
  onMoved,
}: {
  lib: Library;
  projectId: string;
  pages: LibPage[];
  update: (fn: (l: Library) => Library) => void;
  commitChange: (fn: (l: Library) => Library, since: string | undefined) => Promise<Library>;
  resetEpoch: () => string | undefined;
  onMoved: (pid: string) => void;
}) {
  const [quotePage, setQuotePage] = useState<LibPage | null>(null);
  const [movePage, setMovePage] = useState<LibPage | null>(null);
  const project = lib.projects.find((p) => p.id === projectId)!;
  // Where a page can move: another study set, never Looked Up (spec 19).
  const moveTo = pageSets(lib.projects).filter((p) => p.id !== projectId);
  const quoteKeys = new Set(lib.cards.filter((c) => c.projectId === projectId && c.kind === "quote").map((c) => normalizeForDedupe(c.statement)));

  const markQuote = (page: LibPage, text: string) => {
    // On the stored library: a set deleted in another tab meanwhile gets no quote.
    void commitChange((l) => {
      const stored = l.projects.find((x) => x.id === projectId);
      if (!stored || !l.pages.some((x) => x.id === page.id && x.projectId === projectId)) return l;
      // A second click before the first is stored adds nothing.
      const same = normalizeForDedupe(text);
      if (l.cards.some((c) => c.projectId === projectId && c.kind === "quote" && normalizeForDedupe(c.statement) === same)) return l;
      const r = ensureQuotesLesson(l, projectId);
      return {
        ...r.lib,
        cards: [...r.lib.cards, { id: newId(), lessonId: r.lessonId, projectId, pageId: page.id, kind: "quote", statement: text, attribution: stored.author, srs: newSrs() }],
      };
    }, resetEpoch()).catch(() => undefined);
  };

  return (
    <section className="mt-4 grid grid-cols-1 gap-3 pb-10">
      {pages.map((p) => (
        <article key={p.id} className="flex gap-4 rounded-[16px] bg-shelf p-4">
          <div className="w-[72px] flex-none">
            <PageThumb page={p} />
          </div>
          <div className="min-w-0 flex-1">
            {(p.heading ?? p.header) && <p className="truncate font-extrabold">{p.heading ?? p.header}</p>}
            {p.sourceName && <p className="truncate text-[14px] text-muted">{p.sourceIndex ? `${p.sourceName}, ${p.kind === "slides" ? "slide" : "page"} ${p.sourceIndex}` : p.sourceName}</p>}
            <p className="serif mt-0.5 line-clamp-4 text-[16px] leading-snug">{p.text}</p>
            <div className="mt-3 flex flex-wrap gap-4">
              {(project.type ?? "book") === "book" && (
                <button className="text-[16px] font-bold text-muted hover:text-ink" onClick={() => setQuotePage(p)}>
                  Mark as quote
                </button>
              )}
              {moveTo.length > 0 && (
                <button className="text-[16px] font-bold text-muted hover:text-ink" onClick={() => setMovePage(p)}>
                  Move
                </button>
              )}
              <button
                className="text-[16px] font-bold text-muted hover:text-red"
                onClick={() => {
                  if (!confirm("Delete this page and its cards?")) return;
                  if (p.image) void deleteImage(p.image);
                  update((l) => removePageCards({ ...l, pages: l.pages.filter((x) => x.id !== p.id) }, p.id));
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </article>
      ))}
      {!pages.length && <p className="py-8 text-center text-muted">No source pages.</p>}

      <Sheet open={!!quotePage} onClose={() => setQuotePage(null)} label="Mark as quote">
        {quotePage && (
          <>
            <h3 className="pr-8 text-[22px] font-black">Pick the lines to learn word for word</h3>
            <div className="mt-4 grid grid-cols-1 gap-2">
              {[...(wordCount(quotePage.text) <= 60 ? [quotePage.text] : []), ...splitSentences(quotePage.text).filter((s) => wordCount(s) >= 4)]
                .filter((s, i, a) => a.indexOf(s) === i)
                .map((s) => {
                  const added = quoteKeys.has(normalizeForDedupe(s));
                  return (
                    <button key={s} disabled={added} className={`tile !font-medium serif !text-[16px] ${added ? "is-correct" : ""}`} onClick={() => markQuote(quotePage, s)}>
                      {s}
                    </button>
                  );
                })}
            </div>
          </>
        )}
      </Sheet>

      <Sheet open={!!movePage} onClose={() => setMovePage(null)} label="Move page">
        {movePage && (
          <>
            <h3 className="pr-8 text-[22px] font-black">Move to another study set</h3>
            <div className="mt-4 grid grid-cols-1 gap-2.5">
              {moveTo.map((p) => (
                  <button
                    key={p.id}
                    className="tile"
                    onClick={() => {
                      const pageId = movePage.id;
                      setMovePage(null);
                      // On the stored library: only a page still in this set moves, and only into a set
                      // that is still there (another tab may have moved it or deleted either set).
                      let moved = false;
                      void commitChange((l) => {
                        moved = false;
                        const page = l.pages.find((x) => x.id === pageId && x.projectId === projectId);
                        const dest = l.projects.find((x) => x.id === p.id);
                        if (!page || !dest) return l;
                        moved = true;
                        const stripped = removePageCards(l, pageId);
                        const result = buildProject({ title: dest.title, author: dest.author, type: dest.type }, toBuildPages([page]));
                        return extendProject(stripped, dest.id, [pageId], result, []);
                      }, resetEpoch())
                        .then((after) => {
                          if (moved && after.pages.some((x) => x.id === pageId && x.projectId === p.id)) onMoved(p.id);
                        })
                        .catch(() => undefined);
                    }}
                  >
                    {p.title}
                  </button>
                ))}
            </div>
          </>
        )}
      </Sheet>
    </section>
  );
}

/** Word-list entries without a definition get no card until the user writes one (spec 10.2). */
function WordsToDefine({ words, onSave }: { words: { term: string; pageId: string }[]; onSave: (w: { term: string; pageId: string }, definition: string) => void }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  if (!words.length) return null;
  const shown = open ? words : words.slice(0, 5);
  return (
    <section className="mt-6 rounded-[16px] bg-shelf p-4" data-testid="words-to-define">
      <p className="font-extrabold">
        {words.length} word{words.length === 1 ? " needs a definition" : "s need a definition"}
      </p>
      <p className="text-[15px] text-muted">Write what each one means in a few words. Each saved word becomes a card.</p>
      <ul className="mt-3 grid gap-2">
        {shown.map((w) => {
          const k = w.term.toLowerCase();
          const v = drafts[k] ?? "";
          return (
            <li key={k}>
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!v.trim()) return;
                  onSave(w, v);
                  setDrafts((d) => ({ ...d, [k]: "" }));
                }}
              >
                <span className="w-full font-black sm:w-[140px] sm:truncate">{w.term}</span>
                <input className="input !py-2 min-w-0 flex-1" value={v} placeholder="Meaning" aria-label={`Meaning of ${w.term}`} onChange={(e) => setDrafts((d) => ({ ...d, [k]: e.target.value }))} />
                <button className="btn btn-sm flex-none" disabled={!v.trim()}>
                  Save
                </button>
              </form>
            </li>
          );
        })}
      </ul>
      {words.length > shown.length && (
        <button className="mt-3 text-[15px] font-bold text-blue hover:underline" onClick={() => setOpen(true)}>
          Show all {words.length}
        </button>
      )}
    </section>
  );
}
