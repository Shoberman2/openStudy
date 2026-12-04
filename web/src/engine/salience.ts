// "Worth Practicing First" (spec 18): pick the few ideas in a pile of new pages that are worth a first drill.
// Offline and deterministic. Every idea links back to a sentence that can be found on its source page.
import type { BuildResult, FactDraft } from "./builder";
import { buildProject, type ClassPage } from "./classbuilder";
import { isCode } from "./code";
import { centroid, cosine, tfidf, type Vec } from "./tfidf";
import type { IdeaChoice, ProjectType } from "./types";

export type StudyIdea = {
  key: string;
  /** What to learn: the term, or the key word of a sentence. */
  title: string;
  /** The source sentence it came from. */
  source: string;
  pageId: string;
  score: number;
  /** A typed answer can be asked for it (a term with a definition, or code). */
  typed: boolean;
  /** The learner starred it (spec 23). */
  starred?: boolean;
};

export type ShortlistGroup = { key: string; title: string; author?: string; type: ProjectType; pageIds: string[] };
export type Shortlist = { groupKey: string; ideas: StudyIdea[] };

const WORD = /[a-z][a-z0-9_]+/g;
const STOP = new Set("the a an and or of to in on for is are was were be by with as at it this that from which can its into than then they their there these those has have had not but".split(" "));
const words = (s: string) => (s.toLowerCase().match(WORD) ?? []).filter((w) => !STOP.has(w));

/** The phrase an idea is about: its term, or the blanked key word. */
function target(d: FactDraft): string {
  return (d.term ?? d.cloze ?? "").trim();
}

/** An idea's key (`<pageId>:<target>`), the same for a suggestion and for the draft it came from. */
export function draftKey(d: FactDraft): string | null {
  const goal = target(d);
  if (!d.pageId || !goal) return null;
  return `${d.pageId}:${isCode(goal) ? goal : goal.toLowerCase()}`;
}

