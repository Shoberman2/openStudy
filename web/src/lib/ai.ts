"use client";

import { isNotesExport, type NotesExport } from "@/engine/applenotes";
import { buildOffline, type BuildResult } from "@/engine/builder";
import { CATEGORY_NAMES } from "@/engine/categories";
import { localAnswer, retrieve, type Passage } from "@/engine/ask";
import { buildProject, wordLessons, type ClassPage } from "@/engine/classbuilder";
import { isBodyPage, studyPages } from "@/engine/importance";
import { withPictures } from "@/engine/pictures";
import { groupPages, orderByPageNumber, type GroupPage, type SuggestedGroup } from "@/engine/grouping";
import type { Page, Profile, ProjectType } from "@/engine/types";
import type { WrittenConcept } from "@/engine/written";
import { accessToken } from "./auth";

let health: Promise<{ ai: boolean; notes: boolean; account: boolean }> | null = null;
/** When the last health check failed or timed out: it is asked again a minute later, not never. */
let healthFailedAt = 0;

function getHealth() {
  if (health && healthFailedAt && Date.now() - healthFailedAt > 60_000) health = null;
  if (!health) {
    healthFailedAt = 0;
    health = fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(10_000) })
      .then((r) => {
        if (!r.ok) throw new Error(`health ${r.status}`);
        return r.json();
      })
      .then((j: { ai?: boolean; notes?: boolean; account?: boolean }) => ({ ai: !!j.ai, notes: !!j.notes, account: !!j.account }))
      .catch(() => {
        healthFailedAt = Date.now();
        return { ai: false, notes: false, account: false };
      });
  }
  return health;
}

/** Served from this computer (a developer's own server), the only place AI may run without an account. */
const onThisComputer = () => typeof location !== "undefined" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

/** AI needs a signed-in account here (spec 30): anywhere but this computer, and here when the server says so. */
const needsAccount = async () => !onThisComputer() || (await getHealth()).account;

/** Tokens the server turned down (a session signed out elsewhere) are never sent again; a new sign-in brings a new one. */
const rejected = new Set<string>();
const usableToken = async () => {
  const t = await accessToken().catch(() => null);
  return t && !rejected.has(t) ? t : null;
};

export function smartOrganizeOn(): Promise<boolean> {
  return getHealth().then((h) => h.ai);
}

/**
 * Whether AI works for this learner now (spec 30): "off" when the server has no model, "sign_in" when it
 * needs an account and none is signed in, else "on".
 */
export async function aiAccess(): Promise<"on" | "sign_in" | "off"> {
  if (!(await smartOrganizeOn())) return "off";
  if ((await needsAccount()) && !(await usableToken())) return "sign_in";
  return "on";
}

// After the server says no (spec 30), this tab stops asking: until the server's next day (UTC) once the
// account used its AI for the day, ten minutes when the site paused AI. A shorter pause never
// shortens a longer one. The wait is kept on the device clock and on the tab's own clock, and ends when
// either says it is over: a device clock set back, or a computer asleep, does not stretch it.
let quietWall = 0;
let quietTab = 0;
const quietFor = (ms: number) => {
  quietWall = Math.max(quietWall, Date.now() + ms);
  quietTab = Math.max(quietTab, performance.now() + ms);
};
const quiet = () => Date.now() < quietWall && performance.now() < quietTab;
const nextUtcDay = () => {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};

/** True when this web app runs locally on a Mac with Apple Notes access turned on (spec 9.2). */
export function localNotesOn(): Promise<boolean> {
  return getHealth().then((h) => h.notes);
}

/** Every Apple Note via the local route, or why it failed. */
export async function fetchLocalNotes(): Promise<NotesExport | "permission" | "failed"> {
  try {
    const r = await fetch("/api/notes", { cache: "no-store" });
    if (r.status === 403) return "permission";
    if (!r.ok) return "failed";
    const j: unknown = await r.json();
    return isNotesExport(j) ? j : "failed";
  } catch {
    return "failed";
  }
}

/**
 * One AI request with the account's token. `sent: false` when it was not sent at all (signed out, or
 * this tab is waiting after a limit); `data` is null on any failure, so callers use the offline engine.
 */
async function ask<T>(url: string, body: unknown, signal?: AbortSignal): Promise<{ sent: false } | { sent: true; data: T | null }> {
  try {
    if (quiet()) return { sent: false };
    const token = await usableToken();
    // AI needs an account (spec 30): signed out, the offline engine does the work without a request.
    if ((await needsAccount()) && !token) return { sent: false };
    // Another request may have hit a limit while this one waited for its token.
    if (quiet()) return { sent: false };
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const r = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal });
    if (!r.ok) {
      const no = (await r.json().catch(() => null)) as { error?: string; retryIn?: number } | null;
      // Until the end of the day the server counted on, timed from now, so this device's clock does not matter.
      if (no?.error === "ai_limit") quietFor(typeof no.retryIn === "number" && Number.isFinite(no.retryIn) ? no.retryIn * 1000 : nextUtcDay() - Date.now());
      else if (no?.error === "ai_paused") quietFor(10 * 60_000);
      else if (no?.error === "sign_in" && token) rejected.add(token);
      return { sent: true, data: null };
    }
    return { sent: true, data: (await r.json()) as T };
  } catch {
    return { sent: true, data: null };
  }
}

