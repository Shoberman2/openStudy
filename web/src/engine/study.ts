// Lessons an assistant or the device's own model writes from the learner's pages (spec 54). A writer
// sends a row (themes, connections, things to look up, or an answer given in a chat); every device
// applies it to its library the same way, once, with ids that come from the row, so two devices that
// both apply it end up with the same records. Pure, and the same on the iPhone (Engine/Study54.swift);
// shared/fixtures/study-cases.json pins both.
import { logEvent, projectLessons } from "./library";
import { newSrs, review } from "./srs";
import { normalizeAnswer, tokens } from "./text";
import type { Card, Grade, IdeaLink, Lesson, Library, LinkKind, MoreItem, Project, StudyForm, Writer } from "./types";
import { stamp } from "./util";

export type QuestionDraft = {
  form: StudyForm;
  concept?: string;
  question: string;
  answer: string;
  /** Three wrong answers; none for an open question. */
  wrong?: string[];
  why?: string;
  hint?: string;
  points?: string[];
  pageId?: string;
};
export type MoreDraft = { title: string; text: string; url: string; source: string };
export type ThemeDraft = {
  /** An existing written theme to add to, instead of making a new one. */
  addTo?: string;
  title: string;
  idea: string;
  teach: string;
  quote?: { text: string; pageId?: string };
  pageIds?: string[];
  questions: QuestionDraft[];
  more?: MoreDraft[];
};
export type LessonsBody = {
  setId: string;
  /** Every page the writer read, used or not. */
  pageIds: string[];
  about?: { text: string; sources?: { title: string; url: string }[] };
  themes: ThemeDraft[];
};
export type LinkDraft = { from: string; to: string; how: string; kind?: LinkKind; question?: QuestionDraft };
export type LinksBody = { links: LinkDraft[] };
export type MoreBody = { lessonId: string; items: MoreDraft[]; questions?: QuestionDraft[] };
export type AnswerBody = { cardId: string; grade: Grade };

export type StudyRow = { id: string; created_at: string } & (
  | { kind: "lessons"; body: LessonsBody; by?: Writer }
  | { kind: "links"; body: LinksBody }
  | { kind: "more"; body: MoreBody }
  | { kind: "answer"; body: AnswerBody }
);

/** At most this many looked-up items stay on one theme. */
export const MORE_MAX = 8;

/** The ids a row's records start with: the same on every device. */
export const rowBase = (rowId: string) => `st${rowId.replace(/[^A-Za-z0-9]/g, "").slice(0, 12)}`;

const tidy = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
/** Paragraphs stay; spaces inside them are tidied. */
const tidyLong = (s: string | undefined) =>
  (s ?? "")
    .split(/\n{2,}/)
    .map(tidy)
    .filter(Boolean)
    .join("\n\n");

/** A written question a session can use: never one the learner turned down. */
export const isWritten = (c: Card): boolean => !!c.by && c.kind === "fact" && !!c.question && !!c.answer && !c.bad;
export const hasChoices = (c: Card): boolean => (c.distractors?.length ?? 0) >= 3;
/** A theme someone wrote: it teaches, then asks (spec 54). */
export const isWrittenLesson = (l: Lesson): boolean => !!l.by && l.kind === "theme";

function cardOf(q: QuestionDraft, id: string, lesson: { id: string; projectId: string }, by: Writer, now: Date, linkId?: string): Card | null {
  const question = tidy(q.question);
  const answer = tidy(q.answer);
  if (!question || !answer) return null;
  const own = normalizeAnswer(answer);
  const seen = new Set([own]);
  const wrong: string[] = [];
  for (const w of (q.wrong ?? []).map(tidy)) {
    const key = normalizeAnswer(w);
    if (!w || seen.has(key) || wrong.length === 3) continue;
    seen.add(key);
    wrong.push(w);
  }
  const points = (q.points ?? []).map(tidy).filter(Boolean);
  return {
    id,
    lessonId: lesson.id,
    projectId: lesson.projectId,
    ...(q.pageId ? { pageId: q.pageId } : {}),
    kind: "fact",
    statement: `${question} ${answer}`,
    question,
    answer,
    // Fewer than three real wrong answers: asked openly instead of with a poor choice.
    ...(wrong.length === 3 ? { distractors: wrong } : {}),
    concept: tidy(q.concept) || question,
    by,
    form: wrong.length === 3 || linkId ? q.form : "recall",
    ...(tidy(q.why) ? { why: tidy(q.why) } : {}),
    ...(tidy(q.hint) ? { hint: tidy(q.hint) } : {}),
    ...(points.length ? { points } : {}),
    ...(linkId ? { linkId } : {}),
    srs: newSrs(now),
  };
}

