// Library-level operations: creation, sample data, applying builds, merge import, events.
import type { BuildResult, QuoteDraft } from "./builder";
import { categorize } from "./categories";
import { defDraft, WORDS_PER_LESSON, wordEntries, wordLessonTitle } from "./classbuilder";
import { cleanEvent, isIsoTime } from "./pilot";
import { keepLongest, shiftDay, streakDays, streakOf } from "./streak";
import { newSrs } from "./srs";
import { normalizeForDedupe } from "./text";
import {
  PROJECT_COLORS,
  type Bringing,
  type Card,
  type IdeaChoice,
  type LaterHold,
  type LibEvent,
  type Lesson,
  type Library,
  type Page,
  type Project,
  type PilotEvent,
  type PilotRun,
  type ProjectColor,
  type ProofAttempt,
  type Exposure,
  type Unbuilt,
  type WebImport,
} from "./types";
import { addDays, localDay, newId } from "./util";

export function emptyLibrary(): Library {
  return {
    version: 1,
    profile: { onboarded: false, bringing: ["books"], goals: ["ideas"], practice: ["tap"], dailyGoalXP: 20 },
    stats: { xp: 0, streak: 0, longestStreak: 0, freezes: 0, dayXP: {} },
    projects: [],
    pages: [],
    lessons: [],
    cards: [],
    events: [],
  };
}

type RawCard = Omit<Card, "srs"> & { srs?: Card["srs"] };
export type RawLibrary = Partial<Omit<Library, "cards">> & { cards?: RawCard[] };

/** Fill defaults and initialize missing SRS (sample cards ship without srs). */
/** v1 clients stored a single string; v2 stores a list (spec 8.1). */
export function normalizeBringing(v: unknown): Bringing[] {
  const ok: Bringing[] = ["books", "class", "anything"];
  if (Array.isArray(v)) {
    const out = v.filter((x): x is Bringing => ok.includes(x as Bringing));
    return out.length ? out : ["books"];
  }
  if (typeof v === "string") return ok.includes(v as Bringing) ? [v as Bringing] : ["books"];
  return ["books"];
}

export function normalizeLibrary(raw: RawLibrary, now: Date = new Date()): Library {
  const base = emptyLibrary();
  const rawProfile = (raw.profile ?? {}) as Partial<Library["profile"]> & { bringing?: unknown };
  const pages = raw.pages ?? [];
  const byProject = new Map<string, Page[]>();
  for (const pg of pages) if (pg.projectId) byProject.set(pg.projectId, [...(byProject.get(pg.projectId) ?? []), pg]);
  return {
    version: 1,
    profile: { ...base.profile, ...rawProfile, bringing: normalizeBringing(rawProfile.bringing) },
    stats: { ...base.stats, ...(raw.stats ?? {}), dayXP: { ...(raw.stats?.dayXP ?? {}) } },
    // Projects made before categories existed get one from their pages (spec 9.1).
    projects: (raw.projects ?? []).map((p) => {
      const type = p.type ?? "book";
      return { ...p, type, category: p.category?.trim() || categorize({ title: p.title, type, pages: byProject.get(p.id) ?? [] }) };
    }),
    pages,
    lessons: raw.lessons ?? [],
    cards: (raw.cards ?? []).map((c) => ({ ...c, srs: c.srs ?? newSrs(now) })),
    events: raw.events ?? [],
    ...normalizeWebStudy((raw as { webStudy?: unknown }).webStudy),
  };
}

