import "server-only";
// The study tools (spec 54.4): what an assistant can do with the learner's own pages. Every answer is
// compact JSON in one text block. What an assistant writes passes the gate (`engine/study-quality.ts`)
// or comes back with every reason; what passes is kept as one row that each device applies.
//
// Whether the caller may use them is checked before any of these run (`assistant-mcp.ts`), and what is said
// when the database does not answer is there too: that sending the same again is safe. So every tool here that
// writes has to take the same thing twice as once, also when both are on their way at the same time.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { retrieve } from "@/engine/ask";
import { projectLessons } from "@/engine/library";
import { isLookup, LOOKED_UP_ID } from "@/engine/lookup";
import { comesBack, pickQuiz } from "@/engine/quiz";
import { applyStudyRow, isWrittenLesson, rowBase, setThemes, shownLinks, waitingPages, type AnswerBody, type LessonsBody, type LinkDraft, type LinksBody, type MoreBody, type QuestionDraft, type StudyRow } from "@/engine/study";
import { writingGuide } from "@/engine/study-guide";
import { lessonsProblems, linksProblems, moreBodyProblems } from "@/engine/study-quality";
import { normalizeAnswer } from "@/engine/text";
import type { Lesson, Library, Page, Project } from "@/engine/types";
import { accountLibrary, saveStudyRow, STUDY_DAILY_MAX, type AccountLibrary, type MoreSent, type SavedRow, type StudyDraft } from "./study";

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: true; _meta?: Record<string, unknown> };

export const say = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
export const fail = (text: string): ToolResult => ({ ...say(text), isError: true });
const json = (value: unknown): ToolResult => say(JSON.stringify(value));

/** The most page text in one answer. */
export const PAGES_CHARS = 30_000;
/** A longer list of sets and themes is shortened: assistants cut off an answer that is too long. */
const LIBRARY_CHARS = 60_000;
const OTHER_THEMES = 60;

const NO_COPY = "There is no library in this account yet. Ask the user to open OpenStudy, sign in and let it sync once, then try again.";
const NO_SET = "There is no study set with that id: call my_library for the ids.";
const NO_PLACE = "There is no such place to go on from. Send exactly what was in next, or leave from out to begin at the beginning.";

const setOf = (lib: Library, id: string): Project | undefined => lib.projects.find((p) => p.id === id && !p.sample);
/** The themes an assistant wrote. The others are made by the app itself and give way when one is written. */
const writtenThemes = (lib: Library, setId: string): Lesson[] => setThemes(lib, setId).filter((l) => isWrittenLesson(l) && l.by === "assistant");
const named = (l: Lesson) => ({ id: l.id, title: l.title, idea: l.idea ?? l.summary });

export async function myLibrary(userId: string): Promise<ToolResult> {
  const { lib, version } = await accountLibrary(userId);
  if (version === null) return json({ sets: [], note: NO_COPY });
  const sets = lib.projects
    .filter((p) => !p.sample && p.id !== LOOKED_UP_ID)
    .map((p) => ({
      id: p.id,
      title: p.title,
      ...(p.author ? { author: p.author } : {}),
      type: p.type ?? "book",
      pages: lib.pages.filter((x) => x.projectId === p.id).length,
      unread: waitingPages(lib, p.id).length,
      themes: writtenThemes(lib, p.id).map(named),
    }));
  const facts = lib.cards.filter(isLookup).length;
  const lookedUp = facts ? { lookedUp: { setId: LOOKED_UP_ID, facts } } : {};
  const connections = shownLinks(lib).map((l) => ({ from: l.from.id, to: l.to.id, how: l.how }));
  const all = { sets, connections, ...lookedUp };
  if (JSON.stringify(all).length <= LIBRARY_CHARS) return json(all);
  const note = "This library is too large for one answer, so its themes are listed without their ideas. read_pages gives them for one set.";
  const names = { sets: sets.map((s) => ({ ...s, themes: s.themes.map(({ id, title }) => ({ id, title })) })), connections: connections.map(({ from, to }) => ({ from, to })), ...lookedUp, note };
  if (JSON.stringify(names).length <= LIBRARY_CHARS) return json(names);
  return json({
    sets: sets.map((s) => ({ ...s, themes: s.themes.length })),
    ...lookedUp,
    note: "This library is too large for one answer, so its themes are only counted. read_pages lists them for one set.",
  });
}

/** The first pages that fit in one answer together, at least one; the first of them from a place in its text on. */
function thatFit(pages: Page[], from: number): Page[] {
  let chars = -from;
  const end = pages.findIndex((p, i) => (chars += p.text.length) > PAGES_CHARS && i > 0);
  return end < 0 ? pages : pages.slice(0, end);
}