const moreOf = (items: MoreDraft[] | undefined, base: string, at: string): MoreItem[] =>
  (items ?? []).flatMap((m, i) => {
    const item = { id: `${base}-m${i}`, title: tidy(m.title), text: tidyLong(m.text), url: tidy(m.url), source: tidy(m.source), at };
    return item.title && item.text && /^https:\/\//i.test(item.url) ? [item] : [];
  });

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Those a theme does not have yet: the same one sent again is nothing new. */
const notYet = (have: MoreItem[] | undefined, items: MoreItem[]) => items.filter((m) => !have?.some((x) => x.url === m.url && x.title === m.title && x.text === m.text && x.source === m.source));

/**
 * A theme's looked-up items with more of them, from a row, the learner or another device's copy: one per address,
 * the eight added last, oldest first. It goes by when each was added, so every device ends up with the same ones.
 * The list it was given comes back when nothing changes.
 */
export function addMore(have: MoreItem[] | undefined, items: MoreItem[]): MoreItem[] {
  const old = have ?? [];
  const urls = new Set<string>();
  const all = [...old, ...items]
    .sort((a, b) => compare(stamp(b.at), stamp(a.at)) || compare(b.id, a.id))
    .filter((m) => !urls.has(m.url) && !!urls.add(m.url))
    .slice(0, MORE_MAX)
    .reverse();
  return all.length === old.length && all.every((m, i) => m === old[i]) ? old : all;
}

/** `have` with what `more` has besides, in order: the same list when that is nothing. */
const union = (have: string[] | undefined, more: string[] | undefined): string[] | undefined => {
  const fresh = [...new Set(more ?? [])].filter((x) => !have?.includes(x));
  return fresh.length ? [...(have ?? []), ...fresh] : have;
};

type About = NonNullable<Project["about"]>;
const newerAbout = (have: About | undefined, other: About | undefined): About | undefined => (!other || (have && stamp(have.at) >= stamp(other.at)) ? have : other);

/** What assistants told either device about a set: the pages they read, and the newest line on what it is about. The same set when nothing is new. */
export function mergeNotes(p: Project, other: Pick<Project, "written" | "about" | "focusAsked">): Project {
  const written = union(p.written, other.written);
  const about = newerAbout(p.about, other.about);
  const focusAsked = other.focusAsked ? true : p.focusAsked;
  if (written === p.written && about === p.about && focusAsked === p.focusAsked) return p;
  return { ...p, ...(written ? { written } : {}), ...(about ? { about } : {}), ...(focusAsked ? { focusAsked } : {}) };
}

type Text = Partial<Pick<Lesson, "idea" | "summary" | "teach" | "textAt">>;
/**
 * A theme with what a row or another device's copy has for it besides: its pages, its looked-up items, and its text
 * when that is newer. The same theme when nothing is new.
 */
export function mergeTheme(l: Lesson, other: { pageIds?: string[]; more?: MoreItem[]; text?: Text }): Lesson {
  const pageIds = union(l.pageIds, other.pageIds);
  const more = other.more?.length ? addMore(l.more, other.more) : l.more;
  const text = other.text && stamp(other.text.textAt) > stamp(l.textAt) ? other.text : undefined;
  if (pageIds === l.pageIds && more === l.more && !text) return l;
  return { ...l, ...(text ?? {}), ...(pageIds ? { pageIds } : {}), ...(more?.length ? { more } : {}) };
}

/** Themes first in the order given, Quotes right after the first one, numbered from 0 (as setFocus does). */
function reorder(lessons: Lesson[], projectId: string, themes: Lesson[]): Lesson[] {
  const quotes = lessons.filter((l) => l.projectId === projectId && l.kind === "quotes");
  const ordered = [...themes];
  ordered.splice(Math.min(1, ordered.length), 0, ...quotes);
  const order = new Map(ordered.map((l, i) => [l.id, i]));
  return lessons.map((l) => (order.has(l.id) && l.order !== order.get(l.id) ? { ...l, order: order.get(l.id)! } : l));
}