/** Keeps valid device-only import records (spec 21); anything malformed is dropped. */
function normalizeWebStudy(raw: unknown): { webStudy?: Library["webStudy"] } {
  if (!raw || typeof raw !== "object") return {};
  const src = (raw as { imports?: unknown }).imports;
  const resetId = (raw as { resetId?: unknown }).resetId;
  const imports: Record<string, WebImport> = {};
  if (src && typeof src === "object")
    for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
      const r = v as { pageIds?: unknown; at?: unknown; partial?: unknown } | null;
      if (r && Array.isArray(r.pageIds) && r.pageIds.every((x) => typeof x === "string") && typeof r.at === "string")
        imports[k] = { pageIds: r.pageIds as string[], at: r.at, ...(r.partial === true ? { partial: true as const } : {}) };
    }
  const r = raw as Record<string, unknown>;
  const choices = keep<IdeaChoice>(r.choices, (v) => (v.d === "star" || v.d === "skip") && typeof v.at === "string" ? { d: v.d, at: v.at } : null);
  const later = keep<LaterHold>(r.later, (v) => (typeof v.at === "string" ? { at: v.at } : null));
  const unbuilt = keep<Unbuilt>(r.unbuilt, (v) => (typeof v.projectId === "string" && typeof v.at === "string" ? { projectId: v.projectId, at: v.at } : null));
  const activityRaw = keep<number>(r.activity, () => null, (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  const activity = activityRaw && Object.fromEntries(Object.entries(activityRaw).filter(([k]) => /^\d{4}-\d{2}-\d{2}(\|[A-Za-z0-9_-]{1,40})?$/.test(k)));
  const pilotRuns = keep<PilotRun>(r.pilotRuns, (v) => (isIsoTime(v.startedAt) ? { startedAt: v.startedAt } : null));
  const pilot = keep<PilotEvent>(r.pilot, cleanEvent);
  const proofs = keep<ProofAttempt>(r.proofs, cleanProof);
  const exposures = keep<Exposure>(r.exposures, (v) => (isIsoTime(v.at) && isLocalDay(v.day) ? { at: v.at, day: v.day } : null));
  const streakRaw = keep<1>(r.streakDays, () => null, (v): v is 1 => v === 1);
  const streakDays = streakRaw && Object.fromEntries(Object.entries(streakRaw).filter(([k]) => isLocalDay(k)));
  return {
    webStudy: {
      schema: 1,
      imports,
      ...(typeof resetId === "string" ? { resetId } : {}),
      ...(choices ? { choices } : {}),
      ...(later ? { later } : {}),
      ...(unbuilt ? { unbuilt } : {}),
      ...(activity && Object.keys(activity).length ? { activity } : {}),
      ...(pilotRuns ? { pilotRuns } : {}),
      ...(pilot ? { pilot } : {}),
      ...(proofs ? { proofs } : {}),
      ...(exposures ? { exposures } : {}),
      ...(streakDays && Object.keys(streakDays).length ? { streakDays } : {}),
    },
  };
}

/** A real calendar date written YYYY-MM-DD ("2026-04-31" is not one). */
function isLocalDay(d: unknown): d is string {
  if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  // "2026-13-01" is an invalid date: checked before toISOString, which would throw on it.
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
}

/** A stored proof attempt (spec 26), or null when malformed. */
function cleanProof(v: Record<string, unknown>): ProofAttempt | null {
  const str = (x: unknown): x is string => typeof x === "string" && x.length > 0;
  if (!str(v.card) || !str(v.session) || !isIsoTime(v.at) || !isLocalDay(v.day)) return null;
  if (v.mode !== "recall" && v.mode !== "apply" && v.mode !== "connect") return null;
  if (v.verdict !== "correct" && v.verdict !== "close" && v.verdict !== "wrong") return null;
  if (typeof v.assisted !== "boolean") return null;
  if (v.dueAt !== undefined && !isIsoTime(v.dueAt)) return null;
  if (v.variant !== undefined && !str(v.variant)) return null;
  if (v.began !== undefined && !isIsoTime(v.began)) return null;
  if (v.chosen !== undefined && v.chosen !== true) return null;
  return {
    card: v.card,
    mode: v.mode,
    ...(v.variant !== undefined ? { variant: v.variant as string } : {}),
    session: v.session,
    at: v.at as string,
    day: v.day,
    ...(v.dueAt !== undefined ? { dueAt: v.dueAt as string } : {}),
    ...(v.began !== undefined ? { began: v.began as string } : {}),
    ...(v.chosen ? { chosen: true as const } : {}),
    assisted: v.assisted,
    verdict: v.verdict,
  };
}

/** The valid entries of a stored keyed map (spec 23), or undefined when there are none. */
function keep<T>(
  src: unknown,
  read: (v: Record<string, unknown>) => T | null,
  isPlain?: (v: unknown) => v is T,
): Record<string, T> | undefined {
  if (!src || typeof src !== "object" || Array.isArray(src)) return undefined;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
    // Defined, not assigned, so an id such as "__proto__" is kept like any other.
    if (isPlain) {
      if (isPlain(v)) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
      continue;
    }
    const r = v && typeof v === "object" ? read(v as Record<string, unknown>) : null;
    if (r !== null) Object.defineProperty(out, k, { value: r, enumerable: true, writable: true, configurable: true });
  }
  return Object.keys(out).length ? out : undefined;
}