/** Where one answer has to stop in a text it gives from this place on: at its end, or at the last space that fits. */
function stopIn(text: string, from: number): number {
  const most = from + PAGES_CHARS;
  if (text.length <= most) return text.length;
  const space = Math.max(text.lastIndexOf(" ", most), text.lastIndexOf("\n", most));
  return space > from ? space : most;
}

/** The pages of a set no assistant had read when the account had this many rows. What was written since changes nothing for one that is still reading. */
function unreadThen(lib: Library, setId: string, rows: StudyRow[], then: number): Set<string> {
  const read = (some: StudyRow[]) => some.flatMap((r) => (r.kind === "lessons" && r.body.setId === setId ? r.body.pageIds : []));
  const before = new Set(read(rows.slice(0, then)));
  return new Set([...waitingPages(lib, setId), ...read(rows.slice(then)).filter((id) => !before.has(id))]);
}

/**
 * Pages asked for by their ids: those, in that order, and nothing else. Otherwise the set: `next` leads through all of
 * it once, whatever is written meanwhile. `from` says where to go on: the place in a page, how many rows the account
 * had when this began, and the page's id.
 */
export async function readPages(userId: string, input: { setId: string; pageIds?: string[]; from?: string; all?: boolean }): Promise<ToolResult> {
  const { lib, version, rows } = await accountLibrary(userId);
  if (version === null) return say(NO_COPY);
  const set = setOf(lib, input.setId);
  if (!set) return fail(NO_SET);
  const own = lib.pages.filter((p) => p.projectId === set.id && p.text.trim());
  const [, place = 0, began = rows.length, first] = /^(\d+) (\d+) (.+)$/.exec(input.from ?? "") ?? [];
  const from = Number(place), then = Number(began);
  let wanted: Page[];
  if (input.pageIds?.length) {
    const byId = new Map(own.map((p) => [p.id, p]));
    const missing = input.pageIds.filter((id) => !byId.has(id));
    if (missing.length) return fail(`This set has no page with text and one of these ids: ${missing.join(", ")}. Call read_pages with only the setId for its pages.`);
    wanted = [...new Set(input.pageIds)].map((id) => byId.get(id)!);
  } else {
    // What no assistant has read first, then the rest when all are asked for.
    const unread = unreadThen(lib, set.id, rows, then);
    wanted = [...own.filter((p) => unread.has(p.id)), ...(input.all ? own.filter((p) => !unread.has(p.id)) : [])];
  }
  const start = input.from ? wanted.findIndex((p) => p.id === first) : 0;
  if (start < 0 || (from && from >= wanted[start].text.length)) return fail(NO_PLACE);
  wanted = wanted.slice(start);
  const type = set.type ?? "book";
  const about = { id: set.id, title: set.title, ...(set.author ? { author: set.author } : {}), type, themes: writtenThemes(lib, set.id).map(named) };
  if (!wanted.length)
    return json({ set: about, pages: [], note: own.length ? "An assistant has read every page of this set. To read them again, send all: true." : "This set has no pages with text on them." });
  const now = thatFit(wanted, from);
  // Only a page that is alone in its answer can be too long for it.
  const stop = stopIn(now[0].text, from);
  const goesOn = stop < now[0].text.length;
  const rest = wanted.slice(goesOn ? 0 : now.length);
  const next = () => {
    const on = { from: `${goesOn ? stop : 0} ${then} ${rest[0].id}` };
    return input.pageIds?.length ? { setId: set.id, pageIds: rest.map((p) => p.id), ...(goesOn ? on : {}) } : { setId: set.id, ...(input.all ? { all: true } : {}), ...on };
  };
  const readOn = "call read_pages with exactly what is in next.";
  return json({
    guide: writingGuide(type),
    set: about,
    pages: now.map((p, i) => ({
      id: p.id,
      ...(p.pageNumber !== undefined ? { page: p.pageNumber } : {}),
      ...(p.heading ? { heading: p.heading } : {}),
      ...(from && !i ? { from } : {}),
      text: i ? p.text : p.text.slice(from, stop),
      ...(goesOn ? { goesOn } : {}),
    })),
    ...(rest.length
      ? {
          left: rest.length,
          next: next(),
          note: goesOn ? `This page goes on. Read the rest of it before you write from it: ${readOn}` : `More pages are left. To read on, ${readOn}`,
        }
      : {}),
  });
}