/** One AI request; null when it was not sent or failed, so callers use the offline engine. */
async function post<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T | null> {
  const r = await ask<T>(url, body, signal);
  return r.sent ? r.data : null;
}

/** Smart organize when the server has a key, else the offline grouping. */
export async function suggestGroups(all: GroupPage[], shelfCategories: string[] = []): Promise<{ groups: SuggestedGroup[]; smart: boolean }> {
  // Word lists never need the model: they always form the Words group (spec 10.2).
  const wordPages = all.filter((p) => p.words?.length && !p.suggestedTitle);
  if (wordPages.length && wordPages.length < all.length) {
    const rest = await suggestGroups(all.filter((p) => !wordPages.includes(p)), shelfCategories);
    return { groups: [...groupPages(wordPages), ...rest.groups], smart: rest.smart };
  }
  const pages = all;
  const offline = () => ({ groups: groupPages(pages), smart: false });
  // Pages with an exact Notes title never need the model.
  if (!pages.length || pages.every((p) => p.suggestedTitle)) return offline();
  if (!(await smartOrganizeOn())) return offline();
  // Sets named by a folder or album keep their pages (spec 47): only the other pages go to the model.
  if (pages.some((p) => p.setFrom)) {
    const rest = await suggestGroups(pages.filter((p) => !p.setFrom), shelfCategories);
    // The model did not sort them: every page is grouped offline together, as without Smart Organize.
    if (!rest.smart) return offline();
    // The model's sets are keyed "ai0", "ai1"..., apart from the offline keys.
    return { groups: [...groupPages(pages.filter((p) => p.setFrom)), ...rest.groups], smart: true };
  }
  // The route sorts up to 400 pages per call; a whole Notes library is chunked and merged by title.
  type AiGroup = { title: string; author?: string; pageIds: string[]; type?: ProjectType; category?: string };
  const merged = new Map<string, AiGroup>();
  const categories = new Set([...shelfCategories, ...CATEGORY_NAMES]);
  for (let i = 0; i < pages.length; i += 300) {
    const chunk = pages.slice(i, i + 300);
    const r = await post<{ groups: AiGroup[] }>("/api/sort", {
      pages: chunk.map((p) => ({ id: p.id, header: p.header ?? p.heading, source: p.sourceName, folder: p.folder, text: p.text.slice(0, 700) })),
      categories: [...categories],
    });
    if (!r?.groups?.length) return offline();
    for (const g of r.groups) {
      const k = g.title.trim().toLowerCase();
      const hit = merged.get(k);
      if (hit) hit.pageIds.push(...g.pageIds);
      else merged.set(k, { ...g, pageIds: [...g.pageIds] });
      if (g.category) categories.add(g.category);
    }
  }
  const res = { groups: [...merged.values()] };
  const offlineGroups = groupPages(pages);
  const like = (ids: string[]) => offlineGroups.find((g) => g.pageIds.some((id) => ids.includes(id)));
  const byId = new Map(pages.map((p) => [p.id, p]));
  return {
    groups: res.groups.map((g, i) => ({
      key: `ai${i}`,
      title: g.title,
      author: g.author,
      pageIds: orderByPageNumber(g.pageIds.map((id) => byId.get(id)).filter((p): p is GroupPage => !!p)).map((p) => p.id),
      type: g.type ?? like(g.pageIds)?.type,
      category: g.category?.trim() || like(g.pageIds)?.category,
    })),
    smart: true,
  };
}

export async function buildLessons(
  project: { title: string; author?: string; type?: ProjectType },
  pages: ClassPage[],
  profile: Profile,
): Promise<{ result: BuildResult; smart: boolean }> {
  const offline = () => ({ result: buildProject(project, pages), smart: false });
  if (!(await smartOrganizeOn())) return offline();
  // Word lists always build offline from their entries; only the rest goes to the model.
  const wordPages = pages.filter((p) => p.words?.length);
  if (wordPages.length) {
    const rest = pages.filter((p) => !p.words?.length);
    const other = rest.length ? await buildLessons(project, rest, profile) : { result: { lessons: [], quotes: [] }, smart: false };
    return { result: { lessons: [...wordLessons(wordPages), ...other.result.lessons], quotes: other.result.quotes }, smart: other.smart };
  }
  // A book's copyright page, contents, notes or index is not sent to be built from (spec 44).
  const study = project.type === "class" ? pages : studyPages(pages);
  const res = await post<BuildResult>("/api/build", {
    project: { title: project.title, author: project.author, type: project.type },
    pages: study.map((p) => ({ id: p.id, text: [p.heading, p.text].filter(Boolean).join("\n") })),
    profile: { goals: profile.goals, practice: profile.practice },
    wantQuotes: true,
  });
  if (!res?.lessons?.length) return offline();
  // Keep offline verbatim excerpts as quote candidates too.
  const off = project.type === "class" ? { quotes: [] } : buildOffline(project, pages);
  const seen = new Set(res.quotes.map((q) => q.text.toLowerCase()));
  const quotes = [...res.quotes, ...off.quotes.filter((q) => !seen.has(q.text.toLowerCase()))].slice(0, 20);
  // A photo of a book's copyright page or contents gives no picture card, even alone (spec 44).
  return { result: withPictures({ lessons: res.lessons, quotes }, project.type === "class" ? pages : pages.filter(isBodyPage)), smart: true };
}

