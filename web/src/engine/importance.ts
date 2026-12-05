// What is worth studying in a book (spec 44). Offline and deterministic.
// Pages: a book's copyright page, table of contents, praise, acknowledgments, notes, bibliography,
// index and "about the author" are not its ideas, so no card is made from them.
// Sentences: lines that only point elsewhere (the next chapter, a reference, thanks) are dropped, and a
// claim loses the reference in front of it ("As we saw in Chapter 1, ..."); definitions, principles,
// numbered ideas and causes rank above stories, dialogue and questions.
import { STOPWORDS, wordCount } from "./text";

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
// Marks of a reference: a history page has years, but not page ranges, journals and "ibid" too.
const CITATION = [/\b(1[5-9]|20)\d{2}\b/, /\bpp?\. ?\d/, /\bibid\b/i, /\bet al\b/i, /\b(University|Press|Journal|Proceedings|Quarterly|Review of)\b/, /https?:\/\/|\bdoi:/i, /\bvol\. ?\d/i];
// A citation inside a sentence, "(Miller et al., 1872; Carter, 1881, p. 42)", is part of the prose, not a
// note. Found in one pass over each parenthesis, so text without its closing mark cannot stall a page.
const PAREN = /\(([^()]{1,300})\)/g;
// One reference: a name (with "et al." or a second name), a year, maybe a page. "(signed in June 1919)" is not one.
const REFERENCE = /^\s*(?:see |cf\.? |e\.g\.,? )?[A-Z][\p{L}'’-]+(?: et al\.?| (?:and|&) [A-Z][\p{L}'’-]+)?,? (?:1[5-9]|20)\d{2}[a-z]?(?:, ?pp?\. ?\d+(?:[-–]\d+)?)?\s*$/u;
const isCitation = (inner: string) => inner.split(";").every((part) => REFERENCE.test(part));
/** The text without its in-sentence citations. */
export const withoutCitations = (text: string) => text.replace(PAREN, (all, inner: string) => (isCitation(inner) ? "" : all)).replace(/\s+([.,;:!?])/g, "$1");
const PRAISE = /\b(author of|bestselling|best-selling|New York Times|Washington Post|Wall Street Journal|a must[- ]read|riveting|captivating|page[- ]turner)\b/i;
const ATTRIBUTION = /[—–] ?[A-Z][a-z]+ [A-Z]/;
// Thanking people for the book, not gratitude as a subject ("Saying thank you lifts your mood" and
// "Thanks to the printing press, books became cheap" stay).
const ACK =
  /\b(I|we)('m| am| are)? (also |deeply |especially |forever |most |so |truly )*(grateful|indebted|thankful) to\b|\b(deeply|especially|forever|truly) (grateful|indebted|thankful) to\b|\bthanks (also )?(go(es)? )?to (my|our)\b|\b(I|we) (also )?(want to |would like to )?thank\b|\bmy (editor|agent|publisher)\b/i;
const ABOUT = /\b(lives|lived) (in|with)\b|\b(is|was) (a|an|the) ([a-z-]+ ){0,2}(author|writer|journalist|professor|scientist|teacher|researcher|editor|psychologist|historian|economist|founder|director|physician)\b|\bauthor of\b|\b(his|her|their) (first|second|previous|latest|new) book\b/i;

// A page's own wording that it is one of the parts around a book's ideas. Each heading counts only with
// a sign in the text too, so a chapter headed "Sources of Error" or "Index Funds" is still read.
const HEADING: [PageRole, RegExp, (t: Signals) => boolean][] = [
  ["contents", /^(table of )?contents\b/i, (t) => t.pageNumbers >= 3 && t.rising && !t.prose],
  ["index", /^index\b/i, (t) => t.indexEntries >= 3 && t.runs >= 1 && t.median >= 10 && !t.prose],
  ["notes", /^(notes|endnotes|bibliography|references|sources|works cited|further reading)\b/i, (t) => t.citations >= 3 && t.citationKinds >= 2 && !t.prose],
  ["praise", /^(advance )?praise for\b/i, (t) => t.praise >= 1 || t.attributions >= 1],
  ["thanks", /^acknowledge?ments\b/i, (t) => t.thanks >= 1],
  ["about", /^about the authors?\b/i, (t) => t.about >= 1],
];

type Signals = {
  pageNumbers: number;
  /** Page numbers of 10 or more that go up, as a table of contents' do. */
  rising: boolean;
  indexEntries: number;
  runs: number;
  /** The middle of the page's numbers: an index points to pages, a recipe counts small amounts. */
  median: number;
  citations: number;
  citationKinds: number;
  /** Mostly full sentences: a page that reads as prose is not a list of references or pages. */
  prose: boolean;
  praise: number;
  attributions: number;
  thanks: number;
  about: number;
};

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = xs.slice().sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
function rises(xs: number[]): boolean {
  const big = xs.filter((x) => x >= 10);
  if (big.length < 3) return false;
  let up = 0;
  for (let i = 1; i < big.length; i++) if (big[i] >= big[i - 1]) up++;
  return up / (big.length - 1) >= 0.8;
}

/**
 * What a page of a book is: its ideas (`body`) or a part around them. Decided from the page's own
 * wording (and its running header), so the same page is always read the same way.
 */
export function pageRole(text: string, heading?: string): PageRole {
  const body = text.trim();
  const n = Math.max(1, wordCount(body));
  const prose = withoutCitations(body);
  const sentenceEnds = count(prose, /[a-z][.!?]["”’)]?(\s|$)/);
  const titled = [...body.matchAll(/(?:^|\s)(\d{1,3})(?=\s+[A-Z0-9]|\s*$)/g)].map((m) => Number(m[1]));
  const t: Signals = {
    // A table of contents: page numbers before the next title ("Feedback That Teaches 45 Part Two"),
    // going up, not quantities ("2 cups rice", "Flour 2 Cups Sugar 1 Cup").
    pageNumbers: titled.length,
    rising: rises(titled),
    // An index: entries with page numbers ("habit loop, 19-21, 47"), with runs and ranges of them.
    indexEntries: count(body, /[a-z)\]],? \d{1,4}(?:[-–]\d{1,4})?(?=[,;\s]|$)/i),
    runs: count(body, /\b\d{1,4}[-–]\d{1,4}\b|\b\d{1,4}, \d{1,4}\b/),
    median: median((body.match(/\b\d{1,4}\b/g) ?? []).map(Number)),
    citations: CITATION.reduce((s, re) => s + count(prose, re), 0),
    citationKinds: hits(prose, CITATION),
    prose: sentenceEnds / n >= 0.05,
    praise: count(body, PRAISE),
    attributions: count(body, ATTRIBUTION),
    thanks: count(body, ACK),
    about: count(body, ABOUT),
  };
  const start = `${heading ?? ""}\n${body.slice(0, 80)}`
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const [role, re, sign] of HEADING) if (start.some((l) => re.test(l)) && sign(t)) return role;
  if (hits(body, FRONT) >= 2) return "front";
  if (t.indexEntries >= 8 && t.indexEntries / n > 0.12 && t.runs >= 3 && t.median >= 10 && sentenceEnds / n < 0.03) return "index";
  if (t.pageNumbers >= 5 && t.pageNumbers / n > 0.08 && t.rising && sentenceEnds / n < 0.03) return "contents";
  // Notes are lists of references, not sentences that cite their sources.
  if (t.citations >= 8 && t.citations / n > 0.06 && t.citationKinds >= 3 && !t.prose) return "notes";
  if (t.praise >= 2 && t.attributions >= 2) return "praise";
  if (t.thanks >= 4) return "thanks";
  return "body";
}

