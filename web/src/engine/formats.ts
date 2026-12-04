// File format readers (spec 8.2). Pure: they take bytes or text and return page drafts.
import type JSZip from "jszip";

// .pptx and .docx are zip files; the zip reader loads only when one is imported.
const loadZip = async (data: ArrayBuffer | Uint8Array) => (await import("jszip")).default.loadAsync(data);
import { clippingsToPages, isKindleClippings, parseKindleClippings } from "./clippings";
import { parseNotes, stripHtml } from "./notes";
import type { PageKind, WordEntry } from "./types";
import { parseWordList, wordListText } from "./words";
import { wordCount } from "./text";

export type PageDraft = {
  kind: PageKind;
  text: string;
  heading?: string;
  sourceIndex?: number;
  verbatim?: boolean;
  suggestedTitle?: string;
  suggestedAuthor?: string;
  words?: WordEntry[];
  pageNumber?: number;
  imageHash?: string;
  kindleLocation?: [number, number];
  /** The book its source names (spec 25): set for Kindle pages, so their notes are book pages too. */
  sourceBook?: string;
};
export type FileResult = { sourceTitle?: string; pages: PageDraft[] };

// ---------- XML helpers ----------

export function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

function all(re: RegExp, s: string): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  let m: RegExpExecArray | null;
  while ((m = g.exec(s))) out.push(m);
  return out;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Paragraph texts of a DrawingML fragment: one string per <a:p>, runs joined. */
function drawingParagraphs(xml: string): string[] {
  return all(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/, xml)
    .map((m) => clean(all(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\s*\/>/, m[1]).map((t) => (t[1] !== undefined ? decodeXml(t[1]) : " ")).join("")))
    .filter(Boolean);
}

async function coreTitle(zip: JSZip): Promise<string | undefined> {
  const core = await zip.file("docProps/core.xml")?.async("string");
  const m = core?.match(/<dc:title>([\s\S]*?)<\/dc:title>/);
  const t = m ? clean(decodeXml(m[1])) : "";
  return t || undefined;
}

const num = (name: string) => Number(name.match(/(\d+)\.xml$/)?.[1] ?? 0);

// ---------- PPTX ----------

export type Slide = { index: number; heading?: string; body: string[]; notes: string[] };

export async function parsePptxSlides(data: ArrayBuffer | Uint8Array): Promise<{ title?: string; slides: Slide[] }> {
  const zip = await loadZip(data);
  const names = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => num(a) - num(b));
  const slides: Slide[] = [];
  for (const [i, name] of names.entries()) {
    const xml = await zip.file(name)!.async("string");
    let heading: string | undefined;
    const body: string[] = [];
    for (const sp of all(/<p:sp>([\s\S]*?)<\/p:sp>|<p:graphicFrame>([\s\S]*?)<\/p:graphicFrame>/, xml)) {
      const frag = sp[1] ?? sp[2] ?? "";
      const type = frag.match(/<p:ph\b[^>]*>/)?.[0].match(/type="([^"]+)"/)?.[1];
      const paras = drawingParagraphs(frag);
      if (type === "sldNum" || type === "dt" || type === "ftr") continue;
      if ((type === "title" || type === "ctrTitle") && !heading) heading = paras.join(" ") || undefined;
      else body.push(...paras);
    }
    // Speaker notes via the slide's relationship file.
    const notes: string[] = [];
    const rels = await zip.file(name.replace("slides/", "slides/_rels/") + ".rels")?.async("string");
    const target = rels?.match(/Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/)?.[1];
    const notesXml = target ? await zip.file(`ppt/notesSlides/${target}`)?.async("string") : undefined;
    if (notesXml) {
      for (const sp of all(/<p:sp>([\s\S]*?)<\/p:sp>/, notesXml)) {
        const type = sp[1].match(/<p:ph\b[^>]*?type="([^"]+)"/)?.[1];
        if (type === "sldNum" || type === "sldImg" || type === "hdr" || type === "ftr" || type === "dt") continue;
        notes.push(...drawingParagraphs(sp[1]));
      }
    }
    slides.push({ index: i + 1, heading, body, notes });
  }
  return { title: await coreTitle(zip), slides };
}

