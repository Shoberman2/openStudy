// What a written lesson must pass before it is saved (spec 54). A writer that sends something weaker
// gets the exact reasons back and fixes them, so every question a learner sees met the same bar.
// Pure rules only: they catch what can be caught without judging the subject.
import { isVerbatim } from "./ask";
import { normalizeAnswer, tokens, wordCount } from "./text";
import type { LessonsBody, LinksBody, MoreBody, MoreDraft, QuestionDraft, ThemeDraft } from "./study";
import type { Library, StudyForm } from "./types";

export const FORMS: StudyForm[] = ["meaning", "why", "effect", "compare", "example", "apply", "connect", "recall"];
export const STUDY_LIMITS = {
  themes: 12,
  title: 60,
  idea: 220,
  teach: 1200,
  quote: 400,
  question: 240,
  answer: 600,
  choice: 140,
  why: 400,
  hint: 160,
  point: 160,
  moreTitle: 120,
  moreText: 700,
  how: 400,
  about: 900,
} as const;

/** Looked-up items sent for one theme at a time. */
const MORE_AT_ONCE = 6;

/** Words that point at something the learner cannot see months later. */
const UNSEEN =
  /\b(?:the|this|these|that|each) (?:text|passage|page|pages|excerpt|screenshot|reading|paragraph|quote|quotation|chapter|section|slide|notes?|material)s?\b|\baccording to (?:the|this) (?:author|text|book|passage|page)\b|\b(?:mentioned|described|discussed|shown|listed|stated|given) (?:above|below|here|earlier)\b/i;