/** The sentence on the page an idea came from: it holds the target and the start of the definition or statement. */
export function sourceSentence(text: string, goal: string, d: FactDraft): string | null {
  const code = isCode(goal);
  const has = (s: string, part: string) => (code ? s.includes(part) : s.toLowerCase().includes(part.toLowerCase()));
  const body = (d.definition ?? d.statement.replace(/^[^:]{1,60}:\s*/, "")).replace(/\s+/g, " ").trim();
  const lead = words(body).slice(0, 3);
  const sentences = text.split(/\n+|(?<=[.!?])\s+(?=[A-Z])/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  for (const s of sentences) {
    if (!has(s, goal)) continue;
    const ws = new Set(words(s));
    if (lead.every((w) => ws.has(w))) return s;
  }
  return null;
}

/** Score the drafts built from one group's pages. Highest first, ties broken by stable source order. */
export function rankStudyIdeas(pages: ClassPage[], drafts: FactDraft[]): StudyIdea[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const pageText = new Map(pages.map((p) => [p.id, p.text.toLowerCase()]));
  const docs = pages.map((p) => words(p.text));
  const { vecs, idf } = tfidf(docs);
  const center = centroid(vecs);
  const vecOf = (s: string): Vec => {
    const v: Vec = new Map();
    for (const w of words(s)) v.set(w, (v.get(w) ?? 0) + (idf.get(w) ?? 0));
    return v;
  };

  const seen = new Set<string>();
  const out: { idea: StudyIdea; order: number }[] = [];
  drafts.forEach((d, order) => {
    const goal = target(d);
    const page = d.pageId ? byId.get(d.pageId) : undefined;
    if (!page || !goal || goal.length > 60) return;
    // Provenance: the idea must come from a sentence on its page, so the learner can check the source.
    const statement = sourceSentence(page.text, goal, d);
    if (!statement) return;
    const key = isCode(goal) ? goal : goal.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    const typed = !!(d.term && d.definition) || isCode(goal);
    let score = typed ? 3 : 0;
    if (d.concept) score += 1;
    const lower = goal.toLowerCase();
    if (page.heading?.toLowerCase().includes(lower)) score += 2;
    const pagesWith = pages.filter((p) => (isCode(goal) ? p.text.includes(goal) : pageText.get(p.id)!.includes(lower))).length;
    score += Math.min(3, Math.max(0, pagesWith - 1));
    score += 2 * Math.max(0, cosine(vecOf(statement), center));
    out.push({ idea: { key: `${page.id}:${key}`, title: goal, source: statement, pageId: page.id, score: Math.round(score * 100) / 100, typed }, order });
  });
  return out.sort((a, b) => b.idea.score - a.idea.score || a.order - b.order).map((x) => x.idea);
}

/** Up to `limit` ideas, at most two from one page, so one dense screenshot can't take the whole list. */
export function selectStudyBite(ranked: StudyIdea[], limit = 3): StudyIdea[] {
  const perPage = new Map<string, number>();
  const picked: StudyIdea[] = [];
  for (const idea of ranked) {
    if (picked.length >= limit) break;
    const n = perPage.get(idea.pageId) ?? 0;
    if (n >= 2) continue;
    perPage.set(idea.pageId, n + 1);
    picked.push(idea);
  }
  return picked;
}

/** Pages ranked per group are capped so a huge inbox stays quick to rank. */
export const RANK_PAGE_CAP = 60;

/** Added to a starred idea's score (spec 23). */
export const STAR_BONUS = 8;

export type RankedGroup = { groupKey: string; ranked: StudyIdea[] };

/** Rank the ideas in the largest groups once; Star and Skip then only re-pick from these. */
export function rankGroups(groups: ShortlistGroup[], pagesById: Map<string, ClassPage>, maxGroups = 4): RankedGroup[] {
  const candidates = groups
    .filter((g) => g.pageIds.length)
    .slice()
    .sort((a, b) => b.pageIds.length - a.pageIds.length || a.key.localeCompare(b.key))
    .slice(0, maxGroups);
  const out: RankedGroup[] = [];
  for (const g of candidates) {
    const pages = g.pageIds.slice(0, RANK_PAGE_CAP).map((id) => pagesById.get(id)).filter((p): p is ClassPage => !!p);
    if (!pages.length) continue;
    const drafts = buildProject({ title: g.title, author: g.author, type: g.type }, pages).lessons.flatMap((l) => l.cards);
    out.push({ groupKey: g.key, ranked: rankStudyIdeas(pages, drafts) });
  }
  return out;
}

/**
 * The shortlist: the group whose top ideas score best, after the learner's choices. A skipped idea is
 * left out (the next one takes its place); a starred one gets +8. Only a group with at least one typed
 * idea can start the drill, since typing from memory is the point.
 */
export function pickShortlist(groups: RankedGroup[], choices: Record<string, IdeaChoice> = {}): Shortlist | null {
  let best: { list: Shortlist; total: number } | null = null;
  for (const g of groups) {
    const order = new Map(g.ranked.map((i, n) => [i.key, n]));
    const adjusted = g.ranked
      .filter((i) => choices[i.key]?.d !== "skip")
      .map((i) => (choices[i.key]?.d === "star" ? { ...i, score: i.score + STAR_BONUS, starred: true } : i))
      .sort((a, b) => b.score - a.score || order.get(a.key)! - order.get(b.key)!);
    const ideas = selectStudyBite(adjusted);
    if (!ideas.some((i) => i.typed)) continue;
    const total = ideas.reduce((s, i) => s + i.score, 0);
    if (!best || total > best.total) best = { list: { groupKey: g.groupKey, ideas }, total };
  }
  return best?.list ?? null;
}

/** The shortlist for an inbox (spec 18): rank the largest groups and keep the one whose top ideas score best. */
export function buildShortlist(groups: ShortlistGroup[], pagesById: Map<string, ClassPage>, maxGroups = 4, choices: Record<string, IdeaChoice> = {}): Shortlist | null {
  return pickShortlist(rankGroups(groups, pagesById, maxGroups), choices);
}

const norm = (s?: string) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Leaves out cards for ideas the learner skipped (spec 23). A card matches by its idea key, or, when
 * another builder wrote it (Smart Organize), when it is on the same page and is about the skipped
 * idea: its term, answer or concept is that idea, or its statement starts with it ("A stack is ...").
 */
export function withoutSkipped(result: BuildResult, choices: Record<string, IdeaChoice> = {}): BuildResult {
  const byPage = new Map<string, string[]>();
  for (const [key, c] of Object.entries(choices)) {
    const i = key.indexOf(":");
    if (c.d !== "skip" || i <= 0) continue;
    byPage.set(key.slice(0, i), [...(byPage.get(key.slice(0, i)) ?? []), key.slice(i + 1)]);
  }
  if (!byPage.size) return result;
  const about = (d: FactDraft, goal: string) => {
    if (isCode(goal)) return [d.term, d.answer, d.concept, d.cloze].some((x) => x?.trim() === goal) || d.statement.trimStart().startsWith(goal);
    const g = norm(goal);
    if (!g) return false;
    if ([d.term, d.answer, d.concept, d.cloze].some((x) => norm(x) === g)) return true;
    // `norm` leaves only letters, digits and spaces, so the idea is safe to put in a pattern.
    return new RegExp(`^(?:(?:a|an|the) )?${g}(?: |$)`, "u").test(norm(d.statement));
  };
  const skipped = (d: FactDraft) => {
    const goals = d.pageId ? byPage.get(d.pageId) : undefined;
    return !!goals && (goals.includes((draftKey(d) ?? "").slice(d.pageId!.length + 1)) || goals.some((g) => about(d, g)));
  };
  const lessons = result.lessons
    .map((l) => ({ ...l, cards: l.cards.filter((c) => !skipped(c)) }))
    .filter((l) => l.cards.length || l.pictures?.length);
  return { ...result, lessons };
}