export function nextColor(lib: Library): ProjectColor {
  return PROJECT_COLORS[lib.projects.length % PROJECT_COLORS.length];
}

export function logEvent(lib: Library, name: string, props?: LibEvent["props"], now: Date = new Date()): Library {
  return { ...lib, events: [...lib.events, { t: now.toISOString(), name, ...(props ? { props } : {}) }] };
}

/** Add the sample projects (ids are fixed, so adding twice is a no-op). */
export const SAMPLE_CLASS_ID = "smpbio101";

/**
 * The sample books changed in December 2026, and the file kept its ids. In a library the new ones get ids of
 * their own, so whoever has the earlier books keeps them with their progress, on every device.
 */
function renewed<T extends { id: string }>(x: T): T {
  const ids = x as { id: string; projectId?: string; lessonId?: string; pageId?: string };
  if ((ids.projectId ?? ids.id) === SAMPLE_CLASS_ID) return x;
  const out = { ...ids };
  for (const k of ["id", "projectId", "lessonId", "pageId"] as const) if (out[k]) out[k] = `${out[k]}-2`;
  return out as unknown as T;
}

export function addSample(lib: Library, sample: RawLibrary, now: Date = new Date()): Library {
  const file = normalizeLibrary(sample, now);
  const s: Library = { ...file, projects: file.projects.map(renewed), pages: file.pages.map(renewed), lessons: file.lessons.map(renewed), cards: file.cards.map(renewed) };
  // The sample class gets an exam 10 days out so the plan and practice test are visible (spec 8.7).
  const goal = localDay(addDays(now, 10));
  s.projects = s.projects
    .filter((p) => !lib.projects.some((x) => x.id === p.id))
    .map((p) => (p.id === SAMPLE_CLASS_ID ? { ...p, goalDate: goal } : p));
  const keep = new Set(s.projects.map((p) => p.id));
  const incoming: Library = {
    ...s,
    pages: s.pages.filter((x) => x.projectId && keep.has(x.projectId)),
    lessons: s.lessons.filter((x) => keep.has(x.projectId)),
    cards: s.cards.filter((x) => keep.has(x.projectId)),
  };
  return mergeLibrary(lib, incoming);
}