const THE_AUTHOR = /\bthe (?:author|writer)(?:'s|s)?\b/i;
const BLANK = /_{2,}|\bfill in\b|\bwhich word\b|\bmissing word\b|\bcomplete the (?:sentence|quote|phrase)\b/i;
const CATCH_ALL = /\b(?:all|none|both|any|neither) of (?:the above|these|them|the others)\b|\bboth [ab] and [b-d]\b/i;
const DASH = /[\u2014\u2013](?=\s|\D)|\s--\s/;
const ABSOLUTE = /\b(?:always|never|only|every|all|none|nobody|everyone|entirely|completely)\b/i;

const stems = (s: string) => new Set(tokens(s).map((t) => t.stem));
/** Whether a text holds these words, in this order. */
const says = (text: string, words: string): boolean => {
  const own = normalizeAnswer(words);
  return !!own && ` ${normalizeAnswer(text)} `.includes(` ${own} `);
};
/** What a key point is made of: its words that carry meaning, and its numbers. */
const parts = (s: string) => new Set([...stems(s), ...(s.match(/\d+/g) ?? [])]);

/** Whether a text says the answer already: word for word, or nearly every word and number of every key point. */
function tells(text: string, answer: string, points: string[]): boolean {
  if (says(text, answer)) return true;
  const said = parts(text);
  return points.length > 0 && points.every((p) => {
    const own = [...parts(p)];
    return own.length ? own.filter((s) => said.has(s)).length >= own.length * 0.8 : says(text, p);
  });
}

/** The problems with one question, in words a writer can act on. `forms` allows a connection's own form. */
export function questionProblems(q: QuestionDraft): string[] {
  const out: string[] = [];
  const question = q.question?.trim() ?? "";
  const answer = q.answer?.trim() ?? "";
  const wrong = (q.wrong ?? []).map((w) => w.trim()).filter(Boolean);
  const open = q.form === "recall";
  const points = open ? (q.points ?? []).map((p) => p.trim()).filter(Boolean) : [];
  if (!question) return ["it has no question"];
  if (!answer) return ["it has no answer"];
  if (!FORMS.includes(q.form)) out.push(`its form must be one of ${FORMS.join(", ")}`);
  if (question.length > STUDY_LIMITS.question || wordCount(question) > 40) out.push("the question is too long: at most 40 words");
  if (wordCount(question) < 4) out.push("the question is too short to make sense on its own");
  if (BLANK.test(question)) out.push("it asks for a missing word: ask about the idea instead");
  if (UNSEEN.test(question) || THE_AUTHOR.test(question)) out.push('it leans on something the learner will not see ("the text", "the author", "this page"): name the book, person or concept so it stands alone months later');
  if (/^(?:it|they|he|she|this|these|those)\b/i.test(question)) out.push("it starts with a word that points at nothing: name who or what it is about");
  if (/^(?:is|are|was|were|do|does|did|can|could|should|has|have|will|would) /i.test(question) && !/ or /i.test(question)) out.push("it can be answered yes or no: ask why, how, what follows, or which case fits");

  // The answer must not already be in the question.
  const inQuestion = stems(question);
  const answerStems = [...stems(answer)];
  if (!open && answerStems.length >= 2 && answerStems.filter((s) => inQuestion.has(s)).length / answerStems.length >= 0.67) out.push("the question already contains most of the answer");
  // A short answer too, unless the question names a wrong one as well ("Paris or London").
  else if (!open && says(question, answer) && !wrong.some((w) => says(question, w))) out.push("the question already contains the answer");
  if (open && tells(question, answer, points)) out.push("the question already contains the answer: ask for the idea without saying it");

  if (open) {
    if (wrong.length) out.push("an open question (recall) takes no wrong answers");
    if (points.length < 2 || points.length > 5) out.push("an open question needs 2 to 5 key points a full answer covers");
    if (points.some((p) => p.length > STUDY_LIMITS.point)) out.push("a key point is too long: one short line each");
    if (new Set(points.map(normalizeAnswer)).size !== points.length) out.push("two key points say the same thing");
    if (answer.length > STUDY_LIMITS.answer) out.push("the answer is too long: at most a few sentences");
    if (wordCount(answer) < 6) out.push("the answer to an open question is a full sentence or two");
  } else {
    if (wrong.length !== 3) out.push("it needs exactly 3 wrong answers");
    if (answer.length > STUDY_LIMITS.choice || wrong.some((w) => w.length > STUDY_LIMITS.choice)) out.push("an answer choice is too long: about 4 to 16 words each");
    const all = [answer, ...wrong].map(normalizeAnswer);
    if (new Set(all).size !== all.length) out.push("two answer choices are the same");
    if ([answer, ...wrong].some((w) => CATCH_ALL.test(w))) out.push('no "all of the above" or "none of these"');
    // The right answer must not stand out: by its length, or by being the only careful one.
    const longest = Math.max(...wrong.map((w) => w.length), 1);
    const shortest = Math.min(...wrong.map((w) => w.length));
    if (wrong.length === 3 && answer.length > 24 && answer.length > longest * 1.3) out.push("the right answer is clearly the longest: give all four the same length and detail");
    if (wrong.length === 3 && shortest > 24 && answer.length < shortest * 0.6) out.push("the right answer is clearly the shortest: give all four the same length and detail");
    if (wrong.length === 3 && !ABSOLUTE.test(answer) && wrong.every((w) => ABSOLUTE.test(w))) out.push("every wrong answer uses a word like always, never or only, which gives them away");
    // A wrong answer that repeats the question's words while the right one does not is a clue the other way, so only the right one is checked.
    const echoes = answerStems.filter((s) => inQuestion.has(s)).length;
    const wrongEchoes = Math.max(0, ...wrong.map((w) => [...stems(w)].filter((s) => inQuestion.has(s)).length));
    if (echoes >= 2 && wrongEchoes === 0) out.push("only the right answer repeats words from the question, which gives it away");
  }
  const why = q.why?.trim() ?? "";
  if (!open) {
    if (wordCount(why) < 5) out.push("it needs a why: one or two sentences that explain the right answer and clear up the tempting mistake");
    else if (normalizeAnswer(why) === normalizeAnswer(answer)) out.push("its why only repeats the answer");
  }
  if (why.length > STUDY_LIMITS.why) out.push("the why is too long");
  const hint = q.hint?.trim() ?? "";
  if (hint) {
    if (hint.length > STUDY_LIMITS.hint) out.push("the hint is too long: one short nudge");
    if (tells(hint, answer, points)) out.push("the hint gives the answer away");
  }
  if ([question, answer, why, hint, ...wrong, ...(q.points ?? [])].some((s) => DASH.test(s))) out.push("no long dashes: use a comma, a colon or a period");
  return out;
}

export function moreProblems(m: MoreDraft): string[] {
  const out: string[] = [];
  if (!m.title?.trim() || !m.text?.trim()) out.push("it needs a title and a text");
  if (!/^https:\/\/[^\s/]+\.[^\s]+/i.test(m.url?.trim() ?? "")) out.push("it needs the https address of the page it came from");
  if (!m.source?.trim()) out.push("it needs the name of its source, such as Wikipedia or a journal");
  if ((m.title?.length ?? 0) > STUDY_LIMITS.moreTitle) out.push("the title is too long");
  if ((m.text?.length ?? 0) > STUDY_LIMITS.moreText) out.push("the text is too long: a few sentences");
  if (DASH.test(`${m.title} ${m.text}`)) out.push("no long dashes: use a comma, a colon or a period");
  return out;
}

const label = (q: QuestionDraft) => `"${(q.question ?? "").trim().slice(0, 60)}${(q.question ?? "").trim().length > 60 ? "..." : ""}"`;

function themeProblems(t: ThemeDraft, pages: Map<string, string>, adding: boolean): string[] {
  const out: string[] = [];
  if (!adding) {
    if (!t.title?.trim()) out.push("it needs a title that names the idea");
    if (!t.idea?.trim() || wordCount(t.idea) < 5) out.push("it needs the idea as one full sentence that makes a claim");
    if (!t.teach?.trim() || wordCount(t.teach) < 25) out.push("its teach is too short: explain the idea in 2 to 5 sentences, as you would to a friend");
  }
  if ((t.title?.length ?? 0) > STUDY_LIMITS.title) out.push("the title is too long: 2 to 6 words");
  if ((t.idea?.length ?? 0) > STUDY_LIMITS.idea) out.push("the idea is too long: one sentence");
  if ((t.teach?.length ?? 0) > STUDY_LIMITS.teach) out.push("the teach is too long: 2 to 5 sentences");
  if (/\s&\s|\band\b.*\band\b/.test(t.title ?? "") || /^(?:chapter|page|introduction|summary|key ideas|overview)\b/i.test(t.title?.trim() ?? "")) out.push("the title must name one idea, not a list or a part of the book");
  if (DASH.test(`${t.title} ${t.idea} ${t.teach}`)) out.push("no long dashes: use a comma, a colon or a period");
  if (UNSEEN.test(t.idea ?? "")) out.push('the idea must stand alone: no "this page" or "the text"');
  if (t.quote?.text?.trim()) {
    if (t.quote.text.length > STUDY_LIMITS.quote) out.push("the quote is too long: one sentence");
    const from = t.quote.pageId ? pages.get(t.quote.pageId) : undefined;
    const found = from !== undefined ? isVerbatim(t.quote.text, from) : [...pages.values()].some((p) => isVerbatim(t.quote!.text, p));
    if (!found) out.push("the quote is not word for word on that page: copy it exactly, or leave it out");
  }
  for (const id of t.pageIds ?? []) if (!pages.has(id)) out.push(`page ${id} is not one of this set's pages`);
  const qs = t.questions ?? [];
  if (!qs.length) out.push("it has no questions");
  if (!adding) {
    const open = qs.filter((q) => q.form === "recall").length;
    const choice = qs.length - open;
    if (choice < 3) out.push("it needs at least 3 questions with choices");
    if (open < 1) out.push("it needs 1 open question (form recall) that asks for the whole idea from memory");
    if (qs.length > 9) out.push("it has too many questions: at most 9 for one theme");
    if (choice >= 3 && new Set(qs.filter((q) => q.form !== "recall").map((q) => q.form)).size < 2) out.push("its questions are all of one form: mix why, effect, compare, example and apply");
  }
  const seen = new Set<string>();
  const answers = new Map<string, number>();
  for (const q of qs) {
    const key = normalizeAnswer(q.question ?? "");
    if (key && seen.has(key)) out.push(`question ${label(q)} is asked twice`);
    seen.add(key);
    const a = normalizeAnswer(q.answer ?? "");
    answers.set(a, (answers.get(a) ?? 0) + 1);
    if (q.form === "connect") out.push(`question ${label(q)}: connections go in link_ideas, not here`);
    if (q.pageId && !pages.has(q.pageId)) out.push(`question ${label(q)}: page ${q.pageId} is not one of this set's pages`);
    for (const p of questionProblems(q)) out.push(`question ${label(q)}: ${p}`);
  }
  if ([...answers.values()].some((n) => n > 1)) out.push("two questions have the same answer: ask about another side of the idea");
  if ((t.more?.length ?? 0) > MORE_AT_ONCE) out.push(`send at most ${MORE_AT_ONCE} items in more`);
  if (new Set((t.more ?? []).map((m) => m.url?.trim())).size !== (t.more ?? []).length) out.push("more: the same address twice");
  (t.more ?? []).forEach((m) => moreProblems(m).forEach((p) => out.push(`more "${(m.title ?? "").slice(0, 40)}": ${p}`)));
  return out;
}

/** Everything wrong with a set of lessons; empty when it can be saved. */
export function lessonsProblems(lib: Library, body: LessonsBody): string[] {
  const project = lib.projects.find((p) => p.id === body.setId);
  if (!project) return ["there is no study set with that id: call my_library for the ids"];
  if (project.sample) return ["that is a sample set: lessons are written only for the user's own sets"];
  const pages = new Map(lib.pages.filter((p) => p.projectId === project.id).map((p) => [p.id, p.text]));
  const out: string[] = [];
  if (!body.themes?.length) out.push("send at least one theme");
  if ((body.themes?.length ?? 0) > STUDY_LIMITS.themes) out.push(`send at most ${STUDY_LIMITS.themes} themes at a time`);
  if (!body.pageIds?.length) out.push("pageIds must list every page you read");
  for (const id of body.pageIds ?? []) if (!pages.has(id)) out.push(`page ${id} is not one of this set's pages`);
  if ((body.about?.text?.length ?? 0) > STUDY_LIMITS.about) out.push("about is too long: a few sentences");
  if (body.about?.text && DASH.test(body.about.text)) out.push("about: no long dashes");
  const titles = new Map(lib.lessons.filter((l) => l.projectId === project.id && l.by === "assistant").map((l) => [normalizeAnswer(l.title), l.id]));
  const written = new Set(titles.values());
  const now = new Set<string>();
  for (const t of body.themes ?? []) {
    const name = `Theme "${t.title?.trim() || t.addTo || "?"}"`;
    const adding = !!t.addTo;
    if (adding && !written.has(t.addTo!)) out.push(`${name}: addTo must be the id of a theme my_library lists for this set`);
    const key = normalizeAnswer(t.title ?? "");
    if (!adding && titles.has(key)) out.push(`${name}: this set already has it. Send addTo "${titles.get(key)}" to add questions to it`);
    if (!adding && now.has(key)) out.push(`${name} is sent twice`);
    now.add(key);
    for (const p of themeProblems(t, pages, adding)) out.push(`${name}: ${p}`);
  }
  return out;
}

export function linksProblems(lib: Library, body: LinksBody): string[] {
  // What a device's own model wrote gives way to an assistant's lessons, and a connection to it would go with it.
  const byId = new Map(lib.lessons.filter((l) => l.kind === "theme" && l.by === "assistant").map((l) => [l.id, l]));
  const out: string[] = [];
  if (!body.links?.length) out.push("send at least one connection");
  body.links?.forEach((d, i) => {
    const at = `Connection ${i + 1}`;
    const a = byId.get(d.from);
    const b = byId.get(d.to);
    if (!a || !b) return void out.push(`${at}: from and to must be theme ids from my_library`);
    if (a.projectId === b.projectId) out.push(`${at}: both themes are in the same set. Connect ideas from two different books or courses`);
    if (wordCount(d.how ?? "") < 8) out.push(`${at}: how must explain the connection in one or two full sentences that name both ideas`);
    if ((d.how?.length ?? 0) > STUDY_LIMITS.how) out.push(`${at}: how is too long: one or two sentences`);
    if (DASH.test(d.how ?? "")) out.push(`${at}: no long dashes`);
    if (d.question) for (const p of questionProblems({ ...d.question, form: "connect" })) out.push(`${at}, question ${label(d.question)}: ${p}`);
  });
  return out;
}

export function moreBodyProblems(lib: Library, body: MoreBody): string[] {
  const lesson = lib.lessons.find((l) => l.id === body.lessonId && l.kind === "theme");
  if (!lesson) return ["there is no theme with that id: call my_library for the ids"];
  const out: string[] = [];
  if (!body.items?.length && !body.questions?.length) out.push("send at least one item");
  if ((body.items?.length ?? 0) > MORE_AT_ONCE) out.push(`send at most ${MORE_AT_ONCE} items at a time`);
  (body.items ?? []).forEach((m) => moreProblems(m).forEach((p) => out.push(`"${(m.title ?? "").slice(0, 40)}": ${p}`)));
  (body.questions ?? []).forEach((q) => questionProblems(q).forEach((p) => out.push(`question ${label(q)}: ${p}`)));
  return out;
}
