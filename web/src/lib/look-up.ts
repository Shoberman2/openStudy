"use client";

// Look It Up (spec 54.7): asks Wikipedia, Open Library and Crossref from this browser, all at the same
// time. Only the search words go out: no account data, no key, no cookies and no address of this page.
import { crossrefSearch, isBusy, openLibrarySearch, readCrossref, readOpenLibrary, readTitles, readWikipedia, relevant, wikipediaPages, wikipediaSearch, wikipediaTitles, withoutAuthor } from "@/engine/lookup-online";
import type { MoreDraft } from "@/engine/study";

/** Crossref often takes several seconds; past this a source counts as not answering. */
const WAIT_MS = 12_000;
const RETRY_MS = 1500;

export const GROUPS = ["explained", "books", "research"] as const;
export type LookupGroup = (typeof GROUPS)[number];
/** What one source gave, or null when it did not answer. */
export type GroupAnswer = MoreDraft[] | null;
export type Ask = (url: string) => Promise<unknown>;

const ask =
  (signal: AbortSignal): Ask =>
  async (url) => {
    const res = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
    if (!res.ok) throw new Error(`${res.status}`);
    return res.json();
  };

/** Wikipedia's search is sometimes too busy: then the titles come from its lighter search, and once more from the full one. */
export async function explained(q: string, get: Ask, wait: (ms: number) => Promise<void>): Promise<GroupAnswer> {
  const first = await get(wikipediaSearch(q));
  if (!isBusy(first)) return readWikipedia(first);
  const titles = await get(wikipediaTitles(q)).then(readTitles, () => []);
  if (titles.length) {
    const pages = await get(wikipediaPages(titles));
    if (!isBusy(pages)) return readWikipedia(pages);
  }
  await wait(RETRY_MS);
  const again = await get(wikipediaSearch(q));
  return isBusy(again) ? null : readWikipedia(again);
}

/**
 * Asks with the words as they stand, author included, then without the author when none of it fits. Only what
 * shares a word with the search is shown, unless nothing does (a misspelled name).
 */
async function bestOf(q: string, author: string | undefined, about: (q: string) => string, get: (q: string) => Promise<GroupAnswer>): Promise<GroupAnswer> {
  const all = await get(q);
  const fits = relevant(all ?? [], about(q));
  if (fits.length) return fits;
  const alone = withoutAuthor(q, author);
  if (!alone) return all;
  const again = await get(alone);
  if (!again) return all && [];
  const found = relevant(again, alone);
  return found.length ? found : again;
}

/** The set the words are looked up for: its author's other books stand in when the words together name none. */
export type LookupSet = { title?: string; author?: string };

export async function books(q: string, get: Ask, set: LookupSet = {}): Promise<GroupAnswer> {
  const found = readOpenLibrary(await get(openLibrarySearch(q)), q, set.title);
  // Only words the learner sees in the field are sent: the author is asked for when they are in it.
  const author = set.author?.trim();
  if (found.length || !author || !q.toLowerCase().includes(author.toLowerCase()) || q.trim().length === author.length) return found;
  return readOpenLibrary(await get(openLibrarySearch(author, 6)), author, set.title);
}

const SOURCES: Record<LookupGroup, (q: string, get: Ask, wait: (ms: number) => Promise<void>, set: LookupSet) => Promise<GroupAnswer>> = {
  explained: (q, get, wait, set) => bestOf(q, set.author, (x) => x, (x) => explained(x, get, wait)),
  books: (q, get, _wait, set) => books(q, get, set),
  // A paper has to be about the idea: the author's name alone finds the parts of the book itself.
  research: (q, get, _wait, set) => bestOf(q, set.author, (x) => withoutAuthor(x, set.author) || x, async (x) => readCrossref(await get(crossrefSearch(x)))),
};

/**
 * Looks the words up in all three. Each group is handed over as soon as its source has answered, so a slow
 * or silent one holds nothing back. Resolves with how many were found; an aborted search hands over nothing.
 */
export async function lookUpOnline(q: string, set: LookupSet, onGroup: (group: LookupGroup, answer: GroupAnswer) => void, stop: AbortSignal): Promise<number> {
  const counts = await Promise.all(
    GROUPS.map(async (group) => {
      const late = new AbortController();
      const end = () => late.abort();
      stop.addEventListener("abort", end);
      const timer = setTimeout(end, WAIT_MS);
      const wait = (ms: number) =>
        new Promise<void>((done, fail) => {
          const t = setTimeout(done, ms);
          late.signal.addEventListener("abort", () => (clearTimeout(t), fail(new Error("stopped"))));
        });
      const answer = await SOURCES[group](q, ask(late.signal), wait, set).catch(() => null);
      clearTimeout(timer);
      stop.removeEventListener("abort", end);
      if (!stop.aborted) onGroup(group, answer);
      return answer?.length ?? 0;
    }),
  );
  return counts.reduce((a, b) => a + b, 0);
}