/**
 * What was built from these pages before gives way to what `by` wrote from them. The app's own rules give
 * way unless the learner finished a drill on the theme; what the device's model wrote always gives way to an
 * assistant, and its cards that were answered move, with their schedule, to the theme that covers their page.
 * A class's definitions stay (terms and code are typed from memory), quotes stay, and a picture to recall
 * moves to the theme that covers its page, as do a question an assistant added to a theme that goes and what the
 * learner looked up on it. Unchanged when there is nothing to give way.
 */
function giveWay(lib: Library, projectId: string, read: ReadonlySet<string>, by: Writer): Library {
  const project = lib.projects.find((p) => p.id === projectId);
  if (!project) return lib;
  const themes = lib.lessons.filter((l) => l.projectId === projectId && l.kind === "theme");
  const written = themes.filter((l) => l.by === by).sort((a, b) => a.order - b.order);
  const old = new Set(themes.filter((l) => (l.by === undefined && l.sessions === 0) || (l.by === "device" && by === "assistant")).map((l) => l.id));
  if (!written.length || !old.size) return lib;
  const homeOf = (pageId: string) => (written.find((l) => l.pageIds?.includes(pageId)) ?? written[0]).id;
  const leaves = (c: Card) => !!c.pageId && read.has(c.pageId) && c.kind !== "quote" && !(c.term && (project.type ?? "book") !== "book");
  /** What an assistant asks on a theme the app or the device built names no page: it goes where its theme goes. */
  const loose = (c: Card) => c.by === "assistant" && !c.pageId;
  /** The page of the first question that gives way, for each theme, and the themes that keep something. */
  const from = new Map<string, string>();
  const stays = new Set<string>();
  for (const c of lib.cards) {
    if (!old.has(c.lessonId)) continue;
    if (leaves(c)) {
      if (!from.has(c.lessonId)) from.set(c.lessonId, c.pageId!);
    } else if (!loose(c)) stays.add(c.lessonId);
  }
  // Also those with nothing left to give: a merge brings a theme back like that when its questions had moved.
  const gone = new Map(themes.filter((l) => old.has(l.id) && !stays.has(l.id)).map((l) => [l.id, homeOf(from.get(l.id) ?? l.pageIds?.[0] ?? "")]));
  if (!from.size && !gone.size) return lib;
  const cards = lib.cards.flatMap((c) => {
    if (!old.has(c.lessonId)) return c;
    if (!leaves(c)) return gone.has(c.lessonId) ? { ...c, lessonId: gone.get(c.lessonId)! } : c;
    return c.kind === "picture" || c.by === "assistant" || (c.by === "device" && c.srs.state !== "new") ? { ...c, lessonId: homeOf(c.pageId!) } : [];
  });
  const found = new Map<string, MoreItem[]>();
  for (const l of themes) if (gone.has(l.id) && l.more?.length) found.set(gone.get(l.id)!, [...(found.get(gone.get(l.id)!) ?? []), ...l.more]);
  const lessons = lib.lessons.filter((l) => !gone.has(l.id)).map((l) => (found.has(l.id) ? mergeTheme(l, { more: found.get(l.id) }) : l));
  return { ...lib, lessons: reorder(lessons, projectId, lessons.filter((l) => l.projectId === projectId && l.kind === "theme").sort((a, b) => a.order - b.order)), cards };
}

/**
 * Pages someone wrote from keep only those themes, also when a merge with another device brings the old ones back
 * (spec 52): the pages an assistant has read keep its own, and the page of an idea the device's model named keeps that.
 */
export function settleWritten(lib: Library): Library {
  const named = new Map<string, Set<string>>();
  for (const l of lib.lessons) {
    if (l.by !== "device" || l.kind !== "theme") continue;
    const pages = named.get(l.projectId) ?? named.set(l.projectId, new Set()).get(l.projectId)!;
    for (const p of l.pageIds ?? []) pages.add(p);
  }
  return lib.projects.reduce((l, p) => {
    const read = p.written?.length ? giveWay(l, p.id, new Set(p.written), "assistant") : l;
    return named.has(p.id) ? giveWay(read, p.id, named.get(p.id)!, "device") : read;
  }, lib);
}