// Roles of pages already read, kept while the page's text and heading are the same.
const roles = new WeakMap<object, { text: string; heading?: string; role: PageRole }>();
const roleOf = (p: { text: string; header?: string; heading?: string }) => {
  const heading = p.heading ?? p.header;
  const known = roles.get(p);
  if (known && known.text === p.text && known.heading === heading) return known.role;
  const role = pageRole(p.text, heading);
  roles.set(p, { text: p.text, heading, role });
  return role;
};

/** True for a book page that holds its ideas, not a part around them. */
export const isBodyPage = (p: { text: string; header?: string; heading?: string }) => roleOf(p) === "body";

/**
 * The pages to study from: the body pages. When no page is a body page (a single photo of a
 * contents page, say), every page is kept, so nothing that built before stops building.
 */
export function studyPages<P extends { text: string; header?: string; heading?: string }>(pages: P[]): P[] {
  const body = pages.filter(isBodyPage);
  return body.length ? body : pages;
}

/** The pages of a book set to build last (spec 44): its copyright page, contents, notes and the like. */
export function asidePages<P extends { id: string; text: string; header?: string; heading?: string }>(pages: P[]): Set<string> {
  return new Set(pages.filter((p) => !isBodyPage(p)).map((p) => p.id));
}

// A reference in front of a claim, up to its comma: the claim is kept without it. Without the comma the
// sentence is left as it is, so its subject is never cut ("As discussed in the previous chapter plants ...").
const PLACE = "(?:the )?(?:chapter|part|section|introduction|previous chapter|last chapter|first chapter|previous section|last section)(?: (?:\\d+|[ivxlc]+|one|two|three|four|five|six|seven|eight|nine|ten))?";
const LEAD_REF = new RegExp(
  "^(?:" +
    [
      `as (?:we|I|you) (?:saw|said|noted|discussed|learned|mentioned|explained|showed|described|read)(?: (?:in|earlier in|back in) ${PLACE}| earlier| before| above)\\s*,\\s*`,
      `as (?:discussed|noted|shown|mentioned|explained|described|we have seen)(?: (?:in|earlier in) ${PLACE}| earlier| before| above)\\s*,\\s*`,
      "in (?:the )?(?:previous|last|first|opening) (?:chapter|section|part), (?:we|I) (?:saw|learned|showed|discussed|explained|argued|found) that\\s+",
      `(?:recall|remember) from ${PLACE}\\s*,\\s*`,
    ].join("|") +
    ")",
  "i",
);
// "(see Figure 3)", "(see Figure 3 (right panel))".
const SEE_ALSO = /\s*\((?:see|cf\.?|compare) (?:[^()]|\([^()]*\))*\)/gi;