/** Merge another library into this one by id (import). Existing records are replaced by incoming ones. */
export function mergeLibrary(lib: Library, incoming: Library): Library {
  const merge = <T extends { id: string }>(a: T[], b: T[]): T[] => {
    const m = new Map(a.map((x) => [x.id, x]));
    for (const x of b) m.set(x.id, { ...m.get(x.id), ...x });
    return [...m.values()];
  };
  const eventKey = (e: LibEvent) => e.t + e.name;
  const seenEvents = new Set(lib.events.map(eventKey));
  const dayXP = { ...lib.stats.dayXP };
  for (const [d, x] of Object.entries(incoming.stats.dayXP ?? {})) dayXP[d] = Math.max(dayXP[d] ?? 0, x);
  const later = (a?: string, b?: string) => (!a ? b : !b ? a : a > b ? a : b);
  // The merged days can make a longer streak than either side had: it is kept too (spec 27).
  return keepLongest({
    ...lib,
    profile: lib.profile.onboarded ? lib.profile : { ...incoming.profile },
    stats: {
      xp: Math.max(lib.stats.xp, incoming.stats.xp),
      streak: later(lib.stats.lastActiveDay, incoming.stats.lastActiveDay) === lib.stats.lastActiveDay ? lib.stats.streak : incoming.stats.streak,
      // The longest streak either side has shown is kept, even when a merged-in day moves a free repair (spec 27).
      longestStreak: Math.max(streakOf(lib).longest, streakOf(incoming).longest),
      lastActiveDay: later(lib.stats.lastActiveDay, incoming.stats.lastActiveDay),
      freezes: Math.max(lib.stats.freezes, incoming.stats.freezes),
      dayXP,
      ...(lib.stats.recentXP ? { recentXP: lib.stats.recentXP } : {}),
    },
    projects: merge(lib.projects, incoming.projects),
    pages: merge(lib.pages, incoming.pages),
    lessons: merge(lib.lessons, incoming.lessons),
    cards: merge(lib.cards, incoming.cards),
    events: [...lib.events, ...incoming.events.filter((e) => !seenEvents.has(eventKey(e)))].sort((a, b) => a.t.localeCompare(b.t)),
    // A backup's waiting pages (spec 23) still wait; nothing else of a backup's web state is taken.
    ...(incoming.webStudy?.unbuilt && Object.keys(incoming.webStudy.unbuilt).length
      ? { webStudy: { ...(lib.webStudy ?? {}), schema: 1 as const, unbuilt: { ...(lib.webStudy?.unbuilt ?? {}), ...incoming.webStudy.unbuilt } } }
      : {}),
  });
}

/** Export form: strips local image keys (not portable). */
export function exportLibrary(lib: Library): Library {
  // Device-only web state (spec 21) stays on the device, except the pages a set is still waiting to
  // build (spec 23): without them a restored set could never reach those pages.
  const { webStudy: local, ...portable } = lib;
  const unbuilt = local?.unbuilt;
  // The XP gain ids only keep two tabs in step (spec 27); a backup has the totals.
  const { recentXP: _gains, ...stats } = lib.stats;
  void _gains;
  return {
    ...portable,
    stats,
    ...(unbuilt && Object.keys(unbuilt).length ? { webStudy: { schema: 1 as const, unbuilt } } : {}),
    pages: lib.pages.map((p) => {
      const copy = { ...p };
      delete copy.image;
      return copy;
    }),
  };
}

export type CreatedLessons = { lessons: Lesson[]; cards: Card[] };

/**
 * Turn a build result into lessons and cards for a project. The Quotes lesson (if any quotes were
 * kept) sits right after the first theme lesson.
 */