/** The set a row of lessons is about and the themes it adds to are all here. Until then the whole row waits. */
const canTake = (lib: Library, body: LessonsBody): boolean =>
  lib.projects.some((p) => p.id === body.setId) && body.themes.every((t) => !t.addTo || lib.lessons.some((l) => l.id === t.addTo && l.projectId === body.setId && isWrittenLesson(l)));

/** So are the pages it names. Without them the lessons are shown at once, and get their pages when those arrive. */
const pagesHere = (lib: Library, body: LessonsBody): boolean => {
  const here = new Set(lib.pages.filter((p) => p.projectId === body.setId).map((p) => p.id));
  return [...(body.pageIds ?? []), ...body.themes.flatMap((t) => [...(t.pageIds ?? []), t.quote?.pageId, ...t.questions.map((q) => q.pageId)])].every((p) => !p || here.has(p));
};

function applyLessons(lib: Library, row: Extract<StudyRow, { kind: "lessons" }>, now: Date): Library {
  const { body } = row;
  const by: Writer = row.by ?? "assistant";
  const project = lib.projects.find((p) => p.id === body.setId);
  if (!project || project.sample || !body.themes.length || !canTake(lib, body)) return lib;
  const base = rowBase(row.id);
  // Its records are here already: read before, or brought in from another device. That can leave out what it
  // changed around them (the pages read, what the set is about, a theme it added to), and pages that were not here
  // yet, so only that is looked at.
  const known = lib.lessons.some((l) => l.id.startsWith(`${base}-`)) || lib.cards.some((c) => c.id.startsWith(`${base}-`));

  const at = new Date(row.created_at);
  const when = Number.isNaN(at.getTime()) ? now : at;
  const own = new Set(lib.pages.filter((p) => p.projectId === project.id).map((p) => p.id));
  const byId = new Map(lib.lessons.map((l) => [l.id, l]));

  const made: Lesson[] = [];
  const cards: Card[] = [];
  const grown = new Map<string, Lesson>();
  /** The page of a question that was made before the page was here. */
  const pageFor = new Map<string, string>();
  body.themes.forEach((t, i) => {
    const into = t.addTo ? (grown.get(t.addTo) ?? byId.get(t.addTo)) : undefined;
    const pageIds = [...new Set([...(t.pageIds ?? []), ...t.questions.flatMap((q) => (q.pageId ? [q.pageId] : []))])].filter((p) => own.has(p));
    if (known) t.questions.forEach((q, j) => q.pageId && own.has(q.pageId) && pageFor.set(`${base}-${i}-${j}`, q.pageId));
    if (known && !into) {
      const mine = byId.get(`${base}-${i}`);
      if (!mine) return;
      const quoted = mine.quote && !mine.quote.pageId && t.quote?.pageId && own.has(t.quote.pageId) ? { ...mine, quote: { ...mine.quote, pageId: t.quote.pageId } } : mine;
      grown.set(mine.id, mergeTheme(quoted, { pageIds }));
      return;
    }
    const id = into?.id ?? `${base}-${i}`;
    const more = moreOf(t.more, `${base}-${i}`, row.created_at);
    const idea = tidy(t.idea);
    const teach = tidyLong(t.teach);
    const drafts = known ? [] : t.questions.flatMap((q, j) => cardOf({ ...q, pageId: q.pageId && own.has(q.pageId) ? q.pageId : undefined }, `${base}-${i}-${j}`, { id, projectId: project.id }, by, when) ?? []);
    if (into) {
      const had = new Set([...lib.cards, ...cards].filter((c) => c.lessonId === into.id).map((c) => normalizeAnswer(c.question ?? "")));
      cards.push(...drafts.filter((c) => !had.has(normalizeAnswer(c.question!))));
      // The same words sent again are not newer ones.
      const anew = (!!idea && idea !== into.idea) || (!!teach && teach !== into.teach);
      const text = anew ? { ...(idea ? { idea, summary: idea } : {}), ...(teach ? { teach } : {}), textAt: row.created_at } : undefined;
      grown.set(into.id, mergeTheme(into, { pageIds, more: notYet(into.more, more), text }));
      return;
    }
    const title = tidy(t.title);
    if (!title || !drafts.length) return;
    const quote = tidy(t.quote?.text) ? { text: tidy(t.quote!.text), ...(t.quote!.pageId && own.has(t.quote!.pageId) ? { pageId: t.quote!.pageId } : {}) } : undefined;
    made.push({
      id,
      projectId: project.id,
      title,
      summary: idea,
      kind: "theme",
      order: 0,
      level: 0,
      sessions: 0,
      // Older builds never send a written theme to their own question writer.
      conceptsWritten: true,
      by,
      idea,
      teach,
      ...(quote ? { quote } : {}),
      ...(pageIds.length ? { pageIds } : {}),
      ...(more.length ? { more: addMore(undefined, more) } : {}),
    });
    cards.push(...drafts);
  });
  if (!known && !made.length && !grown.size) return lib;

  const text = tidyLong(body.about?.text);
  const about = text ? { text, ...(body.about!.sources?.length ? { sources: body.about!.sources.map((s) => ({ title: tidy(s.title), url: tidy(s.url) })) } : {}), at: row.created_at } : undefined;
  // The focus question is never asked any more (spec 54), by this build or an older one.
  const noted = mergeNotes(project, { ...(by === "assistant" ? { written: body.pageIds } : {}), ...(about ? { about } : {}), focusAsked: true });
  const changed = [...grown.values()].some((l) => byId.get(l.id) !== l);
  const paged = pageFor.size && lib.cards.some((c) => !c.pageId && pageFor.has(c.id)) ? lib.cards.map((c) => (!c.pageId && pageFor.has(c.id) ? { ...c, pageId: pageFor.get(c.id)! } : c)) : lib.cards;
  if (noted === project && !changed && !made.length && !cards.length && paged === lib.cards) return lib;

  let lessons = changed || made.length ? [...lib.lessons.map((l) => grown.get(l.id) ?? l), ...made] : lib.lessons;
  if (made.length) {
    const themes = lessons.filter((l) => l.projectId === project.id && l.kind === "theme").sort((a, b) => a.order - b.order);
    const madeIds = new Set(made.map((l) => l.id));
    const before = themes.filter((l) => !madeIds.has(l.id));
    // After what assistants wrote and ahead of the rest. A device's model sends one theme at a time, the most
    // important first, so each of its own goes after the one before.
    const ahead = (l: Lesson) => l.by === "assistant" || (by === "device" && l.by === "device");
    lessons = reorder(lessons, project.id, [...before.filter(ahead), ...made, ...before.filter((l) => !ahead(l))]);
  }
  const next: Library = {
    ...lib,
    projects: noted === project ? lib.projects : lib.projects.map((p) => (p === project ? noted : p)),
    lessons,
    cards: cards.length ? [...paged, ...cards] : paged,
  };
  const settled = giveWay(next, project.id, new Set(body.pageIds), by);
  return known ? settled : logEvent(settled, "lessons_written", { source: by, lessons: made.length + grown.size, count: cards.length }, now);
}

