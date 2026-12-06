"use client";

import { Check, LoaderCircle, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BuildResult, QuoteDraft } from "@/engine/builder";
import { groupPages, LOOSE_NOTES, UNSORTED } from "@/engine/grouping";
import { matchingProject, nameKey } from "@/engine/identity";
import { pageSets } from "@/engine/lookup";
import { detectionSummary } from "@/engine/summary";
import { wordEntries } from "@/engine/classbuilder";
import { sortDoneProps } from "@/engine/events";
import { createProject, currentLesson, extendProject, logEvent, materialize, projectLessons } from "@/engine/library";
import type { IdeaChoice, Library, Page as LibPage, Project, ProjectType } from "@/engine/types";
import { newId } from "@/engine/util";
import { buildLessons, smartDefine, suggestGroups } from "@/lib/ai";
import { toBuildPages } from "@/lib/actions";
import { deleteImage } from "@/lib/images";
import { couldNeedPlus, needsPlusNow, useAccount, usePlusForSale } from "@/lib/account";
import { useLibrary } from "@/lib/store";
import { CHANGE_STOPPED } from "@/lib/library-sync";
import { BackHeader, Loading, Page } from "@/components/app/AppChrome";
import { PageThumb } from "@/components/app/PageThumb";
import { Paywall } from "@/components/app/Paywall";
import { ProgressBar, Sheet } from "@/components/ui/basics";
import { OptionTile } from "@/components/ui/OptionTile";
import { StudyShortlist, type IdeaDecision } from "@/components/app/StudyShortlist";
import { SourceThumb } from "@/components/app/SourceImage";
import { pickShortlist, rankGroups, type RankedGroup, type Shortlist, type StudyIdea } from "@/engine/salience";
import {
  decideIdea,
  freeToFile,
  ideaPage,
  markUnbuilt,
  REASON_COPY,
  restoreToInbox,
  restrictBuild,
  saveForLater,
  savedPages,
  fillDefinitions,
  nameGroupPages,
  sortablePages,
  buildStarter,
  isTopic,
  pagesGained,
  STARTER_PAGES,
  triageGroups,
  type Triage,
} from "@/engine/triage";
import { asidePages } from "@/engine/importance";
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

/**
 * Fill missing word definitions with smart organize before building, and save them on the pages (spec
 * 10.2). Only words still without a definition in what every tab has stored get one, so a slow answer
 * never puts back an older copy of a page or replaces a definition the learner wrote meanwhile, and
 * the build uses the pages as stored after that (a learner's definition wins). `save` returns the
 * stored library, or null when nothing could be saved (a Reset since the build began, or storage
 * failing); the build then goes on with the definitions found.
 */
async function withDefinitions(pages: LibPage[], save: (fn: (l: Library) => Library) => Promise<Library | null>): Promise<LibPage[]> {
  const { pages: out, count } = await smartDefine(pages);
  if (!count) return pages;
  const stored = await save((l) => {
    const r = fillDefinitions(l, out);
    return r.count ? logEvent(r.lib, "word_defined", { source: "smart", count: r.count }) : l;
  }).catch(() => null);
  if (!stored) return out;
  const byId = new Map(stored.pages.map((p) => [p.id, p]));
  return out.map((p) => byId.get(p.id) ?? p);
}

/** A book group's pages around its ideas (contents, notes, index: spec 44), built after the rest. */
function asideIn(pageIds: string[], byId: Map<string, LibPage>, type?: ProjectType): Set<string> {
  return type === "class" ? new Set() : asidePages(pageIds.map((id) => byId.get(id)).filter((p): p is LibPage => !!p));
}

/** Pages ready to build, each defined once however often a growing starter bite asks for it (spec 23). */
function pagesReady(byId: Map<string, LibPage>, save: (fn: (l: Library) => Library) => Promise<Library | null>) {
  const done = new Map<string, LibPage>();
  return async (ids: string[]): Promise<LibPage[]> => {
    const fresh = ids.filter((id) => !done.has(id)).map((id) => byId.get(id)).filter((p): p is LibPage => !!p);
    for (const p of await withDefinitions(fresh, save)) done.set(p.id, p);
    return ids.map((id) => done.get(id)).filter((p): p is LibPage => !!p);
  };
}

type Filed = { sets: number; pages: number; waiting: number; at: number };
const FILED_KEY = "openstudy.sort.filed";
/** What was just filed (spec 23), kept in this tab for a few minutes so Inbox clear survives a reload. */
function readFiled(): Filed | null {
  try {
    const f = JSON.parse(sessionStorage.getItem(FILED_KEY) ?? "null") as Filed | null;
    return f && Date.now() - f.at < 10 * 60_000 ? f : null;
  } catch {
    return null;
  }
}