export async function readPptx(data: ArrayBuffer | Uint8Array): Promise<FileResult> {
  const { title, slides } = await parsePptxSlides(data);
  const pages: PageDraft[] = [];
  for (const s of slides) {
    const lines = [...s.body, ...s.notes];
    const text = lines.join("\n");
    if (wordCount([s.heading ?? "", text].join(" ")) < 3 || !text.trim()) continue;
    pages.push({ kind: "slides", heading: s.heading, text, sourceIndex: s.index });
  }
  return { sourceTitle: title, pages };
}

// ---------- DOCX ----------

export type DocPara = { text: string; heading: boolean };

export async function parseDocxParagraphs(data: ArrayBuffer | Uint8Array): Promise<{ title?: string; paras: DocPara[] }> {
  const zip = await loadZip(data);
  const xml = (await zip.file("word/document.xml")?.async("string")) ?? "";
  const paras: DocPara[] = [];
  for (const m of all(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/, xml)) {
    const style = m[1].match(/<w:pStyle\s+w:val="([^"]+)"/)?.[1] ?? "";
    const text = clean(
      all(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br)\s*\/>/, m[1])
        .map((t) => (t[1] !== undefined ? decodeXml(t[1]) : " "))
        .join(""),
    );
    if (!text) continue;
    paras.push({ text, heading: /^(heading\s?[123]|title)$/i.test(style) });
  }
  return { title: await coreTitle(zip), paras };
}

/** Split paragraphs into sections at headings, or every ~250 words when there are none. */
export function sectionize(paras: DocPara[], chunkWords = 250): { heading?: string; text: string }[] {
  const out: { heading?: string; lines: string[] }[] = [];
  const hasHeadings = paras.some((p) => p.heading);
  let cur: { heading?: string; lines: string[] } = { lines: [] };
  let words = 0;
  for (const p of paras) {
    if (p.heading) {
      if (cur.lines.length || cur.heading) out.push(cur);
      cur = { heading: p.text, lines: [] };
      words = 0;
      continue;
    }
    if (!hasHeadings && words >= chunkWords) {
      out.push(cur);
      cur = { lines: [] };
      words = 0;
    }
    cur.lines.push(p.text);
    words += wordCount(p.text);
  }
  if (cur.lines.length || cur.heading) out.push(cur);
  return out.filter((s) => s.lines.length).map((s) => ({ heading: s.heading, text: s.lines.join("\n") }));
}

export async function readDocx(data: ArrayBuffer | Uint8Array): Promise<FileResult> {
  const { title, paras } = await parseDocxParagraphs(data);
  return { sourceTitle: title, pages: sectionize(paras).map((s, i) => ({ kind: "doc", heading: s.heading, text: s.text, sourceIndex: i + 1 })) };
}

// ---------- TXT / MD / HTML ----------