function applyLinks(lib: Library, row: Extract<StudyRow, { kind: "links" }>, now: Date): Library {
  const base = rowBase(row.id);
  const byId = new Map(lib.lessons.map((l) => [l.id, l]));
  const links = new Map<string, IdeaLink[]>();
  const cards: Card[] = [];
  const here = new Set(lib.cards.map((c) => c.id));
  const at = new Date(row.created_at);
  const when = Number.isNaN(at.getTime()) ? now : at;
  row.body.links.forEach((d, i) => {
    const a = byId.get(d.from);
    const b = byId.get(d.to);
    const how = tidy(d.how);
    // A connection ties two sets together: two themes of one set are already side by side.
    if (!a || !b || !how || a.projectId === b.projectId) return;
    const id = `${base}-l${i}`;
    const has = (l: Lesson, other: string) => (links.get(l.id) ?? l.links ?? []).some((x) => x.lessonId === other);
    if (has(a, b.id) || has(b, a.id)) return;
    links.set(a.id, [...(links.get(a.id) ?? a.links ?? []), { id, lessonId: b.id, how, ...(d.kind ? { kind: d.kind } : {}) }]);
    if (d.question) {
      const c = cardOf({ ...d.question, form: "connect" }, `${id}-q`, a, "assistant", when, id);
      if (c && !here.has(c.id)) cards.push(c);
    }
  });
  if (!links.size) return lib;
  const count = [...links.values()].reduce((n, l) => n + l.length, 0) - [...links.keys()].reduce((n, id) => n + (byId.get(id)?.links?.length ?? 0), 0);
  return logEvent({ ...lib, lessons: lib.lessons.map((l) => (links.has(l.id) ? { ...l, links: links.get(l.id) } : l)), cards: [...lib.cards, ...cards] }, "ideas_linked", { count }, now);
}