export function materialize(
  projectId: string,
  result: BuildResult,
  quotes: QuoteDraft[],
  opts: { now?: Date; startOrder?: number; existingQuotesLessonId?: string; existingStatements?: Set<string> } = {},
): CreatedLessons {
  const now = opts.now ?? new Date();
  const lessons: Lesson[] = [];
  const cards: Card[] = [];
  const seen = opts.existingStatements ?? new Set<string>();
  let order = opts.startOrder ?? 0;
  let quotesLessonId = opts.existingQuotesLessonId;
  const addQuotesLesson = () => {
    if (quotesLessonId || !quotes.length) return;
    quotesLessonId = newId();
    lessons.push({ id: quotesLessonId, projectId, title: "Quotes", summary: "The lines worth knowing word for word.", kind: "quotes", order: order++, level: 0, sessions: 0 });
  };
  result.lessons.forEach((l, i) => {
    const lessonId = newId();
    const lessonCards: Card[] = [];
    for (const c of l.cards) {
      const key = normalizeForDedupe(c.statement);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      lessonCards.push({
        id: newId(),
        lessonId,
        projectId,
        pageId: c.pageId,
        kind: "fact",
        statement: c.statement,
        cloze: c.cloze,
        question: c.question,
        answer: c.answer,
        distractors: c.distractors,
        falseStatement: c.falseStatement,
        ...(c.term ? { term: c.term, definition: c.definition } : {}),
        ...(c.concept ? { concept: c.concept } : {}),
        srs: newSrs(now),
      });
    }
    for (const pic of l.pictures ?? []) {
      const key = "p:" + pic.pageId;
      if (seen.has(key)) continue;
      seen.add(key);
      lessonCards.push({ id: newId(), lessonId, projectId, pageId: pic.pageId, kind: "picture", statement: pic.statement, question: pic.question, srs: newSrs(now) });
    }
    if (!lessonCards.length) return;
    lessons.push({ id: lessonId, projectId, title: l.title, summary: l.summary, kind: "theme", order: order++, level: 0, sessions: 0 });
    cards.push(...lessonCards);
    if (i === 0) addQuotesLesson();
  });
  addQuotesLesson();
  if (quotesLessonId) {
    const qseen = new Set<string>();
    for (const q of quotes) {
      const key = "q:" + normalizeForDedupe(q.text);
      if (seen.has(key) || qseen.has(key)) continue;
      qseen.add(key);
      seen.add(key);
      cards.push({ id: newId(), lessonId: quotesLessonId, projectId, pageId: q.pageId, kind: "quote", statement: q.text, attribution: q.attribution, srs: newSrs(now) });
    }
  }
  return { lessons, cards };
}

export function createProject(
  lib: Library,
  p: { title: string; author?: string; focus: Project["focus"]; quotesAsked: boolean; type?: Project["type"]; goalDate?: string; category?: string },
  pageIds: string[],
  built: CreatedLessons & { projectId: string },
  now: Date = new Date(),
): Library {
  const project: Project = {
    id: built.projectId,
    title: p.title.trim() || "Untitled",
    author: p.author?.trim() || undefined,
    color: nextColor(lib),
    createdAt: now.toISOString(),
    focus: p.focus,
    quotesAsked: p.quotesAsked,
    type: p.type ?? "book",
    goalDate: p.goalDate,
    category:
      p.category?.trim() ||
      categorize({ title: p.title, type: p.type, pages: lib.pages.filter((pg) => pageIds.includes(pg.id)) }),
  };
  const ids = new Set(pageIds);
  return {
    ...lib,
    projects: [...lib.projects, project],
    pages: lib.pages.map((pg) => (ids.has(pg.id) ? { ...pg, projectId: project.id } : pg)),
    lessons: [...lib.lessons, ...built.lessons],
    cards: [...lib.cards, ...built.cards],
  };
}

/** Add more pages to an existing project: new lessons go after the current ones. */
export function extendProject(lib: Library, projectId: string, pageIds: string[], result: BuildResult, quotes: QuoteDraft[], now: Date = new Date()): Library {
  const lessons = lib.lessons.filter((l) => l.projectId === projectId);
  const startOrder = lessons.reduce((m, l) => Math.max(m, l.order + 1), 0);
  const existingQuotes = lessons.find((l) => l.kind === "quotes");
  const existing = new Set(
    lib.cards
      .filter((c) => c.projectId === projectId)
      .map((c) => (c.kind === "picture" ? "p:" + c.pageId : (c.kind === "quote" ? "q:" : "") + normalizeForDedupe(c.statement))),
  );
  const titles = new Set(lessons.map((l) => l.title.toLowerCase()));
  const renamed: BuildResult = {
    ...result,
    lessons: result.lessons.map((l) => {
      let t = l.title;
      for (let i = 2; titles.has(t.toLowerCase()); i++) t = `${l.title} ${i}`;
      titles.add(t.toLowerCase());
      return { ...l, title: t };
    }),
  };
  const built = materialize(projectId, renamed, existingQuotes || quotes.length ? quotes : [], {
    now,
    startOrder,
    existingQuotesLessonId: existingQuotes?.id,
    existingStatements: existing,
  });
  const ids = new Set(pageIds);
  return {
    ...lib,
    pages: lib.pages.map((pg) => (ids.has(pg.id) ? { ...pg, projectId } : pg)),
    lessons: [...lib.lessons, ...built.lessons],
    cards: [...lib.cards, ...built.cards],
  };
}

