"use client";

import { Check, LoaderCircle, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BuildResult, QuoteDraft } from "@/engine/builder";
import { LOOSE_NOTES, UNSORTED } from "@/engine/grouping";
import { matchingProject } from "@/engine/identity";
import { detectionSummary } from "@/engine/summary";
import { wordEntries } from "@/engine/classbuilder";
import { sortDoneProps } from "@/engine/events";
import { createProject, currentLesson, extendProject, inboxPages, logEvent, materialize, projectLessons } from "@/engine/library";
import type { Library, Page as LibPage, Project, ProjectType } from "@/engine/types";
import { newId } from "@/engine/util";
import { buildLessons, smartDefine, suggestGroups } from "@/lib/ai";
import { toBuildPages } from "@/lib/actions";
import { deleteImage } from "@/lib/images";
import { needsPlus, useAccount } from "@/lib/account";
import { useLibrary } from "@/lib/store";
import { BackHeader, Loading, Page } from "@/components/app/AppChrome";
import { PageThumb } from "@/components/app/PageThumb";
import { Paywall } from "@/components/app/Paywall";
import { ProgressBar, Sheet } from "@/components/ui/basics";
import { OptionTile } from "@/components/ui/OptionTile";
import { StudyShortlist } from "@/components/app/StudyShortlist";
import { buildShortlist, type Shortlist } from "@/engine/salience";
import { appendPilotEvent, opaqueId } from "@/engine/pilot";
import { useImportQueue } from "@/lib/import-queue";
import { SHORTLIST_HANDOFF } from "@/lib/drill-log";

type Group = { key: string; title: string; author: string; pageIds: string[]; type: ProjectType; category: string };

/** Creates a project from a sort group (one flow or "Create all"). Applies the onboarding exam date to the first class. */
function addProject(
  l: Library,
  group: Group,
  built: ReturnType<typeof materialize> & { projectId: string },
  opts: { focus: Project["focus"]; quotesAsked: boolean },
): Library {
  const pending = group.type === "class" ? l.profile.pendingGoalDate : undefined;
  let next = createProject(
    l,
    { title: group.title.trim(), author: group.author, focus: opts.focus, quotesAsked: opts.quotesAsked, type: group.type, goalDate: pending, category: group.category },
    group.pageIds,
    built,
  );
  if (pending) next = { ...next, profile: { ...next.profile, pendingGoalDate: undefined } };
  const category = next.projects.find((p) => p.id === built.projectId)?.category ?? "";
  return logEvent(next, "project_created", { pages: group.pageIds.length, lessons: built.lessons.length, projectId: built.projectId, type: group.type, category });
}

/** Fill missing word definitions with smart organize before building, and save them on the pages (spec 10.2). */
async function withDefinitions(pages: LibPage[], update: (fn: (l: Library) => Library) => void): Promise<LibPage[]> {
  const { pages: out, count } = await smartDefine(pages);
  if (!count) return pages;
  const byId = new Map(out.map((p) => [p.id, p]));
  update((l) => logEvent({ ...l, pages: l.pages.map((p) => byId.get(p.id) ?? p) }, "word_defined", { source: "smart", count }));
  return out;
}

const TYPES: [ProjectType, string][] = [
  ["book", "Book"],
  ["class", "Class"],
  ["other", "Other"],
];