function applyMore(lib: Library, row: Extract<StudyRow, { kind: "more" }>, now: Date): Library {
  const lesson = lib.lessons.find((l) => l.id === row.body.lessonId);
  if (!lesson) return lib;
  const base = rowBase(row.id);
  const at = new Date(row.created_at);
  const here = new Set(lib.cards.map((c) => c.id));
  const cards = (row.body.questions ?? []).flatMap((q, i) => cardOf(q, `${base}-${i}`, lesson, "assistant", Number.isNaN(at.getTime()) ? now : at) ?? []).filter((c) => !here.has(c.id));
  const next = mergeTheme(lesson, { more: notYet(lesson.more, moreOf(row.body.items, base, row.created_at)) });
  if (next === lesson && !cards.length) return lib;
  const had = new Set((lesson.more ?? []).map((m) => m.id));
  return logEvent(
    { ...lib, lessons: next === lesson ? lib.lessons : lib.lessons.map((l) => (l === lesson ? next : l)), cards: cards.length ? [...lib.cards, ...cards] : lib.cards },
    "more_added",
    { source: "assistant", count: (next.more ?? []).filter((m) => !had.has(m.id)).length },
    now,
  );
}

function applyAnswer(lib: Library, row: Extract<StudyRow, { kind: "answer" }>): Library {
  const card = lib.cards.find((c) => c.id === row.body.cardId);
  const at = new Date(row.created_at);
  // Already counted here or on another device, or answered since: nothing to add.
  if (!card || Number.isNaN(at.getTime()) || (card.answered && stamp(card.answered) >= stamp(row.created_at))) return lib;
  return { ...lib, cards: lib.cards.map((c) => (c.id === card.id ? { ...c, answered: row.created_at, srs: review(c.srs, row.body.grade, at) } : c)) };
}

/** Applies one row; returns the library unchanged when it has nothing to change here. */
export function applyStudyRow(lib: Library, row: StudyRow, now: Date = new Date()): Library {
  switch (row.kind) {
    case "lessons":
      return applyLessons(lib, row, now);
    case "links":
      return applyLinks(lib, row, now);
    case "more":
      return applyMore(lib, row, now);
    case "answer":
      return applyAnswer(lib, row);
    default:
      // A kind a newer server sends: this build leaves it alone.
      return lib;
  }
}

/** Rows in the order they were saved. */
export function applyStudyRows(lib: Library, rows: StudyRow[], now: Date = new Date()): Library {
  return [...rows].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1)).reduce((l, r) => applyStudyRow(l, r, now), lib);
}

/** Whether all a row is about is in this library yet: its set and pages, the themes it adds to or connects, or its card. */
export function hasTarget(lib: Library, row: StudyRow): boolean {
  switch (row.kind) {
    case "lessons":
      return canTake(lib, row.body) && pagesHere(lib, row.body);
    case "links":
      return row.body.links.every((l) => [l.from, l.to].every((id) => lib.lessons.some((x) => x.id === id)));
    case "more":
      return lib.lessons.some((l) => l.id === row.body.lessonId);
    case "answer":
      return lib.cards.some((c) => c.id === row.body.cardId);
    default:
      return true;
  }
}

/**
 * How far a device has read the account's rows: the newest saved time, the rows read at exactly that
 * time, and the rows still waiting for their set, pages, theme or card. A set made on another device can sync
 * here after its lessons were read, so such a row is asked for again by id instead of being lost.
 */
export type StudyCursor = { at: string; ids: string[]; waiting?: { id: string; since: string }[] };
/** A row waits this long for its set at most: by then the set was deleted. */
const WAIT_DAYS = 14;
/** Waiting rows are asked for by id this many at a time. */
export const WAIT_BATCH = 50;

/**
 * Applies the rows a device just read and moves its cursor. `rows` holds the rows saved at `cursor.at` or
 * later and the waiting ones, in any order; what was taken before changes nothing.
 */