/** The sentence without what only points elsewhere: "As we saw in Chapter 1, ", "(see Figure 3)" and "(Miller, 1872)". */
export function withoutPointers(sentence: string): string {
  const s = withoutCitations(sentence.replace(SEE_ALSO, "")).trim();
  const m = s.match(LEAD_REF);
  if (!m || m[0].length >= s.length) return s;
  const rest = s.slice(m[0].length);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

// Lines that only point somewhere else.
const DROP = [
  /https?:\/\/|www\.|\S+@\S+\.\w/i,
  /\ball rights reserved\b|\bISBN[\s:-]*[\d-]{9,}|\bcopyright (©|\(c\)|\d{4})|©\s?\d{4}/i,
  /\bibid\b|\bop\. cit\b|\bpp?\. ?\d/i,
  ACK,
  /\b(in|over) the (next|following|coming) (chapter|section|part|few chapters)\b/i,
  /\b(we|I)('ll| will| shall) (now )?(look at|explore|see|discuss|examine|turn to|return to|cover|begin|dive into|get to)\b/i,
  /^(see|as we saw in|as discussed in|as I mentioned in) (chapter|part|section|figure|table|page) \w+/i,
];
// What a reader should come away with.
// "Deliberate practice is the habit of ...", "Feedback refers to ...": the term comes first.
const NAME_FIRST =
  /^(?:(?:The|A|An) )?((?:[A-Z][a-z-]+|[a-z-]+)(?: [a-z-]+){0,3}) (?:is|are) (?:defined as|the (?:process|practice|idea|principle|ability|tendency|study|habit|act|state) of)\b|^(?:(?:The|A|An) )?((?:[A-Z][a-z-]+)(?: [a-z-]+){0,3}) (?:refers? to|means)\b/;
// "The bending of light is called refraction ...": the term is the name it is given.
const NAME_GIVEN = /\b(?:is|are) (?:often |also |sometimes |usually |commonly )?(?:called|known as|termed|named) (?:an? |the )?["“]?([A-Za-z][\w'’-]*(?: [A-Za-z][\w'’-]*){0,5})/;
// A name runs until a common word ("evaporation even at ..."), but "law of motion" keeps its "of".
const nameStop = (w: string) => w.toLowerCase() !== "of" && STOPWORDS.has(w.toLowerCase());

/** The term a definition defines, if the sentence is one: "refraction" in "... is called refraction when ...". */
export function definedTerm(sentence: string): string | undefined {
  const given = sentence.match(NAME_GIVEN)?.[1];
  if (given) {
    const words = given.split(" ");
    const stop = words.findIndex(nameStop);
    const kept = words.slice(0, stop < 0 ? words.length : stop);
    // Never end a name on "of".
    while (kept.length && kept[kept.length - 1].toLowerCase() === "of") kept.pop();
    const term = kept.join(" ").replace(/["”,.;:]+$/, "");
    return term || undefined;
  }
  // A term in quotes at the start: “Elasticity” refers to ...
  const m = sentence.replace(/^["“']([^"”']{1,60})["”']/, "$1").match(NAME_FIRST);
  return (m?.[1] ?? m?.[2])?.trim().replace(/^(the|a|an) /i, "") || undefined;
}

const DEFINITION = /\b(is|are) (defined as|called|known as|termed)\b|\brefers? to\b|\bis (the|a) (process|practice|idea|principle|ability|tendency|study|habit|act|state) of\b|\b\w+ means\b/i;
const PRINCIPLE =
  /\bthe (key|main|most important|central|core|biggest|fundamental) (idea|point|lesson|principle|rule|reason|step|insight|truth|factor|takeaway)\b|\bthe (first|second|third|final|last) (principle|rule|law|lesson|step)\b|\b(in short|in other words|the point is|the bottom line|to sum up|in summary|the lesson is|remember that|the truth is|the secret is)\b/i;
const NUMBERED = /\bthere are (two|three|four|five|six|seven|eight|nine|ten|\d+) (main |key |basic |simple |common )?[a-z]+/i;
const CAUSE = /\b(because|therefore|as a result|leads? to|lead to|causes?|results? in|which is why|so that|depends on)\b/i;
// What illustrates or sets up an idea, rather than stating it.
const STORY =
  /^(I remember|When I was|One (day|morning|afternoon|evening|night)|Years ago|A few (years|months|weeks) ago|Last (year|month|week|summer|winter)|Once upon)\b|\bI (saw|remembered|went|met|walked|noticed|watched|heard|felt|thought|realized|wondered)\b|\bmy (nephew|niece|son|daughter|mother|father|wife|husband|friend|grandmother|grandfather|sister|brother)\b/i;
// A line someone says ("“What are you trying to fix?” he asked"), not a word in quotes ("“Elasticity” refers to").
const DIALOGUE = /^["“][^"”]{0,200}?[,.!?]["”]|["”],? (he|she|they|I|we) (said|asked|told|replied|whispered|shouted)\b|\b(said|asked|replied)[,:]? ["“]/i;

/**
 * How much a sentence is worth studying, as a factor on its ranking: 0 drops it (it only points
 * elsewhere, or asks a question), below 1 for stories and dialogue (used only to fill a lesson with
 * too few ideas), above 1 for definitions, principles, numbered ideas and causes. At most 2.
 * Read on the sentence as it is studied, after `withoutPointers`.
 */
export function sentenceWeight(sentence: string): number {
  const s = sentence.trim();
  if (DROP.some((r) => r.test(s))) return 0;
  // A question in a book sets up its answer; the answer is the card.
  if (/\?["”’)]*$/.test(s)) return 0;
  let w = 1;
  if (STORY.test(s)) w *= 0.6;
  if (DIALOGUE.test(s)) w *= 0.5;
  // A story or a line of dialogue stays under 1 whatever else it has.
  const aside = w < 1;
  if (DEFINITION.test(s)) w *= 1.6;
  if (PRINCIPLE.test(s)) w *= 1.5;
  if (NUMBERED.test(s)) w *= 1.4;
  if (CAUSE.test(s)) w *= 1.2;
  return Math.min(aside ? 0.9 : 2, Math.round(w * 100) / 100);
}