/** Keeps a row that was checked against the account's library, or says why it could not be kept. */
async function keep(userId: string, { rows }: AccountLibrary, draft: StudyDraft, answer: (row: SavedRow) => unknown): Promise<ToolResult> {
  const row = await saveStudyRow(userId, draft, rows);
  // Only lessons are refused for this.
  if (row === "newer") return writtenMeanwhile(userId, (draft.body as LessonsBody).setId);
  if (row === "too_large") return fail("Nothing was saved: that is more than 200 KB. Send less at a time.");
  if (row === "daily_max") return fail(`Nothing was saved: OpenStudy took ${STUDY_DAILY_MAX} things from assistants in the last day, the most it takes. Try again tomorrow.`);
  return json(answer(row));
}

/** Lessons for the set were saved after this call had read it, so both would be there: it hears what is there now instead. */
async function writtenMeanwhile(userId: string, setId: string): Promise<ToolResult> {
  const { lib } = await accountLibrary(userId);
  const themes = writtenThemes(lib, setId).map((l) => `- ${l.title} (${l.id})`);
  const unread = waitingPages(lib, setId).length;
  return fail(
    [
      "Nothing was saved: another assistant, or another call of yours, has just written lessons for this set. Its themes are now:",
      ...themes,
      unread ? `${unread} ${unread === 1 ? "page of it is" : "pages of it are"} still unread: call read_pages for the rest.` : "Every page of it has been read.",
      "Send only what these themes do not cover yet: more on one of them with addTo and its id, or an idea that is not there.",
    ].join("\n"),
  );
}

const refused = (problems: string[], again: string): ToolResult => fail(`Nothing was saved. Fix every problem below, then send ${again} again, also what was fine:\n${problems.map((p) => `- ${p}`).join("\n")}`);

/** Everything a row can change. A looked-up item sent again gets a new id and is still the same item. */
const content = (lib: Library) => JSON.stringify([lib.projects, lib.cards.map((c) => [c.id, c.lessonId]), lib.lessons.map((l) => ({ ...l, more: l.more?.map((m) => ({ ...m, id: "" })) }))]);
/** Whether a row would add nothing. An assistant sends the same thing again when an answer took too long, and every device would read that row. */
const hasAll = (lib: Library, draft: StudyDraft) => content(applyStudyRow(lib, { id: "again", created_at: new Date().toISOString(), ...draft })) === content(lib);

/** The themes of the user's other sets, for finding connections: the ones closest to the new themes when there are too many. */
function themesElsewhere(lib: Library, body: LessonsBody) {
  const others = lib.projects.filter((p) => p.id !== body.setId && !p.sample).flatMap((p) => writtenThemes(lib, p.id).map((l) => ({ id: l.id, set: p.title, title: l.title, idea: l.idea ?? l.summary })));
  if (others.length <= OTHER_THEMES) return others;
  const texts = others.map((t) => ({ ...t, text: `${t.title} ${t.idea}` }));
  const close = retrieve(body.themes.map((t) => `${t.title} ${t.idea} ${t.teach}`).join(" "), texts, OTHER_THEMES).map((r) => r.page);
  return [...close, ...texts.filter((t) => !close.includes(t))].slice(0, OTHER_THEMES).map(({ id, set, title, idea }) => ({ id, set, title, idea }));
}

/** The same thing, in whatever order its parts come: the database keeps its own. */
const same = (a: unknown, b: unknown) => isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));

export async function writeLessons(userId: string, body: LessonsBody): Promise<ToolResult> {
  const account = await accountLibrary(userId);
  const { lib, version, rows } = account;
  if (version === null) return say(NO_COPY);
  const answer = (after: Library, rowId?: string) => {
    const unread = waitingPages(after, body.setId).length;
    return {
      saved: projectLessons(after, body.setId)
        .filter((l) => (rowId && l.id.startsWith(`${rowBase(rowId)}-`)) || body.themes.some((t) => t.addTo === l.id))
        .map((l) => ({ id: l.id, title: l.title })),
      ...(unread ? { unread, note: "This set has more pages no assistant has read: call read_pages for them." } : {}),
      otherThemes: themesElsewhere(lib, body),
    };
  };
  // Sent again, as when its answer got lost: the set has these themes, which the gate would send back.
  const before = rows.find((r) => r.kind === "lessons" && r.body.setId === body.setId && same(r.body, body));
  const again = before && answer(lib, before.id);
  if (again?.saved.length) return json(again);
  const problems = lessonsProblems(lib, body);
  for (const s of body.about?.sources ?? []) if (!s.title.trim() || !/^https:\/\/[^\s/]+\.\S+$/i.test(s.url.trim())) problems.push(`about: the source "${(s.title.trim() || s.url).slice(0, 40)}" needs a title and the https address of the page you read`);
  if (problems.length) return refused(problems, "all the themes");
  const draft: StudyDraft = { kind: "lessons", body };
  if (hasAll(lib, draft)) return json(answer(lib));
  return keep(userId, account, draft, (row) => answer(applyStudyRow(lib, { ...row, ...draft }), row.id));
}