export function projectLessons(lib: Library, projectId: string): Lesson[] {
  return lib.lessons.filter((l) => l.projectId === projectId).sort((a, b) => a.order - b.order);
}

/** All lessons can be started in any order. */
export function unlockedIds(lessons: Lesson[]): Set<string> {
  return new Set(lessons.map((l) => l.id));
}

/**
 * The topics with something left to ask: a written theme (spec 54) whose every question was turned down is
 * there to read, not to drill. Topics the app built stay as they are.
 */
export function openTopics(lib: Pick<Library, "cards">, lessons: Lesson[]): Lesson[] {
  if (!lessons.some((l) => l.by)) return lessons;
  const live = new Set(lib.cards.filter((c) => !c.bad).map((c) => c.lessonId));
  return lessons.filter((l) => !l.by || live.has(l.id));
}

/** Next up: first new theme, then any new lesson, then the lowest level. */
export function currentLesson(lessons: Lesson[]): Lesson | undefined {
  return lessons.find((l) => l.level === 0 && l.kind === "theme") ?? lessons.find((l) => l.level === 0) ?? lessons.slice().sort((a, b) => a.level - b.level || a.order - b.order)[0];
}

/** "Continue" target: next unfinished lesson of the most recently studied (or created) project. */
export function continueTarget(lib: Library): { project: Project; lesson: Lesson } | null {
  if (!lib.projects.length) return null;
  const lastStart = [...lib.events].reverse().find((e) => e.name === "session_start" && e.props?.projectId);
  const recent =
    lib.projects.find((p) => p.id === lastStart?.props?.projectId) ??
    lib.projects.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const order = [recent, ...lib.projects.filter((p) => p.id !== recent.id)];
  for (const p of order) {
    const lesson = currentLesson(openTopics(lib, projectLessons(lib, p.id)));
    if (lesson) return { project: p, lesson };
  }
  return null;
}

export function weekStats(lib: Library, now: Date = new Date()) {
  // Days active are streak days (spec 27): a drill finished that day, whatever XP it earned.
  const weekStart = shiftDay(localDay(now), -6);
  const days = new Set(streakDays(lib, now).filter((d) => d >= weekStart));
  const since = new Date(now.getTime() - 7 * 86400000).toISOString();
  const done = lib.events.filter((e) => (e.name === "session_done" || e.name === "review_done") && e.t >= since);
  const accs = done.map((e) => e.props?.accuracy).filter((x): x is number => typeof x === "number");
  // A question the learner turned down is never due (spec 54).
  const due = lib.cards.filter((c) => !c.bad && c.srs.state !== "new" && new Date(c.srs.due) <= now).length;
  return {
    daysActive: days.size,
    sessions: done.length,
    accuracy: accs.length ? accs.reduce((a, b) => a + b, 0) / accs.length : null,
    due,
  };
}

export function inboxPages(lib: Library): Page[] {
  return lib.pages.filter((p) => p.projectId === null);
}

// ---------- words to define (spec 10.2) ----------

/** Word-list entries in a project that have no definition (and so no card) yet. */
export function wordsToDefine(lib: Library, projectId: string): { term: string; pageId: string }[] {
  const pages = lib.pages.filter((p) => p.projectId === projectId && p.words?.length);
  const carded = new Set(lib.cards.filter((c) => c.projectId === projectId && c.term).map((c) => c.term!.toLowerCase()));
  const defined = new Set(wordEntries(pages).filter((w) => w.definition).map((w) => w.term.toLowerCase()));
  return wordEntries(pages)
    .filter((w) => !w.definition && !defined.has(w.term.toLowerCase()) && !carded.has(w.term.toLowerCase()))
    .map((w) => ({ term: w.term, pageId: w.pageId }));
}