/** Read an image with Claude vision (spec 8.2). Returns null when unavailable so callers fall back to OCR. */
export async function readImageSmart(canvas: HTMLCanvasElement): Promise<{ text: string; heading?: string } | null> {
  if (!(await smartOrganizeOn())) return null;
  const scale = Math.min(1, 1600 / Math.max(canvas.width, canvas.height));
  const c = document.createElement("canvas");
  c.width = Math.round(canvas.width * scale);
  c.height = Math.round(canvas.height * scale);
  c.getContext("2d")!.drawImage(canvas, 0, 0, c.width, c.height);
  const image = c.toDataURL("image/jpeg", 0.85).split(",")[1];
  const res = await post<{ text?: string; heading?: string }>("/api/read", { image, mediaType: "image/jpeg" });
  if (!res?.text?.trim()) return null;
  return { text: res.text, heading: res.heading || undefined };
}

/**
 * Fill in missing word-list definitions with smart organize (spec 10.2). Returns the pages with
 * definitions added and how many were defined; on any failure the pages come back unchanged.
 */
export async function smartDefine(pages: Page[]): Promise<{ pages: Page[]; count: number }> {
  const missing = [...new Set(pages.flatMap((p) => (p.words ?? []).filter((w) => !w.definition).map((w) => w.term)))];
  if (!missing.length || !(await smartOrganizeOn())) return { pages, count: 0 };
  const found = new Map<string, string>();
  for (let i = 0; i < missing.length; i += 80) {
    const r = await post<{ definitions: { term: string; definition: string }[] }>("/api/define", { words: missing.slice(i, i + 80) });
    for (const d of r?.definitions ?? []) if (d.term && d.definition?.trim()) found.set(d.term.toLowerCase(), d.definition.trim());
  }
  if (!found.size) return { pages, count: 0 };
  let count = 0;
  const out = pages.map((p) =>
    p.words?.some((w) => !w.definition && found.has(w.term.toLowerCase()))
      ? {
          ...p,
          words: p.words.map((w) => {
            const d = w.definition ? undefined : found.get(w.term.toLowerCase());
            if (!d) return w;
            count++;
            return { ...w, definition: d };
          }),
        }
      : p,
  );
  return { pages: out, count };
}

export type AskResult = { smart: true; answer: string; citations: Passage[] } | { smart: false; grounded: boolean; passages: Passage[]; fallback: boolean };

/**
 * Ask a question about some pages (spec 10.7). Smart when the model gives a grounded, cited answer;
 * otherwise the closest passages from the notes. `grounded: false` means nothing matched at all.
 */
export async function askNotes(question: string, pages: { id: string; title: string; text: string }[]): Promise<AskResult> {
  // `fallback`: the model was asked but its answer was not grounded in the notes.
  const offline = (fallback = false): AskResult => {
    const passages = localAnswer(question, pages);
    return { smart: false, grounded: passages.length > 0, passages, fallback };
  };
  const top = retrieve(question, pages);
  if (!top.length || !(await smartOrganizeOn())) return offline();
  const sent = await ask<{ answer: string; grounded: boolean; citations: { pageId: string; quote: string }[] }>("/api/ask", {
    question,
    pages: top.map(({ page }) => ({ id: page.id, title: page.title, text: page.text.slice(0, 3000) })),
  });
  // Not asked at all (signed out, or this tab is waiting after a limit): the offline answer, as with AI off.
  if (!sent.sent) return offline();
  const r = sent.data;
  if (!r?.grounded || !r.citations?.length) return offline(true);
  return { smart: true, answer: r.answer, citations: r.citations.map((c) => ({ pageId: c.pageId, text: c.quote })) };
}

/** Concept questions for a lesson's cards from the server (spec 13.6); null when there is no model or it failed. */
export async function writeConcepts(
  lesson: { title: string },
  project: { title: string; type?: ProjectType },
  cards: { id: string; text: string; pageId?: string }[],
  pages: { id: string; text: string }[] = [],
): Promise<WrittenConcept[] | null> {
  if (!cards.length) return null;
  // 25 seconds for the whole attempt, the health check included; a request still out then is stopped.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 25_000);
  const timedOut = new Promise<null>((r) => stop.signal.addEventListener("abort", () => r(null)));
  const attempt = (async () => {
    if (!(await smartOrganizeOn())) return null;
    const res = await post<{ cards: WrittenConcept[] }>("/api/questions", { lesson, project, cards, pages }, stop.signal);
    return res?.cards ?? null;
  })();
  try {
    return await Promise.race([attempt, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