export function readTextFile(name: string, content: string): FileResult {
  // Kindle's My Clippings.txt (spec 25): one page per highlight or note, titled by book.
  if (isKindleClippings(content)) return { pages: clippingsToPages(parseKindleClippings(content)) };
  if (/\.r$/i.test(name)) return readRScript(content);
  if (/\.(rmd|qmd)$/i.test(name)) return readRMarkdown(content);
  const isHtml = /\.html?$/i.test(name) || /^\s*<(!doctype|html|body|div|p|h1)/i.test(content);
  let text = content.replace(/\r\n?/g, "\n");
  if (isHtml) {
    text = text.replace(/<\s*h([1-3])[^>]*>([\s\S]*?)<\s*\/\s*h\1\s*>/gi, (_m, _l, inner: string) => `\n\n# ${stripHtml(inner).trim()}\n\n`);
    text = stripHtml(text);
  }
  // Apple Books excerpts keep their exact-quote behavior (spec 3.2).
  if (/Excerpt From/i.test(text) && /protected by copyright/i.test(text)) {
    return {
      pages: parseNotes(text).map((e, i) => ({ kind: "note", text: e.text, suggestedTitle: e.suggestedTitle, suggestedAuthor: e.suggestedAuthor, verbatim: e.verbatim, sourceIndex: i + 1 })),
    };
  }
  const wl = parseWordList(text, name);
  if (wl.isWordList) return { pages: [{ kind: "doc", text: wordListText(text), words: wl.words, heading: "Words", sourceIndex: 1 }] };
  const paras: DocPara[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const h = line.match(/^#{1,3}\s+(.+)$/);
      if (h) paras.push({ text: h[1].replace(/#+$/, "").trim(), heading: true });
      else paras.push({ text: line.replace(/^(?:[-*•]|\d+[.)])\s+/, ""), heading: false });
    }
  }
  return { pages: sectionize(paras).map((s, i) => ({ kind: "doc", heading: s.heading, text: s.text, sourceIndex: i + 1 })) };
}

// ---------- R scripts and R Markdown (spec 25) ----------

/** An RStudio section line: "# Load data ----", "## Models ====", "#### Plots ####". */
const R_SECTION = /^#+\s*(.*?)\s*(?:-{4,}|={4,}|#{4,})\s*$/;

const RAW_CLOSE: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/**
 * What closes the string still open at the end of `line` (R strings can span lines), given what closed
 * the one open at its start; null when none is open. A quote character closes an ordinary string
 * (with "\\" escapes); a raw string (r"(...)", R"---[...]---") closes on its own bracket, dashes and quote.
 */
function openQuote(line: string, open: string | null): string | null {
  let i = 0;
  while (i < line.length) {
    if (open && open.length > 1) {
      const end = line.indexOf(open, i);
      if (end < 0) return open;
      i = end + open.length;
      open = null;
      continue;
    }
    const ch = line[i];
    if (open) {
      if (ch === "\\") i++;
      else if (ch === open) open = null;
      i++;
      continue;
    }
    if (ch === "#") break;
    const raw = (ch === "r" || ch === "R") && !/[\w.]/.test(line[i - 1] ?? "") ? /^[rR](["'])(-*)([([{])/.exec(line.slice(i, i + 64)) : null;
    if (raw) {
      open = RAW_CLOSE[raw[3]] + raw[2] + raw[1];
      i += raw[0].length;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") open = ch;
    i++;
  }
  return open;
}

/**
 * Lines of R code and comments: a comment line is text without its "#", code is kept as written, and
 * a line inside a string that spans lines is code, even when it starts with "#".
 */
function rLines(lines: string[], out: DocPara[]) {
  let quote: string | null = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const inString = quote !== null;
    quote = openQuote(raw, quote);
    // Inside a string, the line is part of its literal, kept exactly (blank lines and spaces too); spaces
    // at the end of the line that closes it are outside the string, so they go.
    if (inString && out.length) {
      out[out.length - 1].text += `\n${quote === null ? line : raw}`;
      continue;
    }
    if (!line.trim()) continue;
    if (quote !== null && !inString) {
      // This code line opens a string that goes on: its spaces inside the string are kept.
      out.push({ text: raw.replace(/^\s+/, ""), heading: false });
      continue;
    }
    const section = line.trim().match(R_SECTION);
    if (section && section[1]) out.push({ text: section[1], heading: true });
    else if (/^\s*#'?/.test(line)) {
      const c = line.replace(/^\s*#+'?\s?/, "").trim();
      if (c && !/^[-=#*\s]+$/.test(c)) out.push({ text: c, heading: false });
    } else out.push({ text: line.trim(), heading: false });
  }
}

/** An .R script: comments become text, RStudio section lines become headings, and code stays code. */
export function readRScript(content: string): FileResult {
  const paras: DocPara[] = [];
  rLines(content.replace(/\r\n?/g, "\n").split("\n"), paras);
  return { pages: sectionize(paras).map((s, i) => ({ kind: "doc", heading: s.heading, text: s.text, sourceIndex: i + 1 })) };
}

/**
 * The front matter's `title` as one line: plain, quoted (on one line or several) or a block scalar
 * ("title: >-" or "title: |" with the title on the indented lines below).
 */
export function yamlTitle(front: string): string | undefined {
  const lines = front.split("\n");
  const at = lines.findIndex((l) => /^title\s*:/.test(l));
  if (at < 0) return undefined;
  const first = lines[at].replace(/^title\s*:/, "").trim();
  const more: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l.trim() && !/^\s/.test(l)) break; // the next key
    more.push(l.trim());
  }
  // A mapping under "title:" (not a title Quarto or R Markdown write) names nothing.
  if (!first && /^[\w-]+\s*:/.test(more.find(Boolean) ?? "")) return undefined;
  const block = /^[>|][+-]?\d*$/.test(first);
  let title = (block ? more : [first, ...more]).join(" ").replace(/\s+/g, " ").trim();
  const quoted = title.match(/^(["'])(.*)\1$/);
  if (quoted) title = quoted[1] === "'" ? quoted[2].replace(/''/g, "'") : quoted[2].replace(/\\(["\\])/g, "$1");
  return title || undefined;
}

/** A Pandoc attribute block at the end of a heading: "{#id .class key=value}" or "{-}", tokens split by spaces. */
const ATTR = String.raw`(?:#[^\s{}]+|\.[^\s{}=]+|-|[A-Za-z_][\w.-]*=(?:"[^"]*"|'[^']*'|[^\s{}"']*))`;
const PANDOC_ATTRS = new RegExp(String.raw`\s*\{\s*${ATTR}(?:\s+${ATTR})*\s*\}\s*$`);

/** A line with the tabs of its indentation (and after a list marker) read as spaces to the next multiple of 4, as CommonMark reads them. */
function expandIndent(raw: string): string {
  const lead = raw.match(/^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?/)![0];
  if (!lead.includes("\t")) return raw;
  let out = "";
  for (const ch of lead) out += ch === "\t" ? " ".repeat(4 - (out.length % 4)) : ch;
  return out + raw.slice(lead.length);
}

/** A line without up to `n` columns of indentation (a tab is kept when it would go past them). */
function dropIndent(raw: string, n: number): string {
  let col = 0;
  let i = 0;
  while (i < raw.length && (raw[i] === " " || raw[i] === "\t")) {
    const next = raw[i] === "\t" ? col + 4 - (col % 4) : col + 1;
    if (next > n) break;
    col = next;
    i++;
  }
  return raw.slice(i);
}

/**
 * An .Rmd or .qmd file: Markdown headings and text, with R chunks read as R (a "#" in one is a comment)
 * and any other fenced block (```text, ```bash, ```python) kept exactly as written.
 */
export function readRMarkdown(content: string): FileResult {
  let text = content.replace(/\r\n?/g, "\n");
  let sourceTitle: string | undefined;
  // Empty front matter ("---" twice) closes at once: a later "---" is a thematic break, not its end.
  const front = text.match(/^---[ \t]*\n(?:---|([\s\S]*?)\n---)[ \t]*(?:\n|$)/);
  if (front) {
    sourceTitle = yamlTitle(front[1] ?? "");
    text = text.slice(front[0].length);
  }
  const paras: DocPara[] = [];
  let chunk: string[] | null = null;
  // A chunk closes only on a fence of the same character, at least as long as the one that opened it,
  // indented at most 3 spaces more than it.
  let opened = "";
  let indent = 0;
  let isR = false;
  const endChunk = (lines: string[]) => {
    if (isR) return rLines(lines, paras);
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length) paras.push({ text: lines.join("\n"), heading: false });
  };
  for (const raw of text.split("\n")) {
    // A fence may be indented, or follow a list marker ("1. ```{r}"), as under a numbered step; "    ```"
    // inside a chunk opened at the margin is code, not its end.
    // Tabs in the indentation count as spaces to the next multiple of 4, for the opening fence and the closing one alike.
    const view = expandIndent(raw);
    let f = chunk ? view.match(/^( *)(`{3,}|~{3,})/) : view.match(/^( *(?:(?:[-*+]|\d{1,9}[.)]) +)?)(`{3,}|~{3,})/);
    // A backtick fence's info string has no backtick (CommonMark): "``` `r mean(x)` ```" is inline code in a line of text.
    if (!chunk && f && f[2][0] === "`" && view.slice(f[1].length + f[2].length).includes("`")) f = null;
    const fence = f?.[2];
    if (chunk) {
      const close = raw.trim();
      if (fence && f![1].length <= indent + 3 && close.length >= opened.length && [...close].every((c) => c === opened[0])) {
        endChunk(chunk);
        chunk = null;
        // The chunk's lines lose the indentation its fence had (the list item's), and no more.
      } else chunk.push(dropIndent(raw, indent));
      continue;
    }
    if (fence) {
      chunk = [];
      opened = fence;
      indent = f![1].length;
      // "```{r}", "```{r setup, echo=FALSE}" or "```r" is R; anything else is kept as written.
      isR = /^\{?\s*r(?![\w.])/i.test(view.slice(f![1].length + fence.length).trim());
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    const h = line.match(/^#{1,3}\s+(.+)$/);
    // Only Pandoc attributes ("{#id}", "{.unnumbered}", "{-}", "{key=value}") are dropped; "{1, 2}",
    // "{-1, 1}" and "{X = 0}" are text.
    // Closing hashes follow a space (CommonMark): "## Calling C#" keeps its "#".
    if (h) paras.push({ text: h[1].replace(PANDOC_ATTRS, "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim(), heading: true });
    else paras.push({ text: line.replace(/^(?:[-*•]|\d+[.)])\s+/, ""), heading: false });
  }
  if (chunk) endChunk(chunk);
  return { sourceTitle, pages: sectionize(paras).map((s, i) => ({ kind: "doc", heading: s.heading, text: s.text, sourceIndex: i + 1 })) };
}

/** "Lecture_04 - Enzymes.pptx" -> "Enzymes"; "bio101-week3-notes.pdf" -> "Bio101". */
export function cleanFileTitle(name: string): string {
  const stem = name.replace(/\.(?:markdown|[a-z0-9]{1,5})$/i, "").replace(/_+/g, " ");
  let t = stem;
  t = t.replace(/\b(lecture|lec|week|wk|slides?|notes?|chapter|ch|unit|session|class|part)\s*[-#.]?\s*\d+[a-z]?\b/gi, " ");
  t = t.replace(/\b(lecture|lec|slides?|notes?|handout|final|draft|v\d+)\b/gi, " ");
  t = t.replace(/^[\s\-:.,]+|[\s\-:.,]+$/g, "").replace(/\s*[-:]\s*[-:]\s*/g, " - ").replace(/\s+/g, " ").trim();
  t = t.replace(/^[-:]\s*/, "").replace(/\s*[-:]$/, "").replace(/\s+:\s*/g, ": ").replace(/^[:\s]+/, "");
  if (!t) t = stem.trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export type FileKind = "image" | "pdf" | "pptx" | "docx" | "text" | "unknown";

export function fileKind(name: string, mime = ""): FileKind {
  const n = name.toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|heic|heif|webp|gif|bmp|tiff?)$/.test(n)) return "image";
  if (mime === "application/pdf" || n.endsWith(".pdf")) return "pdf";
  if (n.endsWith(".pptx")) return "pptx";
  if (n.endsWith(".docx")) return "docx";
  if (/\.(txt|md|markdown|html?|text|r|rmd|qmd)$/.test(n) || mime.startsWith("text/")) return "text";
  return "unknown";
}