export default function SortPage() {
  const { lib, ready, update } = useLibrary();
  const router = useRouter();
  const { currentBatch } = useImportQueue();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [creating, setCreating] = useState<Group | null>(null);
  const [movePage, setMovePage] = useState<{ pageId: string; from: string } | null>(null);
  const [bulk, setBulk] = useState<{ i: number; n: number; title: string } | null>(null);
  // Creating projects needs OpenStudy Plus (spec 11.5); importing and sorting stay free.
  const { account } = useAccount();
  const [paywall, setPaywall] = useState<string | null>(null);
  const plusFirst = (from: string, go: () => void) => (needsPlus(account) ? setPaywall(from) : go());
  const inbox = useMemo(() => inboxPages(lib), [lib]);
  const inboxIds = useMemo(() => new Set(inbox.map((p) => p.id)), [inbox]);
  const started = useRef(false);
  const [shortlist, setShortlist] = useState<Shortlist | null>(null);
  const [startingDrill, setStartingDrill] = useState(false);
  const ranked = useRef(false);
  const shortlistId = useRef(newId());

  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    const shelf = [...new Set(lib.projects.map((p) => p.category).filter((c): c is string => !!c))];
    void suggestGroups(inbox, shelf).then(({ groups: g }) => {
      setGroups(g.map((x) => ({ key: x.key, title: x.title, author: x.author ?? "", pageIds: x.pageIds, type: x.type ?? "book", category: x.category ?? "" })));
      if (g.length) update((l) => logEvent(l, "sort_done", sortDoneProps(g)));
    });
  }, [ready, inbox, lib.projects, update]);

  // Worth Practicing First (spec 18): ranked once, off the first paint, from the groups as first suggested.
  useEffect(() => {
    if (!groups || ranked.current) return;
    ranked.current = true;
    const t = setTimeout(() => {
      const named = groups.filter((g) => g.title.trim() && g.title !== UNSORTED);
      const list = buildShortlist(named, new Map(toBuildPages(inbox).map((p) => [p.id, p])));
      setShortlist(list);
      const sid = shortlistId.current;
      if (!list && !groups.length) return;
      const batch = currentBatch();
      update((l) => {
        const next = list ? logEvent(l, "shortlist_shown", { ideas: list.ideas.length, typed: list.ideas.filter((i) => i.typed).length }) : l;
        // Pilot (spec 23): an inbox with no shortlist is recorded too, with a count of 0.
        return appendPilotEvent(
          next,
          "shortlist_shown",
          (run) => ({
            shortlist: sid,
            batch,
            count: list?.ideas.length ?? 0,
            typed: list?.ideas.filter((i) => i.typed).length ?? 0,
            groups: groups.length,
            named: named.length,
            ideas: (list?.ideas ?? []).map((i) => opaqueId(run, i.key)),
          }),
          new Date(),
          `${sid}:shown`,
        );
      });
    }, 0);
    return () => clearTimeout(t);
  }, [groups, inbox, update, currentBatch]);

  // Newly imported pages that are not in any group yet go to Unsorted.
  useEffect(() => {
    if (!groups) return;
    const known = new Set(groups.flatMap((g) => g.pageIds));
    const extra = inbox.filter((p) => !known.has(p.id)).map((p) => p.id);
    if (!extra.length) return;
    // Syncing local sort state with pages that arrive from storage after first render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setGroups((gs) => {
      const u = gs!.find((g) => g.title === UNSORTED);
      if (u) return gs!.map((g) => (g === u ? { ...g, pageIds: [...g.pageIds, ...extra] } : g));
      return [...gs!, { key: `u${Date.now()}`, title: UNSORTED, author: "", pageIds: extra, type: "other" as ProjectType, category: "" }];
    });
  }, [groups, inbox]);

  const visible = useMemo(
    () => (groups ? groups.map((g) => ({ ...g, pageIds: g.pageIds.filter((id) => inboxIds.has(id)) })).filter((g) => g.pageIds.length) : null),
    [groups, inboxIds],
  );

  if (!ready) return <Loading />;
  const byId = new Map(lib.pages.map((p) => [p.id, p]));

  // Every edit is written onto the pages (suggestedTitle / suggestedAuthor), which grouping uses
  // first, so a reload rebuilds exactly the groups the user arranged.
  const commit = (next: Group[]) => {
    setGroups(next);
    const assign = new Map<string, { title?: string; author?: string }>();
    for (const g of next) for (const id of g.pageIds) assign.set(id, { title: g.title.trim() || undefined, author: g.author.trim() || undefined });
    update((l) => ({
      ...l,
      pages: l.pages.map((p) => {
        const a = assign.get(p.id);
        return a && p.projectId === null ? { ...p, suggestedTitle: a.title, suggestedAuthor: a.author } : p;
      }),
    }));
  };
  const edit = (key: string, patch: Partial<Group>) => commit(groups!.map((g) => (g.key === key ? { ...g, ...patch } : g)));
  const discard = (pageId: string) => {
    const pg = byId.get(pageId);
    if (pg?.image) void deleteImage(pg.image);
    update((l) => ({ ...l, pages: l.pages.filter((p) => p.id !== pageId) }));
  };
  const doMove = (pageId: string, toKey: string | "new") => {
    let next = groups!.map((g) => ({ ...g, pageIds: g.pageIds.filter((id) => id !== pageId) }));
    if (toKey === "new") {
      const taken = new Set(next.map((g) => g.title.toLowerCase()));
      let title = "New study set";
      for (let i = 2; taken.has(title.toLowerCase()); i++) title = `New study set ${i}`;
      const from = groups!.find((g) => g.pageIds.includes(pageId));
      next = [...next, { key: `new:${pageId}`, title, author: "", pageIds: [pageId], type: from?.type ?? "book", category: from?.category ?? "" }];
    } else next = next.map((g) => (g.key === toKey ? { ...g, pageIds: [...g.pageIds, pageId] } : g));
    commit(next.filter((g) => g.pageIds.length));
    setMovePage(null);
  };

  const addToExisting = async (g: Group, project: Project) => {
    const pages = await withDefinitions(g.pageIds.map((id) => byId.get(id)!).filter(Boolean), update);
    const { result } = await buildLessons({ title: project.title, author: project.author, type: project.type }, toBuildPages(pages), lib.profile);
    update((l) => {
      const hasQuotes = l.lessons.some((x) => x.projectId === project.id && x.kind === "quotes");
      const next = extendProject(l, project.id, g.pageIds, result, hasQuotes || project.focus === "ideas+quotes" ? result.quotes : []);
      return logEvent(next, "pages_added", { pages: g.pageIds.length, projectId: project.id });
    });
    router.push(`/app/p/${project.id}`);
  };

  // Unsorted and "Loose notes" stay here for the user to decide (spec 9.6).
  const todo = (visible ?? []).filter((g) => g.title.trim() && g.title !== UNSORTED && g.title !== LOOSE_NOTES);

  // "Create all" (spec 9.6): every group but Unsorted, one at a time, no per-project questions.
  const createAll = async () => {
    const made = [...lib.projects];
    let projects = 0;
    let pageCount = 0;
    let anySmart = false;
    const cats = new Set<string>();
    for (const [i, g] of todo.entries()) {
      setBulk({ i: i + 1, n: todo.length, title: g.title.trim() });
      const pages = await withDefinitions(g.pageIds.map((id) => byId.get(id)!).filter(Boolean), update);
      const match = matchingProject(made, g.title.trim(), g.author);
      const { result, smart: s } = await buildLessons(
        { title: match?.title ?? g.title.trim(), author: (match?.author ?? g.author) || undefined, type: match?.type ?? g.type },
        toBuildPages(pages),
        lib.profile,
      );
      anySmart ||= s;
      pageCount += pages.length;
      if (match) {
        update((l) => {
          const hasQuotes = l.lessons.some((x) => x.projectId === match.id && x.kind === "quotes");
          const next = extendProject(l, match.id, g.pageIds, result, hasQuotes || match.focus === "ideas+quotes" ? result.quotes : []);
          return logEvent(next, "pages_added", { pages: g.pageIds.length, projectId: match.id });
        });
        if (match.category) cats.add(match.category);
        continue;
      }
      const projectId = newId();
      const quotes = g.type === "book" && result.quotes.length >= 3 ? result.quotes : [];
      const built = materialize(projectId, result, quotes);
      let category = "";
      update((l) => {
        const next = addProject(l, g, { ...built, projectId }, { focus: quotes.length ? "ideas+quotes" : "ideas", quotesAsked: true });
        const p = next.projects.find((x) => x.id === projectId)!;
        category = p.category ?? "";
        made.push(p);
        return next;
      });
      if (category) cats.add(category);
      projects++;
    }
    update((l) => logEvent(l, "organize_all", { projects, pages: pageCount, categories: cats.size, smart: anySmart }));
    setBulk(null);
    router.push("/app");
  };

  // One tap from the shortlist: make (or extend) that set and open the topic holding the first idea.
  const shortGroup = shortlist ? (visible ?? []).find((g) => g.key === shortlist.groupKey) : undefined;
  const startShortlist = async (g: Group, list: Shortlist) => {
    setStartingDrill(true);
    const pages = g.pageIds.map((id) => byId.get(id)!).filter(Boolean);
    const match = matchingProject(lib.projects, g.title.trim(), g.author);
    const { result } = await buildLessons(
      { title: match?.title ?? g.title.trim(), author: (match?.author ?? g.author) || undefined, type: match?.type ?? g.type },
      toBuildPages(pages),
      lib.profile,
    );
    const projectId = match?.id ?? newId();
    const fn = (l: Library): Library => {
      const next = match
        ? logEvent(extendProject(l, projectId, g.pageIds, result, []), "pages_added", { pages: g.pageIds.length, projectId })
        : addProject(l, g, { ...materialize(projectId, result, []), projectId }, { focus: "ideas", quotesAsked: false });
      const started = logEvent(next, "shortlist_started", { ideas: list.ideas.length, pages: g.pageIds.length, existing: !!match });
      return appendPilotEvent(started, "shortlist_started", { shortlist: shortlistId.current, pages: g.pageIds.length, existing: !!match }, new Date(), `${shortlistId.current}:started`);
    };
    // IDs are made inside the update, so the topic to open is read from the same saved library.
    const goal = list.ideas[0]?.title;
    let lessonId: string | undefined;
    update((l) => {
      const after = fn(l);
      const card = after.cards.find((c) => c.projectId === projectId && goal && (c.term === goal || c.answer === goal));
      lessonId = card?.lessonId ?? currentLesson(projectLessons(after, projectId))?.id;
      return after;
    });
    if (lessonId)
      try {
        sessionStorage.setItem(SHORTLIST_HANDOFF, JSON.stringify({ lessonId, id: shortlistId.current }));
      } catch {
        /* private mode: the drill is still logged, just not linked */
      }
    router.push(lessonId ? `/app/learn/${lessonId}` : `/app/p/${projectId}`);
  };

  return (
    <>
      <BackHeader href="/app" title="Sort pages" />
      <Page>
        {!visible ? (
          <div className="flex items-center gap-3 py-16 text-muted">
            <LoaderCircle className="animate-spin" size={22} /> Grouping pages by book
          </div>
        ) : visible.length === 0 ? (
          <div className="py-12 text-center">
            <h2 className="text-[24px] font-black">Nothing to sort</h2>
            <p className="mt-1 text-muted">New pages land here after you import them.</p>
            <div className="mt-6 flex justify-center gap-3">
              <Link href="/app/import" className="btn">
                Import pages
              </Link>
              <Link href="/app" className="btn btn-secondary">
                Home
              </Link>
            </div>
          </div>
        ) : (
          <>
            {shortlist && shortGroup && (
              <StudyShortlist
                from={shortGroup.title.trim()}
                ideas={shortlist.ideas}
                starting={startingDrill}
                onStart={() => plusFirst("shortlist", () => void startShortlist(shortGroup, shortlist))}
              />
            )}
            <h2 className="text-[26px] font-black leading-tight tracking-tight">
              {visible.length} study set{visible.length === 1 ? "" : "s"}
            </h2>
            {visible.length > 1 && (
              <p className="mt-2 text-[17px] font-extrabold" data-testid="sort-summary">
                {detectionSummary(visible.map((g) => ({ title: g.title, type: g.type, pages: g.pageIds.length })))}
              </p>
            )}
            <p className="mt-1 text-muted">
              Check the names and move any page that landed in the wrong set.
            </p>
            {todo.length >= 2 && (
              <section className="mt-5 rounded-[16px] bg-shelf p-4" data-testid="create-all">
                {bulk ? (
                  <div aria-live="polite">
                    <p className="font-extrabold">
                      Building {bulk.i} of {bulk.n}: {bulk.title}
                    </p>
                    <div className="mt-3">
                      <ProgressBar value={(bulk.i - 1) / bulk.n} label="Building projects" />
                    </div>
                  </div>
                ) : (
                  <button className={`btn btn-block ${shortlist && shortGroup ? "btn-secondary" : ""}`} onClick={() => plusFirst("create_all", () => void createAll())}>
                    Create all {todo.length} study sets
                  </button>
                )}
              </section>
            )}
            <div className="mt-6 grid grid-cols-1 gap-5">
              {visible.map((g) => {
                const match = matchingProject(lib.projects, g.title.trim(), g.author);
                const wordCount = g.pageIds.every((id) => byId.get(id)?.words?.length) ? wordEntries(g.pageIds.map((id) => byId.get(id)!)).length : 0;
                return (
                  <section key={g.key} className="rounded-[20px] bg-shelf p-4 sm:p-5" data-testid="sort-group">
                    <div className="grid gap-2 sm:grid-cols-[1fr_200px]">
                      <input className="input !py-2.5 !text-[18px] !font-extrabold" value={g.title} aria-label="Title" onChange={(e) => edit(g.key, { title: e.target.value })} />
                      <input className="input !py-2.5" value={g.author} placeholder="Author" aria-label="Author" onChange={(e) => edit(g.key, { author: e.target.value })} />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[14px] font-bold text-muted">
                        {wordCount ? `${wordCount} word${wordCount === 1 ? "" : "s"}` : `${g.pageIds.length} page${g.pageIds.length === 1 ? "" : "s"}`}
                        {!wordCount && (() => {
                          const files = new Set(g.pageIds.map((id) => byId.get(id)?.sourceName).filter(Boolean)).size;
                          const notes = g.pageIds.every((id) => byId.get(id)?.noteId);
                          return files > 1 ? ` from ${files} ${notes ? "notes" : "files"}` : "";
                        })()}
                      </p>
                      <div className="flex gap-1 rounded-[12px] bg-shelf p-1" role="radiogroup" aria-label="Project type">
                        {TYPES.map(([t, label]) => (
                          <button
                            key={t}
                            role="radio"
                            aria-checked={g.type === t}
                            onClick={() => setGroups((gs) => gs!.map((x) => (x.key === g.key ? { ...x, type: t } : x)))}
                            className={`h-8 rounded-[9px] px-3 text-[14px] font-extrabold ${g.type === t ? "bg-paper text-ink shadow-[0_2px_0_var(--line)]" : "text-muted"}`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <ul className="no-scrollbar -mx-4 mt-2 flex gap-3 overflow-x-auto px-4 pb-1 sm:-mx-5 sm:px-5">
                      {g.pageIds.map((id) => {
                        const pg = byId.get(id);
                        if (!pg) return null;
                        return (
                          <li key={id} className="relative w-[104px] flex-none">
                            <PageThumb page={pg} />
                            <button
                              onClick={() => setMovePage({ pageId: id, from: g.key })}
                              aria-label="Page options"
                              className="absolute right-1.5 top-1.5 rounded-full bg-paper p-1 text-ink shadow-[0_2px_0_var(--line)]"
                            >
                              <MoreHorizontal size={16} strokeWidth={2.75} />
                            </button>
                            <p className="mt-1 line-clamp-2 text-[12px] font-semibold text-muted">
                              {pg.pageNumber ? <span className="font-extrabold text-ink">p. {pg.pageNumber} </span> : null}
                              {pg.words?.length ? pg.words.slice(0, 4).map((w) => w.term).join(", ") : (pg.heading ?? pg.header ?? pg.text.slice(0, 60))}
                            </p>
                            {pg.sourceName && <p className="truncate text-[11px] font-bold text-muted/80">{pg.sourceIndex ? `${pg.sourceName}, ${pg.sourceIndex}` : pg.sourceName}</p>}
                          </li>
                        );
                      })}
                    </ul>
                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      {match ? (
                        <button className="btn btn-block" onClick={() => void addToExisting(g, match)}>
                          Add all to {match.title.length > 22 ? match.title.slice(0, 21) + "…" : match.title}
                        </button>
                      ) : (
                        <button className={`btn btn-block ${shortlist && shortGroup ? "btn-secondary" : ""}`} onClick={() => plusFirst("create_project", () => setCreating(g))} disabled={!g.title.trim()}>
                          Create study set
                        </button>
                      )}
                      {lib.projects.length > 0 ? (
                        <select
                          className="input !h-[52px] !py-0 font-bold"
                          aria-label="Add to an existing study set"
                          value=""
                          onChange={(e) => {
                            const p = lib.projects.find((x) => x.id === e.target.value);
                            if (p) void addToExisting(g, p);
                          }}
                        >
                          <option value="">Add to a study set</option>
                          {lib.projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.title}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <button className="btn btn-secondary btn-block" onClick={() => g.pageIds.forEach(discard)}>
                          Discard these pages
                        </button>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          </>
        )}
      </Page>


      <Sheet open={!!movePage} onClose={() => setMovePage(null)} label="Move page">
        {movePage && (
          <>
            <h3 className="pr-8 text-[20px] font-black">Move this page</h3>
            <p className="serif mt-2 line-clamp-3 text-muted">{byId.get(movePage.pageId)?.text}</p>
            <div className="mt-4 grid grid-cols-1 gap-2.5">
              {(visible ?? [])
                .filter((g) => g.key !== movePage.from)
                .map((g) => (
                  <button key={g.key} className="tile" onClick={() => doMove(movePage.pageId, g.key)}>
                    {g.title}
                  </button>
                ))}
              <button className="tile" onClick={() => doMove(movePage.pageId, "new")}>
                A new book
              </button>
              <button
                className="tile !text-red"
                onClick={() => {
                  discard(movePage.pageId);
                  setMovePage(null);
                }}
              >
                Discard page
              </button>
            </div>
          </>
        )}
      </Sheet>

      {paywall && (
        <div className="anim-fade fixed inset-0 z-50 overflow-y-auto bg-paper" role="dialog" aria-modal="true" aria-label="OpenStudy Plus">
          <Page>
            <Paywall from={paywall} returnTo="/app/sort" onClose={() => setPaywall(null)} />
          </Page>
        </div>
      )}

      {creating && (
        <CreateFlow
          group={creating}
          pages={creating.pageIds.map((id) => byId.get(id)!).filter(Boolean)}
          lib={lib}
          onClose={() => setCreating(null)}
          onUpdate={update}
          onCreate={(projectId, fn) => {
            update(fn);
            setCreating(null);
            // Straight into the first drill (spec 17.2); the set's screen comes after.
            const first = currentLesson(projectLessons(fn(lib), projectId));
            router.push(first ? `/app/learn/${first.id}` : `/app/p/${projectId}`);
          }}
        />
      )}
    </>
  );
}

function CreateFlow({
  group,
  pages,
  lib,
  onClose,
  onCreate,
  onUpdate,
}: {
  group: Group;
  pages: LibPage[];
  lib: Library;
  onClose: () => void;
  onCreate: (projectId: string, fn: (l: Library) => Library) => void;
  onUpdate: (fn: (l: Library) => Library) => void;
}) {
  const [step, setStep] = useState<"focus" | "building" | "quotes">(group.type === "book" ? "focus" : "building");
  const [focus, setFocus] = useState<Project["focus"] | null>(null);
  const [build, setBuild] = useState<BuildResult | null>(null);
  const [wantQuotes, setWantQuotes] = useState<boolean | null>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const title = group.title.trim();

  const finish = (b: BuildResult, quotes: QuoteDraft[], asked: boolean, yes: boolean, f: Project["focus"]) => {
    const projectId = newId();
    const built = materialize(projectId, b, yes ? quotes : []);
    onCreate(projectId, (l) => {
      const next = addProject(l, { ...group, pageIds: pages.map((p) => p.id) }, { ...built, projectId }, { focus: f, quotesAsked: asked });
      return asked ? logEvent(next, "quotes_answer", { yes, count: yes ? quotes.length : 0 }) : next;
    });
  };

  const choose = async (f: Project["focus"]) => {
    setFocus(f);
    setStep("building");
    const ready = await withDefinitions(pages, onUpdate);
    const { result } = await buildLessons({ title, author: group.author || undefined, type: group.type }, toBuildPages(ready), lib.profile);
    setBuild(result);
    // The quotes question is only for books, or when there are verbatim excerpts (spec 8.4).
    const askQuotes = group.type === "book" || pages.some((p) => p.verbatim);
    if (askQuotes && result.quotes.length > 0) {
      setWantQuotes(f === "ideas+quotes" ? true : null);
      setTicked(new Set(result.quotes.map((_, i) => i)));
      setStep("quotes");
    } else {
      finish(result, [], false, false, f);
    }
  };

  const autoStarted = useRef(false);
  useEffect(() => {
    if (group.type === "book" || autoStarted.current) return;
    autoStarted.current = true;
    void choose("ideas");
  });

  return (
    <Sheet open onClose={onClose} label="Create project">
      {step === "focus" && (
        <div className="anim-fade">
          <h3 className="pr-8 text-[24px] font-black leading-tight">How do you want to study {title}?</h3>
          <div className="mt-5 grid grid-cols-1 gap-3">
            <OptionTile label="Big ideas" sub="Themes and key facts" selected={focus === "ideas"} onClick={() => void choose("ideas")} />
            <OptionTile label="Ideas and exact quotes" sub="Also learn the best lines word for word" selected={focus === "ideas+quotes"} onClick={() => void choose("ideas+quotes")} />
          </div>
        </div>
      )}
      {step === "building" && (
        <div className="flex items-center gap-3 py-10 font-bold text-muted">
          <LoaderCircle className="animate-spin" size={22} /> Building lessons for {title}
        </div>
      )}
      {step === "quotes" && build && (
        <div className="anim-fade">
          <h3 className="pr-8 text-[22px] font-black leading-tight">
            We found {build.quotes.length} line{build.quotes.length === 1 ? "" : "s"} that read like quotes. Want a Quotes lesson so you learn the exact wording?
          </h3>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <button className="tile justify-center" aria-pressed={wantQuotes === true} onClick={() => setWantQuotes(true)}>
              Yes, make it
            </button>
            <button className="tile justify-center" aria-pressed={wantQuotes === false} onClick={() => setWantQuotes(false)}>
              No, just the ideas
            </button>
          </div>
          {wantQuotes && (
            <ul className="mt-5 grid max-h-[40dvh] gap-2 overflow-y-auto pr-1">
              {build.quotes.map((q, i) => {
                const on = ticked.has(i);
                return (
                  <li key={i}>
                    <button
                      onClick={() => {
                        const n = new Set(ticked);
                        if (on) n.delete(i);
                        else n.add(i);
                        setTicked(n);
                      }}
                      className={`flex w-full items-start gap-3 rounded-[12px] border-2 p-3 text-left ${on ? "border-blue bg-blue-soft" : "border-line"}`}
                      aria-pressed={on}
                    >
                      <span className={`mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-[7px] border-2 ${on ? "border-blue bg-blue text-white" : "border-[var(--line-strong)]"}`}>
                        {on && <Check size={16} strokeWidth={3.5} />}
                      </span>
                      <span className="serif text-[16px] leading-snug">{q.text}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <button
            className="btn btn-block mt-6"
            disabled={wantQuotes === null || (wantQuotes && ticked.size === 0)}
            onClick={() => finish(build, build.quotes.filter((_, i) => ticked.has(i)), true, !!wantQuotes, focus ?? "ideas")}
          >
            Build my lessons
          </button>
        </div>
      )}
    </Sheet>
  );
}
