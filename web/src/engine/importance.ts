// What is worth studying in a book (spec 44). Offline and deterministic.
// Pages: a book's copyright page, table of contents, praise, acknowledgments, notes, bibliography,
// index and "about the author" are not its ideas, so no card is made from them.
// Sentences: lines that only point elsewhere (the next chapter, a reference, thanks) are dropped;
// definitions, principles, numbered ideas and causes rank above stories, dialogue and questions.
import { wordCount } from "./text";

export type PageRole = "body" | "front" | "contents" | "index" | "notes" | "praise" | "thanks" | "about";

const count = (text: string, re: RegExp) => (text.match(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`)) ?? []).length;
const hits = (text: string, res: RegExp[]) => res.filter((r) => r.test(text)).length;

// The copyright page.
const FRONT = [
  /\bcopyright\b|©/i,
  /\ball rights reserved\b/i,
  /\bISBN\b/,
  /\blibrary of congress\b/i,
  /\bprinted in (the )?[A-Z]/,
  /\bfirst (published|edition|printing)\b/i,
  /\bno part of this (book|publication|work)\b/i,
  /\bcataloging[- ]in[- ]publication\b/i,
  /\b(an )?imprint of\b/i,
  /\b10 9 8 7 6 5 4 3 2 1\b|\b1 3 5 7 9 10 8 6 4 2\b/,
];
const HEADING: [PageRole, RegExp][] = [
  ["contents", /^(table of )?contents\b/i],
  ["index", /^index\b/i],
  ["notes", /^(notes|endnotes|bibliography|references|sources|works cited|further reading)\b/i],
  ["praise", /^(advance )?praise for\b/i],
  ["thanks", /^acknowledge?ments\b/i],
  ["about", /^about the authors?\b/i],
];
// Marks of a reference: a history page has years, but not page ranges, journals and "ibid" too.
const CITATION = [/\b(1[5-9]|20)\d{2}\b/, /\bpp?\. ?\d/, /\bibid\b/i, /\bet al\b/i, /\b(University|Press|Journal|Proceedings|Quarterly|Review of)\b/, /https?:\/\/|\bdoi:/i, /\bvol\. ?\d/i];
const PRAISE = /\b(author of|bestselling|best-selling|New York Times|Washington Post|Wall Street Journal|a must[- ]read|riveting|captivating|page[- ]turner)\b/i;
const ATTRIBUTION = /[—–] ?[A-Z][a-z]+ [A-Z]/;
// Thanking people for the book, not gratitude as a subject ("Saying thank you lifts your mood" stays).
const ACK = /\b(grateful|indebted|thankful) to\b|\bthanks? (also )?(go(es)? )?to (my|our|the)\b|\b(I|we) (also )?(want to |would like to )?thank\b|\bmy (editor|agent|publisher)\b/i;

/**
 * What a page of a book is: its ideas (`body`) or a part around them. Decided from the page's own
 * wording (and its running header), so the same page is always read the same way.
 */
export function pageRole(text: string, heading?: string): PageRole {
  const body = text.trim();
  const start = `${heading ?? ""}\n${body.slice(0, 80)}`
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const [role, re] of HEADING) if (start.some((l) => re.test(l))) return role;
  if (hits(body, FRONT) >= 2) return "front";
  const n = Math.max(1, wordCount(body));
  const sentenceEnds = count(body, /[a-z][.!?]["”’)]?(\s|$)/);
  // A list of entries with page numbers: an index ("habit loop, 19-21, 47") or a table of contents.
  const indexEntries = count(body, /[a-z)\]],? \d{1,4}(?:[-–]\d{1,4})?(?=[,;\s]|$)/i);
  const pageNumbers = count(body, /(?:^|\s)\d{1,3}(?=\s|$)/);
  if (indexEntries >= 8 && indexEntries / n > 0.12 && sentenceEnds / n < 0.03) return "index";
  if (pageNumbers >= 5 && pageNumbers / n > 0.08 && sentenceEnds / n < 0.03) return "contents";
  const citations = CITATION.reduce((sum, re) => sum + count(body, re), 0);
  if (citations >= 8 && citations / n > 0.06 && hits(body, CITATION) >= 3) return "notes";
  if (count(body, PRAISE) >= 2 && count(body, ATTRIBUTION) >= 2) return "praise";
  if (count(body, ACK) >= 4) return "thanks";
  return "body";
}

/**
 * The pages to study from: the body pages. When no page is a body page (a single photo of a
 * contents page, say), every page is kept, so nothing that built before stops building.
 */
export function studyPages<P extends { text: string; header?: string; heading?: string }>(pages: P[]): P[] {
  const body = pages.filter((p) => pageRole(p.text, p.heading ?? p.header) === "body");
  return body.length ? body : pages;
}

// Lines that only point somewhere else.
const DROP = [
  /https?:\/\/|www\.|\S+@\S+\.\w/i,
  /\ball rights reserved\b|\bISBN\b|\bcopyright\b/i,
  /\bibid\b|\bop\. cit\b|\bpp?\. ?\d/i,
  ACK,
  /\b(in|over) the (next|following|coming|previous|last) (chapter|section|part|few chapters)\b/i,
  /\b(we|I)('ll| will| shall) (now )?(look at|explore|see|discuss|examine|turn to|return to|cover|begin|dive into|get to)\b/i,
  /\b(see|as we saw in|as discussed in|as I mentioned in) (chapter|part|section|figure|table) \w+/i,
];
// What a reader should come away with.
/** "Deliberate practice is the habit of ...", "Feedback refers to ...": the term being defined. */
export const DEFINED_TERM = /^((?:[A-Z][a-z-]+|[a-z-]+)(?: [a-z-]+){0,3}) (?:is|are) (?:defined as|called|known as|the (?:process|practice|idea|principle|ability|tendency|study|habit|act|state) of)\b|^((?:[A-Z][a-z-]+)(?: [a-z-]+){0,3}) (?:refers? to|means)\b/;
const DEFINITION = /\b(is|are) (defined as|called|known as|termed)\b|\brefers? to\b|\bis (the|a) (process|practice|idea|principle|ability|tendency|study|habit|act|state) of\b|\b\w+ means\b/i;
const PRINCIPLE =
  /\bthe (key|main|most important|central|core|real|biggest|fundamental|first|second|third|final) (idea|point|lesson|principle|rule|reason|step|insight|truth|thing|factor|question|takeaway)\b|\b(in short|in other words|the point is|the bottom line|to sum up|in summary|the lesson is|remember that|the truth is|the secret is)\b/i;
const NUMBERED = /\bthere are (two|three|four|five|six|seven|eight|nine|ten|\d+) (main |key |basic |simple |common )?[a-z]+/i;
const CAUSE = /\b(because|therefore|as a result|leads? to|lead to|causes?|results? in|which is why|so that|depends on)\b/i;
// What illustrates or sets up an idea, rather than stating it.
const STORY = /^(I remember|When I was|One (day|morning|afternoon|evening|night)|Years ago|A few (years|months|weeks) ago|Last (year|month|week|summer|winter)|Once upon)\b/i;
const DIALOGUE = /^["“]|["”],? (he|she|they|I|we) (said|asked|told|replied|whispered|shouted)\b|\b(said|asked|replied)[,:]? ["“]/i;

/**
 * How much a sentence is worth studying, as a factor on its ranking: 0 drops it (it only points
 * elsewhere, or asks a question), below 1 for stories and dialogue (used only to fill a lesson with
 * too few ideas), above 1 for definitions, principles, numbered ideas and causes. At most 2.
 */
export function sentenceWeight(sentence: string): number {
  const s = sentence.trim();
  if (DROP.some((r) => r.test(s))) return 0;
  let w = 1;
  if (STORY.test(s)) w *= 0.6;
  if (DIALOGUE.test(s)) w *= 0.5;
  // A question in a book sets up its answer; the answer is the card.
  if (/\?["”’)]*$/.test(s)) return 0;
  if (DEFINITION.test(s)) w *= 1.6;
  if (PRINCIPLE.test(s)) w *= 1.5;
  if (NUMBERED.test(s)) w *= 1.4;
  if (CAUSE.test(s)) w *= 1.2;
  return Math.min(2, Math.round(w * 100) / 100);
}