/** Save a definition on the page entry and add its card to the last word lesson (a new one when that is full). */
export function defineWord(lib: Library, projectId: string, pageId: string, term: string, definition: string, now: Date = new Date()): Library {
  const def = definition.trim();
  if (!def) return lib;
  const key = term.toLowerCase();
  const pages = lib.pages.map((p) =>
    p.id === pageId && p.words ? { ...p, words: p.words.map((w) => (w.term.toLowerCase() === key ? { ...w, definition: def } : w)) } : p,
  );
  const wordPageIds = new Set(pages.filter((p) => p.projectId === projectId && p.words?.length).map((p) => p.id));
  const lessons = lib.lessons.filter((l) => l.projectId === projectId).sort((a, b) => a.order - b.order);
  const isWordLesson = (l: Lesson) => lib.cards.some((c) => c.lessonId === l.id && c.term && c.pageId && wordPageIds.has(c.pageId));
  const last = [...lessons].reverse().find(isWordLesson);
  const terms = lib.cards.filter((c) => c.projectId === projectId && c.term).map((c) => c.term!);
  const draft = defDraft({ term, definition: def }, pageId, terms);
  let target = last && lib.cards.filter((c) => c.lessonId === last.id).length < WORDS_PER_LESSON ? last : undefined;
  const newLessons: Lesson[] = [];
  if (!target) {
    target = {
      id: newId(),
      projectId,
      title: wordLessonTitle(term, term),
      summary: "1 word from your list.",
      kind: "theme",
      order: lessons.reduce((m, l) => Math.max(m, l.order + 1), 0),
      level: 0,
      sessions: 0,
    };
    newLessons.push(target);
  }
  const card: Card = {
    id: newId(),
    lessonId: target.id,
    projectId,
    pageId,
    kind: "fact",
    statement: draft.statement,
    cloze: draft.cloze,
    question: draft.question,
    answer: draft.answer,
    distractors: draft.distractors,
    falseStatement: draft.falseStatement,
    term: draft.term,
    definition: draft.definition,
    srs: newSrs(now),
  };
  const lessonId = target.id;
  const lessonCards = [...lib.cards.filter((c) => c.lessonId === lessonId), card];
  const firstTerm = lessonCards[0].term ?? term;
  const relabel = (l: Lesson) =>
    l.id === lessonId ? { ...l, title: wordLessonTitle(firstTerm, term), summary: `${lessonCards.length} word${lessonCards.length === 1 ? "" : "s"} from your list.` } : l;
  return {
    ...lib,
    pages,
    lessons: [...lib.lessons, ...newLessons].map(relabel),
    cards: [...lib.cards, card],
  };
}

/**
 * "What do you want to focus on?" (spec 13.5): focused theme lessons move to the front of the path,
 * the Quotes lesson stays right after the first theme lesson. An empty list means everything.
 */
export function setFocus(lib: Library, projectId: string, lessonIds: string[], now: Date = new Date()): Library {
  const lessons = projectLessons(lib, projectId);
  const themes = lessons.filter((l) => l.kind === "theme");
  const picked = new Set(lessonIds.filter((id) => themes.some((l) => l.id === id)));
  const ordered = [...themes.filter((l) => picked.has(l.id)), ...themes.filter((l) => !picked.has(l.id))];
  const quotes = lessons.find((l) => l.kind === "quotes");
  if (quotes) ordered.splice(Math.min(1, ordered.length), 0, quotes);
  const order = new Map(ordered.map((l, i) => [l.id, i]));
  const next: Library = {
    ...lib,
    projects: lib.projects.map((p) => (p.id === projectId ? { ...p, focusLessons: ordered.filter((l) => picked.has(l.id)).map((l) => l.id), focusAsked: true } : p)),
    lessons: lib.lessons.map((l) => (order.has(l.id) ? { ...l, order: order.get(l.id)! } : l)),
  };
  return logEvent(next, "focus_set", { offered: themes.length, chosen: picked.size, projectId }, now);
}