/** A connection as an assistant sends it: its question has no form, since there is only one it can be. */
type LinksInput = { links: (Omit<LinkDraft, "question"> & { question?: Omit<QuestionDraft, "form"> })[] };

export async function linkIdeas(userId: string, input: LinksInput): Promise<ToolResult> {
  const body: LinksBody = { links: input.links.map(({ question, ...link }) => (question ? { ...link, question: { ...question, form: "connect" } } : link)) };
  const account = await accountLibrary(userId);
  const { lib, version } = account;
  if (version === null) return say(NO_COPY);
  const problems = linksProblems(lib, body);
  if (problems.length) return refused(problems, "all the connections");
  const count = shownLinks(applyStudyRow(lib, { id: "new", created_at: new Date().toISOString(), kind: "links", body })).length - shownLinks(lib).length;
  if (!count) return say("Nothing to save: those themes are connected already.");
  return keep(userId, account, { kind: "links", body }, () => ({ saved: count }));
}

/** How long the same additions sent again are the ones before, also when the theme changed since. After that they are meant. */
const AGAIN_MS = 10 * 60_000;

export async function addMore(userId: string, body: MoreBody): Promise<ToolResult> {
  const account = await accountLibrary(userId);
  const { lib, version, rows } = account;
  if (version === null) return say(NO_COPY);
  const problems = moreBodyProblems(lib, body);
  for (const q of body.questions ?? []) if (q.form === "connect") problems.push(`question "${q.question.trim().slice(0, 60)}": connections go in link_ideas, not here`);
  if (problems.length) return refused(problems, "all the items");
  const answer = ({ items, questions }: MoreBody) => ({ saved: items.length, ...(questions?.length ? { questions: questions.length } : {}) });
  // Of all that was sent: what is kept leaves out the questions the theme has. `study_save` looks for it too, for one still on its way.
  const sent = createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16);
  const before = rows.findLast((r) => r.kind === "more" && (r.body as MoreSent).sent === sent && Date.now() - Date.parse(r.created_at) < AGAIN_MS);
  if (before) return json(answer(before.body as MoreSent));
  // Only the questions the theme does not ask yet, compared as `applyStudyRow` does for write_lessons.
  const asked = new Set(lib.cards.filter((c) => c.lessonId === body.lessonId).map((c) => normalizeAnswer(c.question ?? "")));
  const questions = (body.questions ?? []).filter(({ question }) => !asked.has(normalizeAnswer(question)) && asked.add(normalizeAnswer(question)));
  const kept: MoreSent = { lessonId: body.lessonId, items: body.items, ...(questions.length ? { questions } : {}), sent };
  if (hasAll(lib, { kind: "more", body: kept })) return say("Nothing to save: that theme has all of this already.");
  return keep(userId, account, { kind: "more", body: kept }, () => answer(kept));
}

export async function quizMe(userId: string, input: { setId?: string; count?: number }): Promise<ToolResult> {
  const { lib, version } = await accountLibrary(userId);
  if (input.setId && version !== null && !setOf(lib, input.setId)) return fail(NO_SET);
  const quiz = pickQuiz(lib, input);
  if (quiz.questions.length) return json(quiz);
  if (version === null) return say(NO_COPY);
  return json({ ...quiz, note: quiz.nextDue ? "Nothing is due right now, and asking sooner would not help the user remember." : "There are no written questions yet: write lessons from the user's pages first (my_library, read_pages, write_lessons)." });
}

/** The same answer sent again within 10 minutes is the one given before (`study_save`), and says the same. */
export async function saveAnswer(userId: string, body: AnswerBody): Promise<ToolResult> {
  const account = await accountLibrary(userId);
  const { lib } = account;
  if (!lib.cards.some((c) => c.id === body.cardId)) return fail("Nothing was saved: there is no question with that id. Send the cardId exactly as quiz_me gave it.");
  return keep(userId, account, { kind: "answer", body }, (row) => {
    const card = applyStudyRow(lib, { ...row, kind: "answer", body }).cards.find((c) => c.id === body.cardId)!;
    return { saved: true, asksAgain: comesBack(card.srs) };
  });
}