export function takeStudyRows(lib: Library, rows: StudyRow[], cursor: StudyCursor | null, now: Date = new Date()): { lib: Library; cursor: StudyCursor | null } {
  const next = settleWritten(applyStudyRows(lib, rows, now));
  if (!rows.length) return { lib: next, cursor };
  const since = new Map((cursor?.waiting ?? []).map((w) => [w.id, w.since]));
  const seen = new Set(cursor?.ids ?? []);
  let at = cursor?.at;
  let ids = [...(cursor?.ids ?? [])];
  for (const r of rows) {
    const fresh = !at || r.created_at > at || (r.created_at === at && !seen.has(r.id));
    if (!hasTarget(next, r)) {
      if (fresh && !since.has(r.id)) since.set(r.id, now.toISOString());
    } else since.delete(r.id);
    if (!at || r.created_at > at) {
      at = r.created_at;
      ids = [r.id];
    } else if (r.created_at === at && !ids.includes(r.id)) ids.push(r.id);
  }
  const oldest = new Date(now.getTime() - WAIT_DAYS * 86_400_000).toISOString();
  const waiting = [...since].filter(([, t]) => t >= oldest).map(([id, t]) => ({ id, since: t }));
  return { lib: next, cursor: at ? { at, ids, ...(waiting.length ? { waiting } : {}) } : null };
}

/** A stored cursor, or null when there is none or it is unreadable (every row is read again, which changes nothing). */
export function parseStudyCursor(raw: string | null): StudyCursor | null {
  try {
    const c = raw ? (JSON.parse(raw) as Partial<StudyCursor>) : null;
    if (!c || typeof c.at !== "string" || !Array.isArray(c.ids)) return null;
    const waiting = (Array.isArray(c.waiting) ? c.waiting : []).filter((w) => typeof w?.id === "string" && typeof w?.since === "string");
    return { at: c.at, ids: c.ids.filter((x) => typeof x === "string"), ...(waiting.length ? { waiting } : {}) };
  } catch {
    return null;
  }
}

/** The set's pages no assistant has read yet: what a writer still has to do. */
export function waitingPages(lib: Library, projectId: string): string[] {
  const project = lib.projects.find((p) => p.id === projectId);
  if (!project || project.sample) return [];
  const read = new Set(project.written ?? []);
  return lib.pages.filter((p) => p.projectId === projectId && p.text.trim() && !p.words?.length && !read.has(p.id)).map((p) => p.id);
}

/** One connection as a screen shows it: the two themes and how they relate. */
export type ShownLink = { id: string; how: string; kind?: LinkKind; from: Lesson; to: Lesson };

/** Every connection whose two themes are still here, newest first; `lessonId` keeps one theme's, seen from its side. */
export function shownLinks(lib: Pick<Library, "lessons">, lessonId?: string): ShownLink[] {
  const byId = new Map(lib.lessons.map((l) => [l.id, l]));
  const out: ShownLink[] = [];
  for (const l of lib.lessons)
    for (const k of l.links ?? []) {
      const other = byId.get(k.lessonId);
      if (!other) continue;
      if (lessonId && l.id !== lessonId && other.id !== lessonId) continue;
      const flip = lessonId === other.id;
      out.push({ id: k.id, how: k.how, ...(k.kind ? { kind: k.kind } : {}), from: flip ? other : l, to: flip ? l : other });
    }
  return out.reverse();
}

// The drill of a written theme (spec 54).

export type StudyStep =
  /** The idea, covered until the learner has tried to remember it. */
  | { kind: "teach"; lessonId: string }
  /** The question with its choices. */
  | { kind: "choice"; cardId: string }
  /** The question alone: help comes in steps (hint, choices, answer). */
  | { kind: "recall"; cardId: string };

const FIRST_CHOICES = 5;
const LATER_STEPS = 8;

/** How one written card is asked outside its first lesson: with choices only while it is being relearned. */
export const stepFor = (c: Card): StudyStep => (hasChoices(c) && c.srs.state === "learning" ? { kind: "choice", cardId: c.id } : { kind: "recall", cardId: c.id });

/**
 * The first time, a theme teaches and then asks: the covered idea, up to five questions with choices,
 * its connections, and last the open question, now without looking. After that nothing is shown first:
 * the open question comes first and every question is asked without choices, what is due before the rest.
 */