function writeFiled(f: Omit<Filed, "at"> | null): Filed | null {
  const next = f && { ...f, at: Date.now() };
  try {
    if (next) sessionStorage.setItem(FILED_KEY, JSON.stringify(next));
    else sessionStorage.removeItem(FILED_KEY);
  } catch {
    /* private mode: the summary lasts until the page closes */
  }
  return next;
}

const TYPES: [ProjectType, string][] = [
  ["book", "Book"],
  ["class", "Class"],
  ["other", "Other"],
];

/** "A, B, C and 2 more": names a few sets without a long list. */
function titleList(gs: { title: string }[]): string {
  const names = gs.map((g) => g.title.trim() || UNSORTED);
  if (names.length <= 3) return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

export default function SortPage() {
  const { lib, ready, update, commitChange, resetEpoch } = useLibrary();
  const router = useRouter();
  const { currentBatch } = useImportQueue();
  const [groups, setGroups] = useState<Group[] | null>(null);
  // The set being created in the sheet, with its starter bite and the reset id when it began.
  const [creating, setCreating] = useState<{ g: Group; starred: Set<string>; since: string | undefined } | null>(null);
  const [movePage, setMovePage] = useState<{ pageId: string; from: string } | null>(null);
  const [bulk, setBulk] = useState<{ i: number; n: number; title: string } | null>(null);
  // Creating projects needs OpenStudy Plus (spec 11.5); importing and sorting stay free.
  const { account } = useAccount();
  const [paywall, setPaywall] = useState<string | null>(null);
  // The action the paywall stands in front of: closed by the learner it is dropped; closed because
  // Plus turned out not to be for sale, it goes on.
  const afterPaywall = useRef<(() => void) | null>(null);
  const closePaywall = useCallback(() => {
    afterPaywall.current = null;
    setPaywall(null);
  }, []);
  const paywallFree = useCallback(() => {
    const go = afterPaywall.current;
    afterPaywall.current = null;
    setPaywall(null);
    go?.();
  }, []);
  // Locks only on a fresh answer that Plus is for sale (spec 24): a page left open since it went off sale
  // goes on. While that is asked the screen is inert and the Move page dialog closes, so the groups the
  // action was tapped on cannot change under it and a double tap files once; an answer that comes after
  // the screen was left does nothing.
  const checking = useRef(false);
  const [checkingPlus, setCheckingPlus] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const plusFirst = (from: string, go: () => void) => {
    if (!couldNeedPlus(account)) return go();
    if (checking.current) return;
    checking.current = true;
    setCheckingPlus(true);
    setMovePage(null);
    void needsPlusNow(account)
      .then((locked) => {
        if (!alive.current) return;
        if (!locked) return go();
        afterPaywall.current = go;
        setPaywall(from);
      })
      .finally(() => {
        checking.current = false;
        if (alive.current) setCheckingPlus(false);
      });
  };
  // Pages saved for later (spec 23) wait outside the inbox until restored.
  const inbox = useMemo(() => sortablePages(lib), [lib]);
  const inboxIds = useMemo(() => new Set(inbox.map((p) => p.id)), [inbox]);
  const saved = useMemo(() => savedPages(lib), [lib]);
  const started = useRef(false);
  const [rankedGroups, setRankedGroups] = useState<RankedGroup[] | null>(null);
  const [startingDrill, setStartingDrill] = useState(false);
  const ranked = useRef(false);
  const shortlistId = useRef(newId());
  const [last, setLast] = useState<(IdeaDecision & { prev?: IdeaChoice }) | null>(null);
  const [sourceOf, setSourceOf] = useState<StudyIdea | null>(null);
  const [filing, setFiling] = useState<{ i: number; n: number; title: string } | null>(null);
  const [filed, setFiledState] = useState<Filed | null>(readFiled);
  // A filing that could not be saved (storage full): said on the page, and nothing was filed.
  const [saveError, setSaveError] = useState(false);
  const setFiled = (f: Omit<Filed, "at"> | null) => setFiledState(writeFiled(f));
  const choices = lib.webStudy?.choices;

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
      // Ranked once; Star and Skip re-pick from these rankings without ranking again.
      const rg = rankGroups(named, new Map(toBuildPages(inbox).map((p) => [p.id, p])));
      setRankedGroups(rg);
      const sid = shortlistId.current;
      if (!groups.length) return;
      const batch = currentBatch();
      update((l) => {
        const list = pickShortlist(rg, l.webStudy?.choices ?? {});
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

  // Newly imported pages that are not in any group yet: a page named by its folder or album joins the set of
  // that name, or starts it (spec 47); any other page goes to Unsorted.
  useEffect(() => {
    if (!groups) return;
    const known = new Set(groups.flatMap((g) => g.pageIds));
    const extra = inbox.filter((p) => !known.has(p.id));
    if (!extra.length) return;
    // Syncing local sort state with pages that arrive from storage after first render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setGroups((gs) => {
      let next = gs!;
      const loose: string[] = [];
      for (const p of extra) {
        const name = p.setFrom ? p.suggestedTitle?.trim() : undefined;
        if (!name) {
          loose.push(p.id);
          continue;
        }
        const hit = next.find((g) => g.title !== UNSORTED && nameKey(g.title) === nameKey(name));
        if (hit) next = next.map((g) => (g === hit ? { ...g, pageIds: [...g.pageIds, p.id] } : g));
        else {
          const made = groupPages([p])[0];
          next = [...next, { key: `n${Date.now()}:${nameKey(name)}`, title: name, author: "", pageIds: [p.id], type: made?.type ?? "book", category: made?.category ?? "" }];
        }
      }
      if (!loose.length) return next;
      const u = next.find((g) => g.title === UNSORTED);
      if (u) return next.map((g) => (g === u ? { ...g, pageIds: [...g.pageIds, ...loose] } : g));
      return [...next, { key: `u${Date.now()}`, title: UNSORTED, author: "", pageIds: loose, type: "other" as ProjectType, category: "" }];
    });
  }, [groups, inbox]);

  const visible = useMemo(
    () => (groups ? groups.map((g) => ({ ...g, pageIds: g.pageIds.filter((id) => inboxIds.has(id)) })).filter((g) => g.pageIds.length) : null),
    [groups, inboxIds],
  );
  // The shortlist follows Star and Skip, and drops a group once it is filed or saved for later.
  const shortlist: Shortlist | null = useMemo(() => {
    if (!rankedGroups || !visible) return null;
    // Only ideas on pages still in their group: a page moved, discarded or filed takes its ideas with it.
    const pagesOf = new Map(visible.map((g) => [g.key, new Set(g.pageIds)]));
    return pickShortlist(
      rankedGroups.filter((r) => pagesOf.has(r.groupKey)).map((r) => ({ ...r, ranked: r.ranked.filter((i) => pagesOf.get(r.groupKey)!.has(i.pageId)) })),
      choices ?? {},
    );
  }, [rankedGroups, visible, choices]);
  // Which suggested sets are sure enough to file in one action (spec 23).
  const triage = useMemo(
    () => (visible ? triageGroups(visible, new Map(inbox.map((p) => [p.id, p])), pageSets(lib.projects)) : new Map<string, Triage>()),
    [visible, inbox, lib.projects],
  );

  if (!ready) return <Loading />;
  const byId = new Map(lib.pages.map((p) => [p.id, p]));
  // A set named by a folder or album (spec 47) joins only a study set of exactly its name.
  const namedGroup = (g: Group) => g.pageIds.some((id) => !!byId.get(id)?.setFrom);

  // Each edit is written onto the pages of the sets it touched (suggestedTitle / suggestedAuthor), which
  // grouping uses first, so a reload rebuilds the groups the user arranged. Sets the learner did not
  // touch keep their own names, so triage still judges them by their sources (spec 23). Only what the
  // learner changed is written: a new title leaves each page's own author, so pages naming different
  // authors still need a look; setting the author settles it for the whole set.
  const commit = (next: Group[], touched: Set<string>, fields: { title?: boolean; author?: boolean }, authorFor: Set<string> = new Set()) => {
    setGroups(next);
    const named = next.filter((g) => touched.has(g.key));
    update((l) => nameGroupPages(l, named, fields, authorFor));
  };
  const edit = (key: string, patch: Partial<Group>) =>
    commit(
      groups!.map((g) => (g.key === key ? { ...g, ...patch } : g)),
      new Set([key]),
      { title: "title" in patch, author: "author" in patch },
    );
  const discard = (pageId: string) => {
    if (checking.current) return;
    const pg = byId.get(pageId);
    if (pg?.image) void deleteImage(pg.image);
    update((l) => ({ ...l, pages: l.pages.filter((p) => p.id !== pageId) }));
  };
  const doMove = (pageId: string, toKey: string | "new") => {
    if (checking.current) return;
    let next = groups!.map((g) => ({ ...g, pageIds: g.pageIds.filter((id) => id !== pageId) }));
    const touched = new Set([groups!.find((g) => g.pageIds.includes(pageId))?.key ?? "", toKey === "new" ? `new:${pageId}` : toKey]);
    if (toKey === "new") {
      const taken = new Set(next.map((g) => g.title.toLowerCase()));
      let title = "New study set";
      for (let i = 2; taken.has(title.toLowerCase()); i++) title = `New study set ${i}`;
      const from = groups!.find((g) => g.pageIds.includes(pageId));
      next = [...next, { key: `new:${pageId}`, title, author: "", pageIds: [pageId], type: from?.type ?? "book", category: from?.category ?? "" }];
    } else next = next.map((g) => (g.key === toKey ? { ...g, pageIds: [...g.pageIds, pageId] } : g));
    // The moved page takes the set's author along with its title; the set's other pages keep their own.
    commit(
      next.filter((g) => g.pageIds.length),
      touched,
      { title: true },
      new Set([pageId]),
    );
    setMovePage(null);
  };

  // Star, Skip and Undo (spec 23): only the suggestion changes, never a card or its schedule.
  const decide = (idea: StudyIdea, d: "star" | "skip" | null) => {
    const prev = lib.webStudy?.choices?.[idea.key];
    setLast({ key: idea.key, title: idea.title, d: d ?? "unstar", prev });
    const sid = shortlistId.current;
    update((l) =>
      appendPilotEvent(decideIdea(l, idea.key, d), "suggestion_decided", (run) => ({ shortlist: sid, idea: opaqueId(run, idea.key), decision: d ?? "unstar" })),
    );
  };
  const undo = () => {
    if (!last) return;
    const { key, prev } = last;
    const sid = shortlistId.current;
    update((l) => appendPilotEvent(decideIdea(l, key, prev?.d ?? null), "suggestion_decided", (run) => ({ shortlist: sid, idea: opaqueId(run, key), decision: "undo" })));
    setLast(null);
  };
  const starredIn = (g: Group) => {
    const ids = new Set(g.pageIds);
    return new Set(
      Object.entries(lib.webStudy?.choices ?? {})
        .filter(([, c]) => c.d === "star")
        .map(([k]) => ideaPage(k))
        .filter((id) => ids.has(id)),
    );
  };
  const saveLater = (list: Group[]) => {
    const ids = list.flatMap((g) => g.pageIds);
    const props = { pages: ids.length, sets: list.length };
    update((l) => appendPilotEvent(logEvent(saveForLater(l, ids), "pages_saved_for_later", props), "pages_saved_for_later", props));
  };
  const restoreAll = () => {
    const props = { pages: saved.length };
    update((l) => appendPilotEvent(logEvent(restoreToInbox(l), "pages_restored", props), "pages_restored", props));
    // Regroup with the restored pages, so they land in their own sets instead of Unsorted, and rank
    // the shortlist again: it is a new shortlist.
    started.current = false;
    ranked.current = false;
    shortlistId.current = newId();
    setRankedGroups(null);
    setLast(null);
    setGroups(null);
    setFiled(null);
  };

  /**
   * A change against what every tab has stored (spec 23), for work that began at reset id `since`:
   * dropped (null) if the library was Reset after that.
   */
  const saveStored = (since: string | undefined) => (fn: (l: Library) => Library) =>
    commitChange(fn, since).catch((e): null => {
      if (e instanceof Error && e.message === CHANGE_STOPPED) return null;
      throw e;
    });

  /**
   * Files a set's pages (spec 23), as one change against what every tab has stored: only pages still
   * in the inbox are filed, the topics keep only cards from the starter bite's pages, and the rest wait
   * for Find more ideas. Null when nothing was left to file, "stopped" after a Reset, "failed" when it
   * could not be saved (storage full), with nothing saved.
   */
  const fileInto = async (
    g: Group,
    starter: string[],
    result: BuildResult,
    target: { match?: Project; projectId: string },
    since: string | undefined,
    opts: { quotes: QuoteDraft[]; focus?: Project["focus"]; quotesAsked: boolean; after?: (l: Library, filed: { ids: string[]; rest: string[] }) => Library },
  ): Promise<{ lib: Library; ids: string[]; rest: string[] } | null | "stopped" | "failed"> => {
    let filed: { ids: string[]; rest: string[] } | null = null;
    try {
      const after = await commitChange((l) => {
        filed = null;
        const free = freeToFile(l, g.pageIds, starter);
        // Nothing left, or the set it was going into was deleted meanwhile.
        if (!free || (target.match && !l.projects.some((p) => p.id === target.match!.id))) return l;
        const built = restrictBuild(result, free.bite, free.whole);
        // Every page the topics came from was filed or deleted meanwhile: a set with no topics would open empty.
        if (!built.lessons.length && result.lessons.some(isTopic)) return l;
        const quotes = opts.quotes.filter((q) => (q.pageId ? free.bite.has(q.pageId) : free.whole));
        let next: Library;
        if (target.match) {
          const m = l.projects.find((p) => p.id === target.match!.id)!;
          const hasQuotes = l.lessons.some((x) => x.projectId === m.id && x.kind === "quotes");
          next = logEvent(extendProject(l, m.id, free.ids, built, hasQuotes || m.focus === "ideas+quotes" ? built.quotes : []), "pages_added", { pages: free.ids.length, projectId: m.id });
        } else {
          const focus = opts.focus ?? (quotes.length ? "ideas+quotes" : "ideas");
          next = addProject(l, { ...g, pageIds: free.ids }, { ...materialize(target.projectId, built, quotes), projectId: target.projectId }, { focus, quotesAsked: opts.quotesAsked });
        }
        // Part of the bite was filed or deleted meanwhile, and topics drawn from it went too: starter pages
        // that gave nothing that was saved (after duplicates of existing cards were dropped) wait for Find
        // more ideas with the rest.
        const used = pagesGained(l, next);
        const rest = free.whole ? free.rest : [...free.rest, ...[...free.bite].filter((id) => !used.has(id))];
        next = markUnbuilt(next, target.projectId, rest);
        filed = { ids: free.ids, rest };
        return opts.after ? opts.after(next, filed) : next;
      }, since);
      const done = filed as { ids: string[]; rest: string[] } | null;
      return done ? { lib: after, ...done } : null;
    } catch (e) {
      if (e instanceof Error && e.message === CHANGE_STOPPED) return "stopped";
      setSaveError(true);
      return "failed";
    }
  };

  /** Builds each set from its starter bite and files it, one at a time (File suggested sets, Create all). */
  const fileMany = async (list: Group[], progress: (p: { i: number; n: number; title: string }) => void) => {
    const since = resetEpoch();
    let projects = pageSets(lib.projects);
    const out = { sets: 0, created: 0, pages: 0, waiting: 0, smart: false, categories: new Set<string>(), stopped: false, failed: false };
    setSaveError(false);
    for (const [i, g] of list.entries()) {
      progress({ i: i + 1, n: list.length, title: g.title.trim() });
      const match = matchingProject(projects, g.title.trim(), g.author, namedGroup(g));
      const ready = pagesReady(byId, saveStored(since));
      const project = { title: match?.title ?? g.title.trim(), author: (match?.author ?? g.author) || undefined, type: match?.type ?? g.type };
      const { ids: starter, result, smart } = await buildStarter(
        g.pageIds,
        starredIn(g),
        async (ids) => buildLessons(project, toBuildPages(await ready(ids)), lib.profile),
        STARTER_PAGES,
        asideIn(g.pageIds, byId, project.type),
      );
      out.smart ||= smart;
      const projectId = match?.id ?? newId();
      const quotes = !match && g.type === "book" && result.quotes.length >= 3 ? result.quotes : [];
      const r = await fileInto(g, starter, result, { match, projectId }, since, { quotes, quotesAsked: true });
      if (r === "stopped" || r === "failed") {
        out[r] = true;
        break;
      }
      if (!r) continue;
      projects = pageSets(r.lib.projects);
      out.sets++;
      if (!match) out.created++;
      out.pages += r.ids.length;
      out.waiting += r.rest.length;
      const category = r.lib.projects.find((p) => p.id === projectId)?.category;
      if (category) out.categories.add(category);
    }
    return out;
  };

  // File suggested sets (spec 23): each sure set is made (or added to its matching set).
  const fileGroups = async (list: Group[]) => {
    const r = await fileMany(list, setFiling);
    setFiling(null);
    // Stopped by a Reset, or another tab filed them all first: nothing happened here to count or show.
    // After a failed save, the sets filed before it are counted and the failure is shown.
    if (r.stopped || !r.sets) return;
    const props = { sets: r.sets, pages: r.pages, waiting: r.waiting };
    update((l) => appendPilotEvent(logEvent(l, "sets_filed", props), "sets_filed", props));
    setFiled(props);
  };

  const addToExisting = async (g: Group, project: Project) => {
    const since = resetEpoch();
    const ready = pagesReady(byId, saveStored(since));
    const { ids: starter, result } = await buildStarter(
      g.pageIds,
      starredIn(g),
      async (ids) => buildLessons({ title: project.title, author: project.author, type: project.type }, toBuildPages(await ready(ids)), lib.profile),
      STARTER_PAGES,
      asideIn(g.pageIds, byId, project.type),
    );
    setSaveError(false);
    const r = await fileInto(g, starter, result, { match: project, projectId: project.id }, since, { quotes: [], quotesAsked: true });
    if (r && r !== "stopped" && r !== "failed") router.push(`/app/p/${project.id}`);
  };

  // Unsorted and "Loose notes" stay here for the user to decide (spec 9.6).
  const todo = (visible ?? []).filter((g) => g.title.trim() && g.title !== UNSORTED && g.title !== LOOSE_NOTES);
  const strong = todo.filter((g) => triage.get(g.key)?.strength === "strong");
  const unsure = (visible ?? []).filter((g) => triage.get(g.key)?.strength === "uncertain");

  // "Create all" (spec 9.6): every group but Unsorted, one at a time, no per-project questions.
  const createAll = async () => {
    const r = await fileMany(todo, setBulk);
    setBulk(null);
    if (r.stopped) return;
    if (r.sets) update((l) => logEvent(l, "organize_all", { projects: r.created, pages: r.pages, categories: r.categories.size, smart: r.smart }));
    // A failed save stays on Sort with its message; the rest is still here to try again.
    if (!r.failed) router.push("/app");
  };

  // One tap from the shortlist: make (or extend) that set and open the topic holding the first idea.
  const shortGroup = shortlist ? (visible ?? []).find((g) => g.key === shortlist.groupKey) : undefined;
  const startShortlist = async (g: Group, list: Shortlist) => {
    setStartingDrill(true);
    setSaveError(false);
    const since = resetEpoch();
    // A big set starts from a starter bite that holds the shortlisted ideas (spec 23); the rest wait.
    const match = matchingProject(pageSets(lib.projects), g.title.trim(), g.author, namedGroup(g));
    const project = { title: match?.title ?? g.title.trim(), author: (match?.author ?? g.author) || undefined, type: match?.type ?? g.type };
    const { ids: starter, result } = await buildStarter(
      g.pageIds,
      new Set([...list.ideas.map((i) => i.pageId), ...starredIn(g)]),
      async (ids) => buildLessons(project, toBuildPages(ids.map((id) => byId.get(id)!).filter(Boolean)), lib.profile),
      STARTER_PAGES,
      asideIn(g.pageIds, byId, project.type),
    );
    const projectId = match?.id ?? newId();
    const goal = list.ideas[0]?.title;
    // IDs are made inside the change, so the topic to open is read from the same stored library.
    let lessonId: string | undefined;
    const r = await fileInto(g, starter, result, { match, projectId }, since, {
      quotes: [],
      focus: "ideas",
      quotesAsked: false,
      after: (l, filed) => {
        const started = logEvent(l, "shortlist_started", { ideas: list.ideas.length, pages: filed.ids.length, existing: !!match });
        const logged = appendPilotEvent(started, "shortlist_started", { shortlist: shortlistId.current, pages: filed.ids.length, existing: !!match }, new Date(), `${shortlistId.current}:started`);
        const card = logged.cards.find((c) => c.projectId === projectId && goal && (c.term === goal || c.answer === goal));
        lessonId = card?.lessonId ?? currentLesson(projectLessons(logged, projectId))?.id;
        return logged;
      },
    });
    if (!r || r === "stopped" || r === "failed") {
      setStartingDrill(false);
      return;
    }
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
      <Page inert={checkingPlus || !!paywall}>
        {saveError && (
          <p role="alert" className="mb-5 text-[16px] font-bold text-red">
            Could not save. Storage may be full. Free some space and try again.
          </p>
        )}
        {!visible ? (
          <div className="flex items-center gap-3 py-16 text-muted">
            <LoaderCircle className="animate-spin" size={22} /> Grouping pages by book
          </div>
        ) : visible.length === 0 && (saved.length > 0 || filed) ? (
          <div className="py-12 text-center" data-testid="inbox-clear">
            <h2 className="text-[24px] font-black">Inbox clear</h2>
            {filed && (
              <p className="mt-1 text-muted">
                Filed {filed.pages} page{filed.pages === 1 ? "" : "s"} into {filed.sets} study set{filed.sets === 1 ? "" : "s"}.
                {filed.waiting > 0 ? " Each set starts small. Find more ideas on a set builds the next topics." : ""}
              </p>
            )}
            {saved.length > 0 && (
              <p className="mt-1 text-muted">
                {saved.length} page{saved.length === 1 ? "" : "s"} saved for later.
              </p>
            )}
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link href="/app" className="btn">
                Home
              </Link>
              {saved.length > 0 && (
                <button className="btn btn-secondary" onClick={restoreAll}>
                  Restore to inbox
                </button>
              )}
            </div>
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
                onDecide={decide}
                onSource={setSourceOf}
                last={last}
                onUndo={undo}
              />
            )}
            {/* Skipping the last idea leaves no shortlist; its Undo stays. */}
            {!(shortlist && shortGroup) && last && (
              <p className="mb-8 flex items-center gap-1 text-[15px] text-muted" aria-live="polite">
                <span>
                  {last.d === "skip" ? "Skipped" : last.d === "star" ? "Starred" : "Star removed from"} {last.title}.
                </span>
                <button className="h-11 rounded-[10px] px-2 font-extrabold text-ink hover:bg-shelf" onClick={undo}>
                  Undo
                </button>
              </p>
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
            {filed && (
              <p className="mt-4 font-bold" role="status">
                Filed {filed.pages} page{filed.pages === 1 ? "" : "s"} into {filed.sets} study set{filed.sets === 1 ? "" : "s"}.
              </p>
            )}
            {(strong.length > 0 || unsure.length > 0) && !bulk && (
              <section className="mt-5 rounded-[16px] bg-shelf p-4" data-testid="triage">
                {filing ? (
                  <div aria-live="polite">
                    <p className="font-extrabold">
                      Filing {filing.i} of {filing.n}: {filing.title}
                    </p>
                    <div className="mt-3">
                      <ProgressBar value={(filing.i - 1) / filing.n} label="Filing study sets" />
                    </div>
                  </div>
                ) : (
                  <>
                    {strong.length > 0 && (
                      <>
                        <p className="font-extrabold">
                          {strong.length} study set{strong.length === 1 ? "" : "s"} named by {strong.length === 1 ? "its" : "their"} source
                        </p>
                        <p className="mt-1 text-[15px] text-muted">{titleList(strong)}</p>
                        <button
                          className={`btn btn-block mt-3 ${shortlist && shortGroup ? "btn-secondary" : ""}`}
                          onClick={() => plusFirst("file_sets", () => void fileGroups(strong))}
                        >
                          File {strong.length === 1 ? "this suggested set" : `${strong.length} suggested sets`}
                        </button>
                      </>
                    )}
                    {unsure.length > 0 && (
                      <>
                        <p className={`font-extrabold ${strong.length ? "mt-5" : ""}`}>
                          {unsure.length} need{unsure.length === 1 ? "s" : ""} a look
                        </p>
                        <p className="mt-1 text-[15px] text-muted">{titleList(unsure)}</p>
                        <button className="btn btn-secondary btn-block mt-3" onClick={() => saveLater(unsure)}>
                          {unsure.length === 1 ? "Save it for later" : `Save all ${unsure.length} for later`}
                        </button>
                      </>
                    )}
                  </>
                )}
              </section>
            )}
            {todo.length >= 2 && !filing && (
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
                  <button className={`btn btn-block ${(shortlist && shortGroup) || strong.length ? "btn-secondary" : ""}`} onClick={() => plusFirst("create_all", () => void createAll())}>
                    Create all {todo.length} study sets
                  </button>
                )}
              </section>
            )}
            <div className="mt-6 grid grid-cols-1 gap-5">
              {visible.map((g) => {
                const match = matchingProject(pageSets(lib.projects), g.title.trim(), g.author, namedGroup(g));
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
                    {(() => {
                      const t = triage.get(g.key);
                      return t?.strength === "uncertain" ? (
                        <p className="mt-1 text-[15px] text-muted" data-testid="needs-look">
                          {REASON_COPY[t.reason]}
                        </p>
                      ) : null;
                    })()}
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
                        <button className={`btn btn-block ${shortlist && shortGroup ? "btn-secondary" : ""}`} onClick={() => plusFirst("create_project", () => setCreating({ g, starred: starredIn(g), since: resetEpoch() }))} disabled={!g.title.trim()}>
                          Create study set
                        </button>
                      )}
                      {pageSets(lib.projects).length > 0 ? (
                        <select
                          className="input !h-[52px] !py-0 font-bold"
                          aria-label="Add to an existing study set"
                          value=""
                          onChange={(e) => {
                            const p = pageSets(lib.projects).find((x) => x.id === e.target.value);
                            if (p) void addToExisting(g, p);
                          }}
                        >
                          <option value="">Add to a study set</option>
                          {pageSets(lib.projects).map((p) => (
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
                    {triage.get(g.key)?.strength === "uncertain" && (
                      <button className="-ml-2 mt-2 h-11 rounded-[10px] px-2 text-[15px] font-extrabold text-muted hover:bg-paper" onClick={() => saveLater([g])}>
                        Save for later
                      </button>
                    )}
                  </section>
                );
              })}
            </div>
            {saved.length > 0 && (
              <section className="mt-10 rounded-[16px] bg-shelf p-4" data-testid="saved-for-later">
                <h3 className="text-[18px] font-extrabold">Saved for Later</h3>
                <p className="mt-1 text-[15px] text-muted">
                  {saved.length} page{saved.length === 1 ? "" : "s"} waiting outside the inbox.
                </p>
                <button className="btn btn-secondary btn-sm mt-3" onClick={restoreAll}>
                  Restore to inbox
                </button>
              </section>
            )}
          </>
        )}
      </Page>


      <Sheet open={!!sourceOf} onClose={() => setSourceOf(null)} label="Source page">
        {sourceOf &&
          (() => {
            const pg = byId.get(sourceOf.pageId);
            return (
              <>
                <h3 className="pr-8 text-[20px] font-black">{pg?.sourceName ?? shortGroup?.title ?? "Source page"}</h3>
                {pg?.image && <SourceThumb imageKey={pg.image} pageNumber={pg.pageNumber} className="mt-4" />}
                <div className="mt-4 rounded-[14px] bg-shelf p-5">
                  <p className="serif text-[18px] leading-relaxed whitespace-pre-line">{pg?.text ?? sourceOf.source}</p>
                </div>
              </>
            );
          })()}
      </Sheet>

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

      {paywall && <SalePaywall from={paywall} onClose={closePaywall} onFree={paywallFree} />}

      {creating && (
        <CreateFlow
          group={creating.g}
          starred={creating.starred}
          byId={byId}
          lib={lib}
          onClose={() => setCreating(null)}
          onUpdate={saveStored(creating.since)}
          onCreate={async (c) => {
            const { g, since } = creating;
            setSaveError(false);
            const r = await fileInto(g, c.starter, c.result, { projectId: c.projectId }, since, { quotes: c.quotes, focus: c.focus, quotesAsked: c.quotesAsked, after: c.after });
            setCreating(null);
            if (!r || r === "stopped" || r === "failed") return;
            // Straight into the first drill (spec 17.2); the set's screen comes after.
            const first = currentLesson(projectLessons(r.lib, c.projectId));
            router.push(first ? `/app/learn/${first.id}` : `/app/p/${c.projectId}`);
          }}
        />
      )}
    </>
  );
}

function CreateFlow({
  group,
  starred,
  byId,
  lib,
  onClose,
  onCreate,
  onUpdate,
}: {
  group: Group;
  starred: Set<string>;
  byId: Map<string, LibPage>;
  lib: Library;
  onClose: () => void;
  /** The built set (from its starter bite): the page files it against what is stored. */
  onCreate: (c: { projectId: string; starter: string[]; result: BuildResult; quotes: QuoteDraft[]; focus: Project["focus"]; quotesAsked: boolean; after?: (l: Library) => Library }) => void;
  /** A change made against what every tab has stored (spec 23). */
  onUpdate: (fn: (l: Library) => Library) => Promise<Library | null>;
}) {
  const [step, setStep] = useState<"focus" | "building" | "quotes">(group.type === "book" ? "focus" : "building");
  const [focus, setFocus] = useState<Project["focus"] | null>(null);
  const [build, setBuild] = useState<(BuildResult & { starter: string[] }) | null>(null);
  const [wantQuotes, setWantQuotes] = useState<boolean | null>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const title = group.title.trim();

  const finish = (b: BuildResult & { starter: string[] }, quotes: QuoteDraft[], asked: boolean, yes: boolean, f: Project["focus"]) => {
    const { starter, ...result } = b;
    onCreate({
      projectId: newId(),
      starter,
      result,
      quotes: yes ? quotes : [],
      // "No, just the ideas" overrides "Ideas and exact quotes", so later bites add no Quotes lesson either.
      focus: asked && !yes ? "ideas" : f,
      quotesAsked: asked,
      after: asked ? (l) => logEvent(l, "quotes_answer", { yes, count: yes ? quotes.length : 0 }) : undefined,
    });
  };

  const choose = async (f: Project["focus"]) => {
    setFocus(f);
    setStep("building");
    const ready = pagesReady(byId, onUpdate);
    const { ids: starter, result } = await buildStarter(
      group.pageIds,
      starred,
      async (ids) => buildLessons({ title, author: group.author || undefined, type: group.type }, toBuildPages(await ready(ids)), lib.profile),
      STARTER_PAGES,
      asideIn(group.pageIds, byId, group.type),
    );
    const built = { ...result, starter };
    setBuild(built);
    // The quotes question is only for books, or when there are verbatim excerpts (spec 8.4).
    const askQuotes = group.type === "book" || starter.some((id) => byId.get(id)?.verbatim);
    if (askQuotes && result.quotes.length > 0) {
      setWantQuotes(f === "ideas+quotes" ? true : null);
      setTicked(new Set(result.quotes.map((_, i) => i)));
      setStep("quotes");
    } else {
      finish(built, [], false, false, f);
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

/**
 * Sort's paywall, shown only while Plus is for sale (spec 24). Once it is not, it closes itself and the
 * action it stood in front of goes on (`onFree`); closed by the learner, nothing happens.
 */
function SalePaywall({ from, onClose, onFree }: { from: string; onClose: () => void; onFree: () => void }) {
  const forSale = usePlusForSale();
  useEffect(() => {
    if (forSale === false) onFree();
  }, [forSale, onFree]);
  return (
    <div className="anim-fade fixed inset-0 z-50 overflow-y-auto bg-paper" role="dialog" aria-modal="true" aria-label="OpenStudy Plus">
      <Page>{forSale ? <Paywall from={from} returnTo="/app/sort" onClose={onClose} /> : <Loading />}</Page>
    </div>
  );
}