export function writtenDrill(lesson: Lesson, cards: Card[], now: Date = new Date()): StudyStep[] {
  const own = cards.filter((c) => c.lessonId === lesson.id && isWritten(c));
  const open = own.filter((c) => !hasChoices(c) && c.form !== "connect");
  const connect = own.filter((c) => c.form === "connect");
  const choice = own.filter((c) => hasChoices(c) && c.form !== "connect");
  if (!own.length) return [];
  if (lesson.sessions === 0) {
    return [
      { kind: "teach", lessonId: lesson.id },
      ...choice.slice(0, FIRST_CHOICES).map((c): StudyStep => ({ kind: "choice", cardId: c.id })),
      ...connect.slice(0, 2).map((c): StudyStep => (hasChoices(c) ? { kind: "choice", cardId: c.id } : { kind: "recall", cardId: c.id })),
      ...open.slice(0, 2).map((c): StudyStep => ({ kind: "recall", cardId: c.id })),
    ];
  }
  const t = now.getTime();
  const rank = (c: Card) => (c.srs.state === "new" ? 1 : new Date(c.srs.due).getTime() <= t ? 0 : 2);
  const byNeed = (xs: Card[]) => [...xs].sort((a, b) => rank(a) - rank(b) || (a.srs.due < b.srs.due ? -1 : a.srs.due > b.srs.due ? 1 : 0));
  const first = byNeed(open).slice(0, 1);
  const rest = byNeed([...choice, ...connect, ...open.filter((c) => !first.includes(c))]);
  return [...first, ...rest].slice(0, LATER_STEPS).map(stepFor);
}

/** How an open answer counts: every point without help is known, half or more (or known with help) is hard, less comes back soon. */
export function recallGrade(got: number, of: number, helped: boolean): Grade {
  if (of <= 0) return "again";
  if (got >= of) return helped ? "hard" : "good";
  return got * 2 >= of ? "hard" : "again";
}

/**
 * Blank page (spec 54.6): the themes of a set that a free answer brings back, in path order. A theme counts
 * when the answer holds at least three of the words that are its own (from its title, its idea and its key
 * points), or two when it has few, a word of its title counting twice; words shared by more than half of
 * the set's themes say nothing about one. The learner corrects the marks, so this only has to be close.
 */
export function recalledThemes(lib: Library, projectId: string, text: string): string[] {
  const said = new Set(tokens(text).map((t) => t.stem));
  const themes = setThemes(lib, projectId).filter(isWrittenLesson);
  const words = themes.map((l) => {
    const points = lib.cards.filter((c) => c.lessonId === l.id && isWritten(c)).flatMap((c) => c.points ?? []);
    return new Set(tokens([l.title, l.idea ?? "", ...points].join(" ")).map((t) => t.stem));
  });
  const shared = (w: string) => themes.length > 2 && words.filter((ws) => ws.has(w)).length * 2 > themes.length;
  return themes
    .filter((l, i) => {
      const own = [...words[i]].filter((w) => !shared(w));
      const title = new Set(tokens(l.title).map((t) => t.stem));
      const score = own.filter((w) => said.has(w)).reduce((n, w) => n + (title.has(w) ? 2 : 1), 0);
      return score >= (own.length < 8 ? 2 : 3);
    })
    .map((l) => l.id);
}

/**
 * The points of an open question that a typed or dictated answer already covers: half or more of a point's
 * own words and numbers, not counting the ones the question itself gives away, and never with another year than the
 * point's. The learner corrects the marks.
 */
export function coveredPoints(text: string, points: string[], question: string): boolean[] {
  const parts = (s: string) => new Set([...tokens(s).map((t) => t.stem), ...(s.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g) ?? [])]);
  const isYear = (w: string) => /^\d{4}$/.test(w);
  const said = parts(text);
  const given = parts(question);
  // A year the question names need not be said again, but no other one can stand in its place.
  const otherYear = [...said].some(isYear);
  return points.map((p) => {
    const all = [...parts(p)];
    const left = all.filter((w) => !given.has(w));
    const own = left.length ? left : all;
    return own.length > 0 && all.every((w) => !isYear(w) || said.has(w) || (given.has(w) && !otherYear)) && own.filter((w) => said.has(w)).length * 2 >= own.length;
  });
}

/** Themes of a set in path order, for screens. */
export const setThemes = (lib: Library, projectId: string) => projectLessons(lib, projectId).filter((l) => l.kind === "theme");
