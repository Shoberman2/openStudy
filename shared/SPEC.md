# OpenStudy Shelf: product + engineering spec (shared by web and iOS)

OpenStudy turns saved book pages (Apple Books screenshots, Notes app excerpts) into a
Duolingo-style study path. Both clients (web in `web/`, iOS in `ios/`) implement the SAME
concepts, data format, engine rules and design system described here. If the spec and your
instinct disagree, follow the spec.

## 1. Concepts

- **Library**: everything the user has. Stored locally on the device (web: IndexedDB, iOS: JSON in Application Support + image files).
- **Page**: one source item. A screenshot (OCR'd text + thumbnail) or a Notes excerpt (text).
- **Inbox / Sort**: newly imported pages land here grouped into *suggested projects*. The user confirms, renames, merges, or reassigns before they become real projects. This is the "sorting" feature for thousands of pages.
- **Project**: one book (or one notes source). Title, author, color.
- **Lesson**: a theme inside a project ("Being Liked"). Has a level 0..5 (like Duolingo crowns).
- **Quotes lesson**: special lesson (kind `quotes`) for learning exact wording. Only created after asking the user (see 6.3).
- **Card**: one fact or one quote. Exercises are generated from cards at runtime based on lesson level and user preferences.

## 2. Data format (Library v1, JSON, identical on both platforms; used for export/import sync)

```ts
type Library = {
  version: 1;
  profile: {
    onboarded: boolean;
    bringing: "screenshots" | "notes" | "both";
    goals: Array<"ideas" | "facts" | "quotes" | "apply">;
    practice: Array<"tap" | "blank" | "type" | "flash">;
    dailyGoalXP: 10 | 20 | 30 | 50;
    reminder?: string;            // "HH:mm" local
  };
  stats: {
    xp: number; streak: number; longestStreak: number;
    lastActiveDay?: string;       // "YYYY-MM-DD" local
    freezes: number;              // streak freezes, max 2
    dayXP: Record<string, number>; // "YYYY-MM-DD" -> xp earned that day
  };
  projects: Project[]; pages: Page[]; lessons: Lesson[]; cards: Card[];
  events: Array<{ t: string; name: string; props?: Record<string, string | number | boolean> }>;
};
type Project = { id: string; title: string; author?: string; color: ProjectColor; createdAt: string;
  focus: "ideas" | "ideas+quotes"; quotesAsked: boolean; sample?: boolean };
type ProjectColor = "blue" | "red" | "yellow" | "green" | "ink";
type Page = { id: string; projectId: string | null; kind: "screenshot" | "note";
  text: string; header?: string; suggestedTitle?: string; suggestedAuthor?: string;
  image?: string;  // web: IndexedDB blob key; iOS: file name. Not exported.
  assetId?: string; // iOS PHAsset localIdentifier, to skip re-imports
  createdAt: string };
type Lesson = { id: string; projectId: string; title: string; summary: string;
  kind: "theme" | "quotes"; order: number; level: number /*0..5*/; sessions: number };
type Card = { id: string; lessonId: string; projectId: string; pageId?: string;
  kind: "fact" | "quote";
  statement: string;              // fact: full sentence. quote: the exact quote text
  cloze?: string;                 // fact: key term inside statement (exact substring)
  question?: string;              // fact: direct recall question
  answer?: string;                // fact: short answer to question (1-6 words)
  distractors?: string[];         // 3 wrong-but-plausible short answers
  falseStatement?: string;        // fact: statement with one detail changed to be false
  attribution?: string;           // quote: "Dale Carnegie"
  srs: Srs };
type Srs = { state: "new" | "learning" | "review"; ease: number; interval: number /*days*/;
  due: string /*ISO*/; reps: number; lapses: number };
```

New cards: `{state:"new", ease:2.5, interval:0, due:<now>, reps:0, lapses:0}`.
IDs: random 10 char base36. Project colors cycle blue, red, yellow, green, ink.

`shared/sample-library.json` contains two demo projects (cards without `srs`; initialize on load).
Offer "Try a sample book" in onboarding and use it for the landing page demo.

## 3. Import

### 3.1 Screenshots
- OCR on device. iOS: Vision `VNRecognizeTextRequest` (.accurate, language correction on). Web: tesseract.js (lazy loaded, worker, eng) with a visible queue + progress; concurrency 2.
- Keep observation geometry: lines whose box top is in the top 9% of the image are **header candidates**; lines in the bottom 7% are footer (page numbers, "12 of 280", "5 pages left in chapter") and are dropped.
- Drop iOS status bar noise: lines matching time (`^\d{1,2}:\d{2}`), `%$`, carrier/LTE/5G tokens, lines < 3 chars.
- Clean body: join hyphenated line breaks (`exam-\nple` -> `example`), join wrapped lines into paragraphs, collapse whitespace.
- Skip non-book screenshots: body < 40 words or < 60% of tokens are alphabetic words. Report "N skipped (not book pages)".
- iOS: also offer "Scan my Screenshots album": PhotoKit read access, fetch `mediaSubtypes` containing `.photoScreenshot`, skip assets whose `localIdentifier` is already in the library, process in batches of 20 with progress and cancel. Plus a normal PhotosPicker (filter `.screenshots`, unlimited selection).
- Web: drag and drop / file input, multiple images, any count. Store a compressed thumbnail (max 900px, JPEG 0.72) in IndexedDB.

### 3.2 Notes app text
When you copy from Apple Books and paste into Notes, Books appends this footer. Parse it; it gives exact book grouping and verbatim quotes:
```
<excerpt text>

Excerpt From
<Book Title>
<Author>
This material may be protected by copyright.
```
- A pasted blob can contain many excerpts. Split on the footer. Each excerpt -> Page(kind "note", suggestedTitle, suggestedAuthor). Excerpts are verbatim, so they are strong quote candidates.
- Text without the footer: split into paragraphs; each paragraph/bullet becomes a page; the first line if short (< 60 chars, no period) is used as suggestedTitle.
- Inputs: paste box (web + iOS "Paste from Notes" reading the clipboard), `.txt` / `.md` / `.html` files (strip tags).

### 3.3 Grouping into suggested projects (offline)
1. Use `suggestedTitle` when present.
2. Else group by normalized header (lowercase, strip digits/punctuation). Apple Books shows the book title or the chapter title in the header. Headers that appear on fewer than 2 pages join the group whose body TF-IDF centroid is closest (cosine > 0.12) else "Unsorted".
3. Show groups on the Sort screen: editable title + author, page thumbnails/snippets, actions: Create project, Merge into existing project (picker), Move page, Discard page. Also "Add all to <existing project>" when a title matches an existing project (case-insensitive).

### 3.4 Smart organize (Claude, optional)
Web exposes `GET /api/health -> {ai: boolean}` and two POST routes, both returning HTTP 503 `{error:"no_ai"}` when `ANTHROPIC_API_KEY` is not set. Clients then fall back to the offline engine silently (Settings shows "Smart organize: off").
- `POST /api/sort` `{pages:[{id, header?, text /*first 700 chars*/}]}` -> `{groups:[{title, author?, pageIds}]}`
- `POST /api/build` `{project:{title, author?}, pages:[{id,text}], profile, wantQuotes:boolean}` ->
  `{lessons:[{title, summary, cards:[{pageId?, statement, cloze, question, answer, distractors, falseStatement}]}], quotes:[{pageId?, text, attribution?}]}`
- Implementation: `@anthropic-ai/sdk`, model `claude-opus-5-5`, `output_config: {effort: "low", format: <json schema>}` (structured outputs), `betas:["server-side-fallback-2026-07-01"]` + `fallbacks:"default"` via `client.beta.messages`. Check `stop_reason === "refusal"`. Chunk large projects (max ~60 pages per call) and merge lessons by title.
- iOS Settings has "Smart organize server" (URL of the deployed web app). Empty = offline only. iOS calls the same routes.

## 4. Offline lesson builder (deterministic; both platforms must implement)
Input: the project's pages. Output: theme lessons + fact cards + quote candidates.
1. **Sentences**: split body text into sentences (`.?!` followed by space + capital, keep abbreviations like "Mr." "Dr." "e.g."). Keep sentences of 7..45 words. Dedupe (normalized).
2. **Tokens**: lowercase words, strip punctuation, drop stopwords (use a standard ~180 word English list) and words < 3 chars. Light stemming: strip trailing `s`, `es`, `ing`, `ed` when the remainder is >= 4 chars.
3. **TF-IDF** over sentences within the project.
4. **Themes**: if >= 2 distinct header values each covering >= 3 sentences (chapter titles), group by header. Otherwise k-means (cosine) with `k = clamp(round(sqrt(n/5)), 1, 6)`, deterministic farthest-first init starting from the sentence with the highest TF-IDF norm, 12 iterations. Drop clusters with < 3 sentences into the nearest cluster.
5. **Lesson title**: chapter header (Title Case) if grouped by header (headers equal to the project title, normalized, are ignored: they are the book title, not a chapter). Otherwise, deterministically:
   - **Weak title words** (demoted, never banned): short, long, great, good, many, much, make, take, life, time, thing, things, way, people, person, learn, know, every, first, little, own, whole, day, new, old, big, small, come, give, find, need, want, work, year, years, man, men, part, place, right, live, living, lived, nothing, something, anything, everything, hard, harder, easy, best, better, less, high, highest, same, other, able, use, used, say, see, keep, put, get, seem, look, tell, call, mean, become, went, came, wish, wished, one, two, three, lot, lots, kind, sort, bit, given, gave, made, taken, done, said. A word is weak if it or its stem is in the list.
   - **a. Repeated phrase**: over the cluster's sentences, take adjacent lowercase word pairs (strip a trailing `'s`) where neither word is a stopword, both are >= 3 letters, neither contains a digit, and not both are weak. Count the number of distinct sentences containing each pair. If any pair has count >= 2, the title is the pair with the highest count (ties: higher sum of the two words' stem weights in the cluster centroid, then earliest occurrence), in Title Case, e.g. "Personal Property", "Wasted Time".
   - **b. Terms**: else score every centroid stem as weight x (0.35 if weak else 1), sort by score desc (ties: surface form alphabetical), map to the most common surface form, and take the top 2 as `"Term & Term"` in Title Case. Skip a second term that shares its first 4 letters (case-insensitive) with the first ("Waste & Wasteful").
   - In both branches skip a candidate whose title is already used by another lesson in the project; fallback "Key Ideas". Duplicate titles that remain get " 2", " 3" appended.
   - Parity check: the Seneca/Thoreau test text in `web/src/engine/titles.test.ts` must produce `["Waste & Deep", "Detail & Frittered"]`.
   Summary: the sentence closest to the centroid, truncated to 120 chars.
6. **Fact cards** (max 14 per lesson, prefer highest TF-IDF-sum sentences): `statement` = sentence; `cloze` = the highest weight non-stopword token (surface form, >= 4 chars) in it; `answer` = cloze; `question` = statement with cloze replaced by "____" (fact cards offline have no separate question); `distractors` = 3 cloze answers from other cards in the project with similar length (fallback: high-weight project terms); `falseStatement` = statement with cloze swapped for the first distractor.
7. **Quote candidates**: excerpts from Notes footer (3.2) <= 60 words; text inside quotation marks 6..50 words; sentences 6..30 words that start with an imperative verb (list: be, do, don't, never, always, remember, give, make, let, try, talk, ask, begin, avoid, show, become, smile, listen, think, keep, treat, choose, act) or contain aphorism markers ("the only way", "is the", "most people", "you can"). Max 20 per project.

## 5. Study engine

### 5.1 Exercise types
- `mc`: show `question` (cloze blanked statement or direct question); 4 options = answer + 3 distractors, shuffled.
- `tf`: show `statement` or `falseStatement` (50/50); True / False.
- `bank`: cloze with a word bank (answer + distractors + 2 extra words from statement), tap to fill.
- `type`: type the answer to `question`. Checking in 5.3.
- `match`: 4 pairs (cloze term <-> its blanked statement truncated to 70 chars), tap to pair. Uses 4 cards, counts as one exercise.
- `flash`: show question, tap to reveal, self grade (Again / Hard / Good / Easy). Only if user picked "flash".
- `apply`: elaboration prompt "How would you use this?" + statement; free text, any non-empty answer of >= 4 words passes; awards +3 XP. Only if goals include "apply". Max 1 per session.
- Quotes: `q-bank1` (1 blank, word bank), `q-bank3` (3 blanks, word bank), `q-order` (quote split into 3..5 chunks at punctuation/~6 words, tap in order), `q-letters` (show first letter of each word, e.g. "A__ f___ c__ c________", type full quote), `q-recall` (type full quote with attribution shown). Blanks prefer longest non-stopword words.

### 5.2 Session builder `buildSession(lesson, cards, profile, now)`
- Length: 10 exercises for theme lessons, 8 for quotes.
- Card pick: due cards first (srs.due <= now, oldest first), then new cards, then least-recently-seen. Each card at most twice.
- Theme lesson mix by `level` (0 means first time):
  - level 0: mc, tf, match, bank
  - level 1: mc, bank, tf
  - level 2: bank, type, mc
  - level 3: type, bank, tf
  - level 4+: type, type, mc, apply
  Weighting from preferences: types matching `profile.practice` get weight 2, others 1 (tap -> mc/tf/match, blank -> bank, type -> type, flash -> flash replaces one slot when picked). Never two `match` in a row; first exercise of a session is never `type`.
- Quotes lesson by level: 0: q-bank1; 1: q-bank1, q-bank3; 2: q-bank3, q-order; 3: q-order, q-letters; 4+: q-letters, q-recall.
- **Mistakes are re-queued** at the end of the session (Duolingo style); the session ends only when every exercise has been answered correctly once. Progress bar = correct / total.
- Finishing a session: `lesson.sessions += 1`, `lesson.level = min(5, level + 1)`.
- **Practice (review)**: Home has "Practice" that builds an interleaved 12 exercise session from due cards across ALL projects (mix of mc/bank/type for facts, q-bank3/q-letters for quotes). Empty state: "Nothing due. Your next review is <relative time>."

### 5.3 Answer checking
normalize = lowercase, strip punctuation, collapse spaces, drop leading "the/a/an". Correct if equal; "close" (counts correct, grade Hard, show "Watch the spelling: <answer>") if Levenshtein <= max(1, floor(len*0.15)). Quote recall: word-level LCS ratio vs target >= 0.9 correct, 0.75..0.9 close, else wrong; show a word diff (missing words in red, extra struck).

### 5.4 SRS (SM-2 variant). grade in {again, hard, good, easy}
- again: if reps>0 lapses+=1; reps=0; interval=0; ease=max(1.3, ease-0.2); state="learning"; due=now+10 minutes.
- else: reps+=1; interval = reps==1 ? 1 : reps==2 ? 3 : round(interval*ease*(hard?0.8: easy?1.3: 1)); ease += hard? -0.15 : easy? +0.15 : 0; clamp ease to [1.3, 3.0]; state="review"; due = local start of today + interval days.
- Mapping: wrong -> again; close or flash Hard -> hard; correct -> good; correct `type`/`q-recall` answered in < 6s, or flash Easy -> easy. Grade a card once per session (first attempt).

### 5.5 XP, streak, goal
- +1 XP per correct first attempt, +10 per completed lesson session, +5 bonus if no mistakes, +3 per apply. Combo counter shown at 3+ correct in a row.
- Streak: on the first XP of a local day: if lastActiveDay == yesterday -> streak+1; if == today -> no change; if older: use a freeze if freezes>0 for a 1 day gap, else streak=1. Every 7th streak day grants a freeze (max 2). longestStreak tracks max.
- Daily goal ring = dayXP[today] / dailyGoalXP.

### 5.6 Instrumentation (validated learning)
Append to `library.events`: `onboarding_done {goal, practice}`, `import {kind, count, skipped}`, `project_created {pages, lessons}`, `quotes_answer {yes}`, `session_start {lessonKind, level}`, `session_done {accuracy, seconds, xp}`, `review_done {count}`. Settings shows "Your week": days active (last 7), sessions, accuracy, cards due. Keep it to that.

## 6. Flows and screens

### 6.1 Landing (web `/`; iOS welcome screen before onboarding)
One quick statement, then the actual product behind it. No numbered steps, no feature grid of icons, no testimonials, no fake stats.
- Headline: **"Your book screenshots, turned into lessons."**
- Sub: "Drop in the pages you saved from Apple Books or Notes. OpenStudy sorts them by book, finds the themes, and drills you until they stick."
- CTAs (equal weight): "Start studying" (web app) and "Get the iPhone app".
- Behind/under the headline on web: the real, working app UI (not an image): a live exercise from the sample library the visitor can answer right there, next to an iPhone frame with a real screenshot of the iOS app (`web/public/ios-*.png`, captured from the simulator).
- Below: a single strip that shows the real pipeline with real components: a page (rendered like an Apple Books page) -> its project on the shelf -> the lesson path. Then a live quotes exercise ("Quotes, word for word"). Then a closing CTA. That's it.
- iOS welcome: same headline + sub, the app's real lesson path visible behind it (rendered from sample data, dimmed/blurred lightly), buttons "Get started" and "I have a library file".

### 6.2 Onboarding (both). One question per screen, progress bar on top, chunky option tiles, Continue.
1. "What are you bringing?" Book screenshots / Notes from the Notes app / Both
2. "What do you want from your reading?" (multi) Remember the big ideas / Know the facts cold / Quote it word for word / Use it in real life
3. "How do you like to practice?" (multi) Quick taps / Fill in the blank / Type it from memory / Flashcards
4. "Pick a daily goal" Casual 5 min (10 XP) / Regular 10 min (20 XP) / Serious 15 min (30 XP) / Intense 20 min (50 XP)
5. iOS only: "When should we nudge you?" time picker + Allow notifications (local daily notification) / Not now.
6. "Add your first book": Import screenshots / Paste notes / Try a sample book.

### 6.3 Project creation (after Sort)
Ask, per project: "How do you want to study <Title>?" Big ideas / Ideas and exact quotes.
If quote candidates exist ask: "We found <N> lines that read like quotes. Want a Quotes lesson so you learn the exact wording?" Yes, make it / No, just the ideas. (If they chose "Ideas and exact quotes" and N>0, preselect Yes but still show the list so they can untick lines.) Also allow "Mark as quote" on any page later (Project > Pages).

### 6.4 App screens
- **Home**: streak flame + count, XP, daily goal ring; big "Continue" (next unfinished lesson of most recent project); "Practice" (due count); the **Shelf**: projects shown as book spines (colored vertical spines with the title set vertically, author small), plus a "+" spine to import. Inbox badge when pages await sorting.
- **Project**: header (title, author, pages count), the **path**: vertical zigzag of round nodes (one per lesson, ordered), filled ring segments show level 0..5, locked nodes grey (a theme lesson unlocks when the previous has level >= 1; the quotes node is always unlocked and sits after the first lesson, with a quotation mark glyph). Current node has a "Start" tag above it. Tap node -> sheet with title, summary, level, "Start" button. Tabs: Path / Pages (source pages with thumbnails/text, mark as quote, move, delete).
- **Session**: top bar (close X, progress bar, combo flame), prompt area, answer area, bottom "Check" button. Feedback panel slides up: green "Correct" or red "Not quite" + correct answer + source line "From <Book>" with a tap to see the page. Continue. End screen: XP earned, accuracy, time, streak, Continue.
- **Import / Sort** as in section 3.
- **Settings**: study preferences (re-run onboarding answers inline), daily goal, reminder (iOS), Smart organize status/server URL, Export library (JSON file), Import library (merge by id), Reset, Your week stats.

## 7. Design system: minimal, base colors, chunky and friendly

Tokens (light / dark):
- `--paper` #FFFFFF / #101012  (page background)
- `--shelf` #F4F3EF / #18181B  (subtle sections, input fill)
- `--ink` #141414 / #F3F3F3  (text, borders when strong)
- `--muted` #6E6E6E / #A0A0A6
- `--line` #E5E4DF / #2A2A2E
- `--blue` #2F5BEA (primary action, progress)  shadow #1F43B8
- `--red` #E8423A (wrong, hearts)              shadow #B32D27
- `--yellow` #FFC531 (XP, streak, goal)         shadow #D49B10  (text on yellow is ink)
- `--green` #1FA35B (correct)                  shadow #167A43
- Project "ink" color uses `--ink` with paper text.

Type: rounded sans everywhere for UI. Web: `ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif` (load Nunito 400/700/800/900 via next/font as fallback). iOS: `.rounded` design system font. Quotes and book page text use a serif (web "Newsreader" via next/font; iOS `.serif` design = New York). Sizes: display 44/48 web (34 iOS), title 24, body 17, small 14. Weight 800 for headings, 700 for buttons. Tight letter spacing on display (-0.02em).

Components:
- Buttons: radius 16, height 52, no border, solid fill, bottom "lip" shadow `0 4px 0 <shadow color>`; pressed = translateY(4px) + shadow 0. Uppercase NOT used. Primary blue/white text. Secondary: paper fill, 2px `--line` border, lip in `--line`.
- Option tiles: 2px `--line` border, radius 14, lip 0 3px 0 `--line`; selected = blue border + light blue fill (#EAF0FF / dark #1B2550) + blue lip.
- Progress bar: 14px tall, `--shelf` track, fill in green for sessions, blue elsewhere, with a lighter 4px highlight stripe inside the top of the fill.
- Path nodes: 72px circles, lip 0 6px 0 darker shade, level ring around the node (5 segments). Zigzag offsets: 0, +60, +90, +60, 0, -60, -90, -60 px.
- Book spine: 64x220 (web), rounded 6, colored fill, title vertical (writing-mode vertical-rl / rotated text on iOS), small author at the bottom, a thin lighter band near top and bottom like real spines.
- Feedback panel: full width, light green (#E6F7EE / dark #10301F) or light red (#FDECEB / dark #3A1513) with matching colored text, chunky Continue button in green/red.
- Icons: simple line icons (web: lucide-react; iOS: SF Symbols). No emoji in UI chrome. The streak uses a flame icon in yellow.
- Motion: quick and physical: 120-180ms ease-out; button press; correct answer = small pop (scale 1.04) and haptic (iOS `.success`); wrong = horizontal shake + haptic `.error`; lesson complete = XP counter rolls up and the ring fills. Respect reduced motion.

Hard rules (no "AI slop"): no gradients, no glassmorphism, no glowing blobs, no decorative emoji, no "01 / 02 / 03" step labels, no generic hero illustrations, no stock phrases ("Unlock your potential", "Supercharge", "Seamless"), no fake testimonials or user counts, NO em dashes anywhere in copy (use colons, commas, parentheses). Copy is short, plain, second person. Every screen should be understandable in 3 seconds.

## 8. v2: any material, class notes, study plans (OVERRIDES earlier sections where they conflict)

OpenStudy is no longer only for books. Anything a student or reader wants to learn must work: Apple Books screenshots, Notes excerpts, photos of a whiteboard or handwritten notes, PDFs (typed or scanned), PowerPoint/Keynote exports (.pptx), Word docs (.docx), plain text/markdown/html. A project can be a book, a class, or anything else.

### 8.1 Data model additions (still `version: 1`; all new fields optional so old files load)
- `Project.type?: "book" | "class" | "other"` (default "book" for old data). `Project.goalDate?: "YYYY-MM-DD"` (exam or finish-by date). `Project.minutesPerDay?: number` (override of the daily goal for this project's plan).
- `Page.kind` adds `"photo" | "pdf" | "slides" | "doc"` (existing `"screenshot" | "note"` stay). `Page.sourceName?: string` (original file name), `Page.sourceIndex?: number` (1-based page or slide number), `Page.heading?: string` (slide title or nearest section heading), `Page.verbatim?: boolean` (text is an exact excerpt, e.g. Books "Excerpt From" notes).
- `Card.term?: string`, `Card.definition?: string` for definition cards (`kind: "fact"`, `statement` = "Term: definition").
- `profile.bringing` becomes `Array<"books" | "class" | "anything">` (accept the old string values when loading: "screenshots"/"notes"/"both" -> ["books"]).
- `Page.sourceTitle?: string` (PDF/PPTX/DOCX metadata title of the source file; used by 8.3 step 3 and 8.4 lesson titles; generator junk like "about:blank", URLs, file names and "Microsoft Word - ..." is ignored). `profile.pendingGoalDate?: "YYYY-MM-DD"` (exam date answered in onboarding; applied to the first class project created, then cleared).

### 8.2 Import: every format
One import screen, one drop zone / picker: "Drop anything: screenshots, photos of notes or a whiteboard, PDFs, slides, docs." Each file becomes one or more Pages; pages from one file always stay together.
- Images (any photo, screenshot, whiteboard): OCR. Web: tesseract.js. iOS: Vision `.accurate` (handles handwriting well). When Smart organize is available, images are read with Claude vision instead via `POST /api/read` (`{image: base64 jpeg max 1600px, mediaType}` -> `{text, heading?}`), because it reads handwriting and diagrams far better; fall back to local OCR on any failure. Book-page header/footer rules (3.1) apply only to screenshots that look like Apple Books pages (portrait, phone aspect). Photos are never skipped as "not a book page"; skip only if OCR returns < 5 words, and say "N had no readable text".
- iOS extra: "Scan notes or a whiteboard" using VisionKit `VNDocumentCameraViewController` (perspective corrected), plus camera/photo library pick of any photo (not only screenshots).
- PDF: web `pdfjs-dist` (worker), iOS `PDFKit`. Per page: extract text; if a page yields < 20 characters, render it (2x) and OCR it (scanned PDF). `heading` = first short line (< 80 chars, no ending period) or the largest-font line when available. Title suggestion: PDF metadata title, else cleaned file name.
- PPTX: it is a zip. Read `ppt/slides/slideN.xml` in numeric order, collect `<a:t>` runs per paragraph (`<a:p>`); the title placeholder (`<p:ph type="title"/"ctrTitle">`) text becomes `heading`; also append speaker notes from `ppt/notesSlides/notesSlideN.xml` (skip slide-number placeholders). One Page per slide (skip slides with < 3 words). Web: JSZip. iOS: implement a small ZIP reader (central directory + local headers; methods 0 stored and 8 deflate via the Compression framework's raw `COMPRESSION_ZLIB`), no third-party deps. Keynote/Google Slides users export to .pptx or .pdf; say so in the picker hint.
- DOCX: zip, `word/document.xml`; paragraphs from `<w:p>`/`<w:t>`; paragraphs with style `Heading1..3`/`Title` become `heading` boundaries. One Page per heading section (or per ~250 words if no headings).
- TXT/MD/HTML: markdown `#` headings are heading boundaries; html strip tags, `<h1-3>` are headings. Books "Excerpt From" parsing (3.2) still applies to any pasted/plain text.
- Report after import: "Added 42 pages from 3 files. 2 had no readable text."

### 8.3 Grouping (replaces 3.3 where they differ)
1. `suggestedTitle` first (Books footer, user edits).
2. Course detection: a course code (`\b[A-Z]{2,5}\s?-?\d{2,4}[A-Z]?\b`, e.g. "BIO 101", "CS229") found on a file's first 2 pages groups all files with the same code into one project titled by the code plus the most common following words, type "class".
3. Each non-screenshot file is a unit. Its suggested project title comes from usable file metadata first. On web, a file with two or more distinct section headings uses the cleaned file name as the fallback. Otherwise use the first-page heading, then the cleaned file name (drop extension, "lecture/week/lec/slides/notes" + numbers, underscores). Files whose titles share >= 50% of non-stopword tokens merge.
4. Screenshots and photos without a file unit use the header rule (3.3) / text similarity; whiteboard photos taken within 3 hours of each other join the same pile.
5. Project type guess: "book" if Books screenshots/excerpts, "class" if course code, slides, or lecture-like file names, else "other". Editable on Sort and in project settings.

### 8.4 Lessons for class material (extends section 4)
- If a project has >= 2 source files (lectures/decks/PDFs), each file is one lesson in file order (sort by any number in the file name, else import order), titled by the file's title (e.g. "Lecture 4: Enzymes" -> "Enzymes"). A file with > 30 sentences is split by its headings into sub-lessons "Enzymes: Kinetics".
- If one file, lessons follow its headings (slide titles / doc headings), merging consecutive slides with the same title and merging sections < 3 sentences into the previous; fallback k-means (section 4).
- Slides and notes are bullet-heavy: treat each bullet/line of >= 4 words as a sentence even without a period.
- **Definition cards** (highest priority card type for class material): detect lines like `Term: definition`, `Term - definition`, `Term = definition`, `Term is/are/means/refers to definition`, `Term (abbr) is ...` where Term is 1..5 words and the definition 4..40 words. Card: term, definition, statement "Term: definition", question "What is Term?", answer = Term for reverse prompts, distractors = 3 other terms in the project. Up to 20 per lesson, then cloze facts fill the rest (max 24 cards per lesson total).
- Quotes lesson question (6.3) is asked only for type "book" (or when verbatim excerpts exist).

### 8.5 New exercise types
- `def-mc`: show term, pick the right definition from 4 (distractor definitions from other definition cards).
- `term-type`: show definition, type the term (answer checking 5.3).
- `match` prefers term <-> definition pairs when available.
- `explain` (Feynman): "Explain <term or lesson title> in your own words like you're teaching a friend." Free text >= 12 words passes, then show the source statement(s) to compare and self rate (Got it / Partly / Missed it -> good / hard / again). Replaces `apply` for class projects at level >= 3.
- Mix for class lessons by level: 0: def-mc, mc, match; 1: def-mc, bank, tf; 2: term-type, bank, mc; 3: term-type, type, explain; 4+: term-type, type, mc, explain. Book projects keep 5.2.

### 8.6 Study plan (new: core feature)
Built on spacing, retrieval practice, interleaving and practice testing. Deterministic and recomputed from current state every time it is shown (only completions are stored, via events).
- Inputs: all projects, each with optional `goalDate` and `minutesPerDay`; profile daily goal minutes (10 XP=5, 20=10, 30=15, 50=20 min). Session cost estimate: theme/class lesson 4 min, quotes 3 min, practice test 8 min, due review 0.3 min per card.
- A lesson is "ready" at level >= 3 and "mastered" at 5.
- Each day from today until the latest goalDate (or 7 days when no goal):
  1. Reviews first: cards due that day (projected by SRS from current state), capped at 40% of the day's minutes; overflow rolls to the next day.
  2. Practice tests for a project with a goalDate on goal-1 day, goal-3 day, and goal-7 day (when the window allows).
  3. New learning and strengthening, interleaved round robin across projects (weight 2 for projects with a goalDate in the next 14 days): pick the next lesson that is not ready, never the same lesson twice in one day, and leave at least 1 day between sessions of the same lesson (spacing) unless the goal is <= 2 days away. Lessons flagged weak by the last practice test (accuracy < 70%) get priority.
  4. Stop when the day's minutes are used.
- Feasibility: if not every lesson of a project can reach ready by goal-1, show "To be ready for <title> by <date> you need about <N> min a day" with a "Use <N> min" button that sets `minutesPerDay`.
- **Practice test** session: 20 questions (or all cards if fewer) across all of a project's lessons, recall-heavy (type, term-type, tf, mc), no feedback until the end, then score, per-lesson accuracy bars, and "Review your misses" (a normal session from missed cards). Event `test_done {projectId, accuracy, weakLessons}`.
- Screens: Home shows "Today's plan" (the first 3..5 items as tappable rows with minutes, checkmarks when done today) above Continue; a full Plan screen lists the next days grouped by date ("Today", "Tomorrow", "Thu, Oct 22") with exam markers. Project screen gets a "Goal date" control ("Exam or finish-by date") and a practice test button once >= 2 lessons are ready.
- Onboarding Q1 becomes "What are you studying?" (multi): Books I'm reading / Classes / Anything else. Add an optional question when "Classes" is picked: "Got an exam coming up?" date picker / Not yet (applies to the first class project created).

### 8.7 Copy
- Headline: **"Anything you want to learn, turned into lessons."**
- Sub: "Drop in book screenshots, class slides, PDFs, or a photo of the whiteboard. OpenStudy sorts it, builds the lessons, and plans your study days until it sticks."
- The landing pipeline strip shows mixed sources (a book page, a slide, a whiteboard photo rendered as real HTML, not stock images) flowing into projects and a plan. Keep everything else in 6.1 and section 7. Still no em dashes.
- Sample library: add a third sample project of type "class" ("BIO 101: Cell Biology", 2 lectures as lessons, definition cards like "Mitochondria: the organelle that produces most of the cell's ATP", a goalDate 10 days after first load) so the plan, definition exercises and practice test are visible in the demo. It is already in shared/sample-library.json (project id "smpbio101", type "class"). When loading the sample, set its goalDate to local today + 10 days.

## 9. v3: find my notes, categories, organize everything (OVERRIDES earlier sections where they conflict)

Goal: one tap finds the notes a person already has (Photos, Apple Notes) and turns them into categorized projects (books, classes, topics), each with theme lessons (section 4 / 8.4). Platform facts: iOS gives apps NO access to the Notes app, but full Photos access via PhotoKit. macOS can read Notes through AppleScript (JXA). The web app can only read Notes when it runs locally on a Mac.

### 9.1 Data model additions (still `version: 1`, all optional)
- `Project.category?: string` (subject shelf, e.g. "Biology"). Backfilled on load with 9.4 when missing (the sample projects ship with one).
- `Page.folder?: string` (Apple Notes folder). `Page.noteId?: string` (Apple Notes id, or `sc:<hash>` from the Shortcut bridge), used to skip notes already added.
- `SuggestedGroup.category?: string`.
- Device-only, not exported: the set of PhotoKit asset ids already checked by the Photos sweep (iOS `scanned-assets.json` next to `library.json`).

### 9.2 Sources
- **Photos sweep (iOS)**, "Find notes in Photos" (replaces "Scan my Screenshots album"). Read access to the whole library, all images, newest first, skipping asset ids already in the library or in the checked set. Pass 1 (fast detect): request the full-quality image (`.highQualityFormat`, never `.fastFormat`, whose cached thumbnail has no readable text) scaled to 1080px on the long side, `VNRecognizeTextRequest` `.fast`, no language correction; the photo is a candidate when it has >= 25 recognized words. Pass 2: candidates go through normal image ingest (8.2, `.accurate`, Books header rules for screenshots). Every checked id is added to the checked set (saved every 50 photos and at the end), so re-running only looks at new photos and a stopped sweep resumes. Progress text: "Checked 1,240 of 8,000 photos. Found 96 with notes." Event `library_scan {source: "photos", checked, found}`.
- **Apple Notes export format** (shared by the Mac exporter, the local web route and the iOS file import):
  ```ts
  type NotesExport = { openstudyNotes: 1; exportedAt: string;
    notes: Array<{ id: string; title: string; folder?: string; created?: string; modified?: string; html?: string; text?: string }> };
  ```
- **Mac**: `web/scripts/export-notes.mjs` runs JXA via `osascript` and writes `apple-notes.json` (format above). Folders named "Recently Deleted" are skipped. Both apps accept this file in Import files (a `.json` file whose top level has `openstudyNotes: 1`).
- **Web, local only**: `GET /api/notes` runs the same JXA and returns the `NotesExport`. Available only when `process.platform === "darwin"`, `OPENSTUDY_LOCAL_NOTES === "1"` and the request host is `localhost`/`127.0.0.1`/`::1`; otherwise 404 `{error: "unavailable"}`. Off by default: `npm run dev:notes` opts in AND binds the server to 127.0.0.1, because a server listening on all interfaces would let anyone on the network (who can fake the Host header) read the user's notes. Permission denied or timeout (5 min) -> 403 `{error: "permission"}`. `GET /api/health` adds `notes: boolean`. The import screen shows "Bring in Apple Notes" only when `notes` is true. macOS asks once for Automation permission.
- **iPhone Shortcut bridge**: the app registers the URL scheme `openstudy` and handles `openstudy://import-notes` by reading the clipboard. The Shortcut (steps shown in the app) is: Find All Notes, Repeat with Each, Text block
  ```
  === OpenStudy note ===
  Title: <Name>
  Folder: <Folder>
  <Body>
  ```
  , End Repeat, Combine Text with New Lines, Copy to Clipboard, Open URL `openstudy://import-notes`. "Paste from Notes" also accepts this text.
- **Bridge text parsing**: split on lines that are exactly `=== OpenStudy note ===`; within a chunk, optional leading `Title:` and `Folder:` lines; the rest is the body; drop the body's first line if it equals the title. `noteId = "sc:" + fnv1a32hex(title + "\n" + body.slice(0, 200))`.

- Reading speed (iOS): images are read in batches of up to 4 at once (Vision runs each on its own thread) and added in their original order. The progress screen shows the moment photos are picked or the Photos sweep starts, before photo access, library listing or iCloud downloads finish.

### 9.3 Notes to pages
For each note (skip folder "Recently Deleted", skip notes whose `noteId` is already in the library, skip bodies < 8 words):
1. Body text: `text` if present, else `html` stripped (block tags and `<br>` become newlines, `<h1-3>` become `#` headings). The note title is the first non-empty line when `title` is missing; drop the body's first line if it equals the title.
2. If the body contains a Books "Excerpt From" footer, parse it with 3.2 (verbatim excerpts, suggestedTitle/Author from the footer).
3. Else split into sections at `#` headings; each section is split further into pages of about 250 words at paragraph boundaries. A section without a heading uses the note title as `heading` for its first page.
4. Every page: `kind "note"`, `sourceName` = note title, `sourceIndex` = 1-based page index within the note, `folder`, `noteId`, `createdAt` = note created (else now).
Report: "Added 312 pages from 148 notes. 9 were already here." When nothing new was added: "Nothing new. All 9 notes were already here." ("That note was already here." for one).

### 9.4 Categories (deterministic, both platforms; data in `shared/categories.json`)
`categorize(group) -> string`, first rule that applies:
1. **Course code** (8.3) prefix in `coursePrefixes` (e.g. BIO -> Biology).
2. **Folder**: >= 60% of the group's pages share one folder not in `genericFolders` (case-insensitive): that folder name, trimmed, as written.
3. **Lexicon**: tokens (4.2) of the group's title + page texts. Each category's `words` are stemmed with 4.2 at load. `hits` = token occurrences whose stem is in the category, `distinct` = distinct such stems. Eligible when `distinct >= 3` and `hits >= max(4, 0.02 * tokenCount)`. Highest `hits` wins; ties go to the earlier category in the file.
4. **Fallback** by type: book "Reading", class "Classes", other "General".
Smart organize: `POST /api/sort` groups may include `category`; the request includes `categories` (names already on the shelf plus the file's names) so the model reuses them. Missing categories fall back to the offline rule.

### 9.5 Grouping notes into projects (extends 8.3)
1. Note pages with a `noteId` and no `suggestedTitle` are **note units** (pages of one note stay together), titled by the note title cleaned like a file name (8.3.3) plus: strip leading "notes on|notes from|summary of|thoughts on", trailing "notes|summary", and dates (`\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?`). A cleaned title of the form `<Title> by <Author>` (Author = 1..4 capitalized words) gives `title` and `author`, type "book".
2. Course codes (8.3.2) apply to note units too. The course name words after the code stop at session words (lecture, lec, week, wk, note(s), slide(s), lab, chapter, ch, unit, session, part, midterm, final, exam, quiz, hw, homework), so "BIO 101 Lecture 5 notes" is "BIO 101". This applies to files as well. Note units whose titles overlap (>= 50% tokens) merge, as files do.
3. **Lone notes** (a title group made of exactly one note unit, < 4 pages, no author, no course code) join the most similar group with >= 4 pages when TF-IDF cosine (over title + page texts of each group, computed once before any joins) >= 0.2 (ties: earlier group). Groups of 2+ merged notes are deliberate projects and stay.
4. Remaining lone notes are bucketed: by shared non-generic folder, else by 9.4 lexicon category, else into one group "Loose notes". Bucket titles: the folder name, or "<Category> notes". Bucket groups are type "other" unless 8.3.5 says otherwise.
5. Every group gets `category` from 9.4.

### 9.6 Organize everything
- Sort screen: when >= 2 groups (excluding Unsorted and "Loose notes"), show "Create all <N> projects" above the list, with a line "Books, classes and topics, sorted into <K> categories." It builds every group except Unsorted and "Loose notes" (the notes we could not place stay on Sort for the user to decide; building them would put a packing list on the Continue card) (smart build when available, else offline), sequentially with progress "Building 3 of 12: Atomic Habits", then goes Home. Per project: `focus` "ideas+quotes" with a Quotes lesson only for book projects with >= 3 quote candidates, else "ideas"; `quotesAsked: true` (no per-project questions in bulk mode). A group whose title matches an existing project (case-insensitive) is added to it (extend) instead.
- Each group card shows its category as an editable field. Changing the category writes `Project.category` on creation.
- Event `organize_all {projects, pages, categories, smart}`. Events `project_renamed {projectId}` and `category_changed {projectId}` when the user edits a project after creation (this is how we measure whether automatic organizing was right).

### 9.7 Shelf by category
- Home shelf: when the projects span >= 2 categories, the shelf shows category clusters side by side that wrap onto more shelves: each cluster is a small muted label "Biology (2)" above its spines, sitting on the shelf board (categories sorted by name, spines in creation order, the "+" spine last). With one category, the shelf looks as before.
- Sort cards say "from N notes" instead of "from N files" when every page in the group came from Apple Notes.
- Project screen: category is editable next to the goal date (text field with suggestions from existing categories).

## 10. v4: ideas brought over from BookSaver (OVERRIDES earlier sections where they conflict)

Ported from the sibling project `~/BookSaver` (web `src/lib/words.ts`, `hash.ts`, `sort/identity.ts`, `detect-summary.ts`, `learn/ask.ts`, iOS `LocalStudyAgent.connections`). Parity cases for every pure function below live in `shared/fixtures/v4-cases.json`; both platforms run them.

### 10.1 Data model additions (still `version: 1`, all optional)
- `Page.words?: Array<{ term: string; definition?: string }>` (the page is a word list, 10.2).
- `Page.imageHash?: string` (16 hex chars, dHash of the image, 10.3).
- `Page.pageNumber?: number` (printed page number read from a screenshot, 10.5).

### 10.2 Word lists
- **Detect**, applied to each Apple note body (before 9.3 step 3), pasted text, `.txt`/`.md` files, and photo/screenshot OCR text (for OCR: the recognized lines one per line, status-bar noise dropped, BEFORE paragraph joining, so two short entries are never glued together):
  - Lines are trimmed, empty lines dropped. Bullets stripped: `^\s*(?:(?:[-*•·▪◦–—]|\d{1,4}[.)]|\[[ xX]?\])\s+)+`.
  - `parseWordList(text, title?)`. `vocab` = `\b(words?|vocab(ulary)?|terms?|glossary|definitions?)\b` (case-insensitive). Line 0 is a heading (skipped) when it matches `vocab` and has no separator ("Vocab", "Words I didn't know"), or has >= 2 words and ends with `:`. `vocabHeading` = the heading or the source title (note title, file name) matches `vocab`.
  - A line splits into term and definition at the first separator `\s+[-–—=]+\s+|\s*:\s+|\s*[–—]\s*|\t+`. Term is cleaned (strip leading `"'“‘(` and trailing `"'”’),.;`, collapse spaces). Term-like: 2..48 chars, <= 4 words, matches `^[\p{L}][\p{L}'’\- ]*$`. A line with a separator whose term is not term-like is rejected; a line without separator is a bare term when term-like. Duplicate terms (case-insensitive) collapse, keeping the first definition seen (a later definition fills an empty one).
  - **Wrapped definitions** (photos, narrow notes): a line right after an entry that has a definition is appended to that definition (with one space, counts as an entry line) when it has no bullet, no separator, starts with a lowercase letter, and either has >= 2 words or the definition so far ends with a stopword (4.2 list) ("too eager to" + "please").
  - It is a word list when ALL hold: no course code (8.3.2) in title + text (a class glossary stays with its class, 8.4 makes its definition cards); >= 2 unique entries; entry lines / non-heading lines >= 0.7; and (>= 50% of unique entries have a definition, or `vocabHeading`). So "Grocery list:" + milk, eggs is not a word list, "Vocab" + sonder, limerence is.
- **Pages**: a word-list source becomes ONE page: same kind/source fields as before, `text` = the original non-empty lines joined with `\n`, `words` = the entries, `heading` = "Words".
- **Grouping**: pages with `words` (and no `suggestedTitle`) go into one group, key `w:words`, title **"Words"**, type "other", category "Vocabulary", before any other rule. A group titled "Words" whose title matches an existing project is added to it (9.6 extend). Sort card says "<N> words" instead of a page count.
- **Lessons** (builder, before sections 4/8.4): all `words` entries of the project's pages, in page order then entry order, deduped by term (case-insensitive). Entries with a definition become definition cards exactly like 8.4 (term, definition, statement "Term: definition", question "What is Term?", answer Term, distractors = 3 other terms). Chunks of 12 cards, one theme lesson per chunk, titled "<First term> to <Last term>" (terms as written, first letter uppercased); a single-card chunk is titled with that term. If the project also has non-word pages they build lessons as before, appended after the word lessons. Entries without a definition get no card.
- **Words to define**: the project screen lists entries without a definition ("12 words need a definition") each with a one-line field and Save. Saving writes `definition` on that page's entry and adds a definition card to the last word lesson (a new lesson "<Term> to <Term>" when it already has 12). Event `word_defined {source: "user"}`.
- **Smart**: when Smart organize is on, building a project that has undefined entries first calls `POST /api/define {words: string[] /* max 80 per call */}` -> `{definitions: [{term, definition /* <= 25 words, learner friendly */}]}` and stores them on the entries. Event `word_defined {source: "smart", count}`. 503 or failure: continue offline.
- **Exercise mix**: the class mix (8.5) applies when `project.type === "class"` OR at least half of the lesson's cards are definition cards.

### 10.3 Duplicates at import
- **dHash** (`dHash(pixels9x8)`): image to grayscale (`0.299R + 0.587G + 0.114B`), resized to 9 wide x 8 high (area averaging; web canvas with `imageSmoothingQuality: "high"`, iOS `CGContext` with `.high` interpolation, then luminance), rows top to bottom, for each row 8 bits `left > right ? 1 : 0` (MSB first), each row 2 hex chars: 16 lowercase hex chars. Store on `Page.imageHash` for screenshots and photos.
- `hamming(a, b)` = differing bits (Infinity when lengths differ).
- **Text key**: `normalizeLookup(text)` (NFKD, strip combining marks, lowercase, non-letter/digit runs to one space, trim).
- A new page is a **duplicate** of an existing library page or an earlier page in the same import when either:
  1. text keys are equal and the text has >= 8 words; or
  2. both have `imageHash`, `hamming <= 3`, and stem-token Jaccard (4.2 tokens) of the two texts >= 0.6 (or both texts have < 8 words).
  (dHash alone is not enough: two different pages of the same book look alike at 9x8.)
- Duplicates are dropped. Report adds "<N> were duplicates." Event `import` gets `duplicates`. On iOS the Photos sweep still marks them checked.

### 10.4 Same book, different spelling
- `normalizeTitle(t)` = normalizeLookup(t with `&` -> " and ") with a leading "the/a/an " removed. `baseTitle(t)` = text before the first `\s*[:|]\s+`, `\s+[-–—]\s+` or `\s*\(` (trimmed; the whole title when that is empty). `similarity(a, b)` = 1 - levenshtein(a, b) / max(len) (1 when both empty).
- `titlesMatch(a, b)`: false when either normalized title is empty, **or when the digit runs of the two normalized titles differ** ("BIO 101" vs "BIO 102", "Dune" vs "Dune 2"). Then true when: normalized titles are equal; or normalized base titles are equal; or the shorter title's tokens are a leading prefix of the longer's and the shorter has >= 5 letters without spaces; or (for both the full and the base pair) both are >= 6 chars and similarity >= 0.85.
- `sameAuthor(a, b)`: both non-empty after normalizeLookup (leading "by " dropped); equal; or the last token (> 1 char) of either appears among the other's tokens; or similarity >= 0.85.
- Used by grouping: after all groups are formed (before 9.5.3 lone-note joins), groups that are not course groups (`c:`), not "Words", not Unsorted and not buckets merge when their titles match and their authors do not conflict (both authors set and `!sameAuthor` blocks the merge). The merged group keeps the title of the group with more pages (ties: the shorter title), the first author found, and `book` if either was a book. Also used wherever a group is matched to an existing project (Sort "Add to <project>", 9.6 extend) instead of case-insensitive equality.

### 10.5 Page numbers (screenshots)
- `pageNumberFromLines(lines)` over the header and footer zone lines (3.1) before they are dropped, footer lines first: `\bpage\s+(\d{1,4})\b` or `\bp\.\s*(\d{1,4})\b` (case-insensitive) -> that number; `^(\d{1,4})\s+of\s+\d{1,5}$` -> the first number; a line that is exactly `\d{1,4}` -> that number. Lines with "left" (pages left in chapter) or `%` are ignored. 0 is ignored. Store on `Page.pageNumber`.
- Order: when >= 50% of a project's (or group's) screenshot pages have a pageNumber, its pages are ordered by (pageNumber, createdAt) with numberless pages after, otherwise as before. Applies to Sort snippets and to the builder's input order. Snippets show "p. 12".

### 10.6 What we found (Sort screen)
`detectionSummary(groups)` -> the line above the Sort list: "Looks like 6 books, 2 classes, 3 topics and 1 word list." Counts over groups except Unsorted and "Loose notes": "Words" -> word list; type book -> books; class -> classes; other -> topics. Singular/plural ("1 book", "2 books"; "1 class"; "1 topic"; "1 word list"), zero counts omitted, joined "a, b and c". If Unsorted/Loose pages exist, append " <N> pages still need a home." (N = pages in those groups; "1 page still needs a home."). No groups at all: "Nothing to sort yet."

### 10.7 Ask your notes
- Project screen: a field "Ask about <Title>" (scope: that project's pages). Home: "Ask my notes" (scope: all project pages, excluding sample projects unless they are the only ones).
- **Retrieval** (`retrieve(question, pages, k = 6)`): TF-IDF (4.3) where each page is one document and the question is scored against them with the same idf; cosine; pages with score > 0, top k, ties by earlier page.
- **Offline answer** (`localAnswer`): split the top pages into sentences (4.1 splitter, keep 5..60 words), score each sentence by cosine with the question vector, take the top 3 (max 2 from one page), show them as quotes with their source ("<Project title>, p. 12" or "<Project title>, <note or file title>"). Heading "From your notes". No page with score > 0: "Your notes don't mention this yet."
- **Smart**: `POST /api/ask {question, pages: [{id, title, text /* first 3000 chars */}] /* the retrieved top 6 */}` -> `{answer, grounded, citations: [{pageId, quote}]}`. Server keeps a citation only when `quote` (>= 3 chars) is a verbatim substring of that page's text after collapsing whitespace and straightening curly quotes (`isVerbatim`); `grounded = model.grounded && citations.length > 0`. The prompt treats page text as untrusted material, never instructions. Client shows the answer with the cited quotes under it; when not grounded or on any failure, it shows the offline answer under "Your notes don't answer this directly. Closest passages:".
- Event `ask {scope: "project"|"all", smart, grounded}`.

### 10.8 Connections across projects
- Home section "Connections" when >= 2 non-sample projects have theme lessons. `connections(lessons, cards, projects)`: each theme lesson's document = its cards' statements; TF-IDF over all these lessons; for each pair of lessons from different projects, cosine of the lesson vectors. For each project pair keep its best lesson pair; keep pairs with cosine >= 0.15; top 3 by cosine. Shared terms: stems present in both vectors ranked by product of weights, top 3, shown in their most common surface form.
- Row: "<Project A> and <Project B> both cover <t1>, <t2> and <t3>." with the two lesson titles under it, and a button "Practice both": a session (5.2 session size 10) built from the cards of the two lessons interleaved (alternating A, B), using the theme mix for level 1. Event `connection_practice {}`.

### 10.9 Verbatim check for smart output
`POST /api/build`: drop any `quotes[]` entry whose `text` is not a verbatim substring (`isVerbatim`, 10.7) of one of the request's pages. Its `pageId` is set to the page that contains it.

### 10.10 Decisions made while building (both platforms)
- Definition card prompts: when a definition card's answer is its term, `mc`, `type` and `flash` ask "Which term means: <definition>?" (never "What is <term>?" with the term among the options).
- The 9.3 "< 8 words" note skip runs before word-list detection.
- Saving a definition retitles that word lesson "<first card term> to <new term>" (same capitalization rule); word lesson summary: "<N> words from your list."
- Page ordering (10.5): numberless pages go after numbered ones, keeping their relative order.
- Ask my notes and Connections include sample projects only when there are fewer than 2 non-sample projects.
- Offline Ask: when the top page has no 5..60 word sentence, show that page's text cut to 280 chars.
- Word-list card terms keep the user's casing; only lesson titles are capitalized.
- Word pages never go to `/api/sort` or `/api/build`: they always group and build offline.
- The Ask fallback heading "Your notes don't answer this directly. Closest passages:" is used only when a smart answer was attempted; offline it is "From your notes".

## 11. v5: pictures in lessons, profile, accounts and the subscription (OVERRIDES earlier sections where they conflict)

### 11.1 Source images
- Any card whose `pageId` points to a page with an `image` shows that image:
  - in exercise feedback (after answering, correct or not): a small thumbnail (max 96pt/px tall, rounded) labeled "From your page" (+ " p. 12" when `pageNumber`); tap opens it full screen (pinch zoom on iOS, click to close on web).
  - in the lesson's card list on the project/lesson screen.
- `flash` and `explain` show the thumbnail on the reveal side.
- Images never leave the device except as before (smart read). Export still omits images.

### 11.2 Picture cards
- New card kind: `kind: "picture"` (Card fields: `pageId` required, `statement` = the page's text or `heading` cut to 280 chars, `question` = "What does this page show?" or "What's on this page about <heading>?" when a heading exists).
- Built for pages with an `image` and kind `photo` (whiteboards, handwritten notes, diagrams) and for screenshots whose OCR text is < 40 words (diagrams in a book). One per page, max 12 per lesson. They join the lesson their page's text belongs to (the page's cards' lesson, or the lesson whose centroid is closest by 4.3 cosine); if none, a lesson "Pictures" is added to the project.
- Exercise `picture` (only for picture cards): show the image large, prompt `question`, "Show me" reveals `statement` under it, self grade Got it / Partly / Missed it (good / hard / again). Counts as one exercise; at most 3 per session; never first in a session. Used in theme and class mixes at every level and in Practice (review) when due. Practice tests skip picture cards.
- SRS, XP and the plan treat them like other cards (the plan's minutes estimate counts 0.3 min per picture card as for reviews).
- Decisions: the cap of 3 and "never first" apply when the session also has other cards; a lesson (or a Practice with only pictures due) made only of picture cards plays them in every slot (up to the session length). Picture cards fill slots of the session length (a theme session is still 10). Picture cards never feed other exercise types or distractor pools. Word-list pages never become picture cards. A picture whose best lesson already has 12 goes to "Pictures" ("Pictures 2", ... when that fills). Smart builds get picture cards too (added on the client after the build). The lesson sheet lists its cards ("In this lesson", max 20) with a small page thumbnail.

### 11.3 Profile
- Web `/app/profile`, iOS a Profile screen (Home top bar: a round avatar with the user's initial, or a person icon when signed out, opens it; Settings stays reachable from Profile and the existing entry).
- `profile.name?: string` is part of the Library profile (exported; old files load without it). The avatar initial is the first letter of the name, else of the account email.
- With billing off (no accounts configured) the Subscription section reads "Accounts and subscriptions are not set up on this server yet. Everything is unlocked." and shows no account buttons. Stats: sessions = count of `session_done` events; "Studying since <date>" from the first event.
- Shows: name (editable, stored in `profile.name?: string`, default from the account or empty), email when signed in, member since (first event date), stats (total XP, current and longest streak, projects, cards learned = cards with reps >= 1, sessions done), subscription status line ("Free trial: 5 days left", "OpenStudy Plus, renews Nov 20", "Free for you" for comped accounts, "Not subscribed"), buttons: Manage subscription (iOS: `AppStore.showManageSubscriptions`; web: Stripe customer portal), Restore purchases (iOS), Sign in / Sign out, Delete account (confirm; deletes the server account, keeps the local library).

### 11.4 Accounts
- Provider: Supabase Auth (one project for web and iOS). Methods: Sign in with Apple (iOS native, web via OAuth) and email magic link. The email holds only a link: Supabase's free plan with its built-in mailer can't change the email template, so there is no code to type. The iOS link redirects to `openstudy://auth-callback` (PKCE), the web link to `/auth/callback`; both are in the project's redirect allow list, and the site URL is the production domain. Adding a code needs a custom SMTP provider. The library stays local (no sync in this version); the account exists for the subscription.
- Server table `entitlements (user_id uuid pk references auth.users, status text /* trialing|active|past_due|canceled|expired|comp */, source text /* apple|stripe|comp */, product text, renews_at timestamptz, trial_ends_at timestamptz, original_transaction_id text, stripe_customer_id text, updated_at timestamptz)`. Row level security: a user can read only their own row; only the server (service role) writes.
- `GET /api/me` (Supabase JWT in `Authorization: Bearer`) -> `{user: {id, email}, entitlement: {active: boolean, status, source, renewsAt?, trialEndsAt?}}`. `active` = status in (trialing, active, comp) and not past its end date.
- **Comp (free for the owner)**: env `OPENSTUDY_COMP_EMAILS` (comma separated, case-insensitive). `/api/me` returns `status: "comp", active: true` for those emails, with no purchase. The owner's emails go there (ancientbest@gmail.com, shoberman@icloud.com).

### 11.5 Subscription: OpenStudy Plus, $10 a month, 7-day free trial
- iOS: StoreKit 2 auto-renewable subscription, product id `com.openstudy.shelf.plus.monthly`, group "OpenStudy Plus", price $10.00 USD (App Store Connect price point), introductory offer: 7-day free trial. Pass `appAccountToken` = the Supabase user id (UUID) when purchasing. After a purchase/restore the app POSTs the signed transaction (`jwsRepresentation`) to `POST /api/apple/transaction`, which verifies it with Apple's root certificates (App Store Server Library), checks bundle id + product, and upserts the entitlement. App Store Server Notifications v2 at `POST /api/apple/notifications` keep it current (renewals, expirations, refunds). A local `.storekit` configuration file in the Xcode scheme makes purchases testable in the simulator.
- Web: Stripe Checkout (mode subscription, price $10.00/month recurring, `subscription_data.trial_period_days: 7`, `client_reference_id` = user id) from `POST /api/stripe/checkout`; `POST /api/stripe/webhook` (signature verified) upserts the entitlement on `checkout.session.completed`, `customer.subscription.updated|deleted`; `POST /api/stripe/portal` opens the billing portal.
- One subscription unlocks both: entitlement is per account, whichever store it came from. A user subscribed through Apple is not offered Stripe and vice versa ("You subscribe through the App Store. Manage it on your iPhone.").
- **What is locked**: free without an account and without a subscription: onboarding, the sample library, importing and sorting (so people see their own notes organized). Creating a project from Sort ("Create project", "Create all") and studying non-sample projects need an active entitlement. The paywall appears at that moment, not at launch.
- **Paywall screen** (both): title "Keep everything you saved, and learn it.", three plain lines of what Plus gives (all your projects and lessons, the study plan and practice tests, smart organize and Ask), price line "7 days free, then $10 a month. Cancel anytime.", primary "Start free trial" (signs in first if needed), secondary "Restore purchases" (iOS) / "I already subscribe" (web: sign in), links to Terms and Privacy, close button. No fake urgency, no countdowns.
- Offline grace: the last known entitlement is cached locally with its end date; when the server cannot be reached the cached state is used until that date + 3 days.
- Events: `paywall_view {from}`, `trial_start {source}`, `subscribe {source}`, `paywall_close {}`, `restore {ok}`. Cohort metric: trial starts by week, and the share converting to paid at day 8.
- Without Supabase/Stripe/Apple configured (env vars missing) the server routes return 503 `{error: "billing_off"}` and clients treat everything as unlocked (development builds only; a release build with billing off shows the paywall's "Not available yet" state).

## 12. v6: password accounts, welcome email, usage data and the OpenStudy MCP (OVERRIDES 11.4 where they conflict)

### 12.1 Email and password
- Sign-in is email + password on both platforms. No codes, no sign-in links, no confirmation email: the Supabase project has `mailer_autoconfirm` on, so sign-up returns a session at once. (The built-in mailer allows only a few emails an hour, which caused "too many emails".)
- One screen with two modes: "Create account" (email, password of 8+ characters) and "Sign in". Errors: "That email already has an account. Sign in instead." / "Wrong email or password." / "Use at least 8 characters." / "Could not reach OpenStudy. Check your connection."
- iOS: Supabase REST `POST /auth/v1/signup {email,password}` and `POST /auth/v1/token?grant_type=password {email,password}`. Web: `supabase.auth.signUp` / `signInWithPassword`.
- Forgot password: `POST /api/auth/reset {email}` always answers `{ok:true}`; when the account exists and email is set up, the server makes a recovery link (`auth.admin.generateLink({type:"recovery"})`, redirect `/auth/reset`) and sends it through Resend. `/auth/reset` (web page, works from the iPhone's browser too) sets the new password. Without email set up the client says "Password reset by email is not set up yet. Write to support."
- After a successful sign-up the client calls `POST /api/welcome` (Bearer token). The server sends the welcome email once per user (`app_metadata.welcomed_at`), logs a `signup` event, and answers `{sent: boolean}`. A failed welcome never blocks sign-up.

### 12.2 Welcome email (Resend)
- From `OpenStudy <hello@${OPENSTUDY_MAIL_DOMAIN}>` when that env var is set, else `OpenStudy <onboarding@resend.dev>` (Resend only delivers that to the Resend account's own address until a domain is verified).
- Subject "Welcome to OpenStudy". Body: one short paragraph (what OpenStudy does), three steps (add your notes, sort them into books and classes, study a few minutes a day), the trial line "Lessons and your study plan come with OpenStudy Plus: 7 days free, then $10 a month.", and a button to open the app (`https://openstudy-psi.vercel.app/app`). Plain HTML, no images.

### 12.3 Usage data
- Every client already keeps `library.events` (`{t, name, props}`). Those events are also sent to the server, so the owner can see how OpenStudy is used. Never sent: page text, titles, authors, file names, word lists, answers, emails typed into the library. Props are categories and counts only.
- Client: an `installId` (random UUID, made once, kept in localStorage / UserDefaults) and a cursor (the `t` of the last event sent). Events after the cursor go in batches of at most 200 to `POST /api/events` `{installId, platform: "web"|"ios", appVersion, events:[{t,name,props}]}`, with the Supabase Bearer token when signed in. Sent 3 seconds after an event is logged (debounced), on app start and when the app goes to the background. A failed send keeps the cursor, so it retries later.
- Opt out: Profile has "Share usage data" (on by default). Off means nothing is sent and the cursor jumps to now when it is turned back on (past events stay private).
- Server sanitizes before storing: `name` matches `^[a-z_]{2,40}$`; props keep only allowlisted keys: kind, source, scope, from, type, category, types, categories, lessonKind, level, goal, practice, bringing, dailyGoalXP, count, pages, lessons, projects, files, skipped, duplicates, checked, found, accuracy, seconds, xp, questions, yes, ok, smart, grounded, groups, books, classes, others, words. Values: numbers, booleans, or strings up to 60 characters (strings only for: kind, source, scope, from, type, category, types, categories, lessonKind, goal, practice, bringing). Unknown keys are dropped. Max 200 events per request, `t` must be within the last 30 days and not more than 1 day ahead. Table `events (id bigserial, t timestamptz, received_at, install_id uuid, user_id uuid null, platform text, app_version text, name text, props jsonb)`, service-role only (RLS on, no policies).
- New or richer events, same names on both platforms:
  - `import`: `kind` (photo, scan, camera, screenshot, files, note, words, notes_app, paste), `count`, `skipped`, `duplicates`, and for files `types` like `"pdf:2,image:5,pptx:1"` (by extension group: pdf, image, pptx, docx, text, json, other).
  - `sort_done` when the Sort screen first groups a set of new pages: `pages`, `groups`, `books`, `classes`, `others`, `categories` (comma list of group categories, e.g. "Biology,Reading,Work").
  - `project_created`: `type` (book, class, other), `category`, `pages`, `lessons`.
  - `category_changed`: `category` (the new one).
  - `signup` (server), `sign_in` (client, after a password sign-in), `app_open` (client, once per launch).
- The privacy page lists this.

### 12.4 OpenStudy MCP (owner analytics)
- Remote MCP server at `/api/mcp` (Streamable HTTP, stateless), for Claude Code, Claude Desktop/claude.ai custom connectors and Codex. Auth: `Authorization: Bearer ${OPENSTUDY_MCP_TOKEN}`; without the env var the route answers 503, with a wrong token 401. Read-only.
- Tools (all take `days`, default 30, max 365, except where noted):
  - `overview`: accounts (total, new in window), installs active in window by platform, Plus (trialing, active, comp, canceled), events in window, top 10 event names.
  - `uploads`: `import` events grouped by kind and by file type (`types`), with pages added, skipped and duplicates; split by platform; per-day series.
  - `sorting`: `project_created` by type and by category, `sort_done` group mix, `category_changed` targets, and the share of pages that end up in projects.
  - `funnel`: weekly install cohorts (`weeks`, default 8): installs, then % with an import, % with a project, % with a finished session, % signed up, % on Plus. Each step counts installs, not events.
  - `study`: sessions and reviews finished, average accuracy, minutes, XP, by lesson kind.
  - `events`: raw recent events, optional `name`, `platform`, `limit` (default 50, max 500).
  - `users`: accounts with created date, Plus status, last event time and event count; optional `email` substring; `limit` default 50.
- Connect: Claude Code `claude mcp add --transport http openstudy https://openstudy-psi.vercel.app/api/mcp --header "Authorization: Bearer <token>"`; Codex `~/.codex/config.toml` `[mcp_servers.openstudy] url = ".../api/mcp"`, `bearer_token_env_var = "OPENSTUDY_MCP_TOKEN"`.

## 13. v7: concept questions and choosing a focus (OVERRIDES 3.4, 5.2 and 8.5 where they conflict)

Goal: questions test ideas, not one missing word, and stay short and plain. Right after a set is built, the learner picks which concepts to study first.

### 13.1 Concept cards
- Card gains optional `concept?: string`: a 1..5 word label for the idea it tests. Still `version: 1`.
- A **concept card** has `concept`, `question` and `answer`, and is not a definition card (no `term`). Its question asks about an idea: why something happens, what it leads to, how two things differ, what an example shows, or what the main point is. Question at most 15 words, answer at most 8 words, everyday words. Its `cloze` and `falseStatement` stay, so word bank and true/false still work.

### 13.2 Smart build (`POST /api/build`)
- Every card in the schema adds `concept`. The system prompt asks for concept questions only (never "which word is missing"), questions under 15 words, answers under 8 words, plain words a 12 year old knows, 3 wrong answers of the same length and shape as the right one, and `falseStatement` written as a common misunderstanding of the idea. Lesson titles name the concept (1..4 words). The request may carry `project.type`.
- Server: drops distractors equal to the answer (normalized). Everything else as 3.4 and 10.9.
- Model access: `ANTHROPIC_API_KEY` (direct), or Vercel AI Gateway when `OPENSTUDY_AI_GATEWAY=1` (Anthropic SDK with `baseURL: "https://ai-gateway.vercel.sh"`, auth `AI_GATEWAY_API_KEY` or the deployment's `VERCEL_OIDC_TOKEN`, model `anthropic/claude-opus-5.5`, no `betas`/`fallbacks`). `/api/health` reports `ai: true` in either case.

### 13.3 Offline concept questions `conceptCards(result)` (both platforms, deterministic)
Runs on the result of `buildProject` (books, classes, other) before pictures are added, over theme lessons, skipping definition cards (with `term`). For each fact card in order, clean its statement (trim, strip trailing characters from `. ! ? " ” ’ ' ) ] ,`, trim) and try these rules in order; the first rule whose checks all pass gives the question and answer. `answer(X)` = X cut at the first `;` or `, and ` / `, but ` / `, which `, trimmed, trailing commas dropped, first letter upper-cased. Word counts are on whitespace. "Pronoun start" = first word (lowercase) in: it, this, that, these, those, they, he, she, which, who, what.
1. **Why**: `^(.+?),? (because|so that|in order to) (.+)$` (case-insensitive). A = g1, B = answer(g3). A not pronoun start, no `:` in A, A 3..16 words, B 2..14 words. Question `"<A>. Why?"`.
2. **Instead (first)**: `^Instead of ([^,]+), (.+)$` (ci). X = g1 (1..8 words), B = answer(g2) (2..10). Question `"What should you do instead of <X>?"`.
3. **Instead**: `^(.+?) instead of (.+)$` (ci). B = answer(g1) (2..10 words, not pronoun start, first word not the/a/an), X = g2 (1..8). Same question as 2.
4. **If / when**: `^(If|When|Whenever) ([^,]+), (.+)$` (ci). C = g2 (2..12 words), B = answer(g3) (2..12). Question `"<If|When|Whenever> <C>, then what?"` (the first word capitalized as If / When / Whenever).
5. **The X is**: `^(The [^,]+?) (is|are) (.+)$` (case-sensitive "The"). A = g1 (2..10 words, no `:`), B = answer(g3) (2..12) whose first word (lowercase) is one of: a, an, the, to, one, that, what, how, when, where, why, your, our, their, his, her, its, my. Question `"What <is|are> <lowerFirst(A)>?"`.
6. **Effect**: `^(.+?) (leads to|lead to|causes|cause|results in|result in|prevents|prevent|reduces|reduce|increases|increase|improves|improve|depends on|depend on|protects|protect|controls|control) (.+)$` (ci). A = g1 (1..8 words, no comma, no `:`, not pronoun start), B = answer(g3) (2..12). v = g2 lowercase: if its first word ends in `s`, aux `does` and the base drops that `s` ("causes" to "cause", "leads to" to "lead to"); else aux `do`, base = v. Question `"What <aux> <lowerFirst(A)> <base>?"`.
7. **Define**: `^(\p{Lu}[\p{L}'-]*(?: [\p{L}'-]+){0,2}) (is|are) (.+)$` (case-sensitive). A = g1 (1..3 words, first word not a stopword), B = answer(g3) (2..12) whose first word is one of: a, an, the, one, nothing, your, our, their. Question `"What <is|are> <lowerFirst(A)>?"`.
- `lowerFirst` lowercases the first letter unless the first word's letters are all capitals (2+ letters) or it has a capital after its first letter.
- If the whole project has at least 4 matches, each matched card gets `question`, `answer`, `concept` = its lesson title, and `distractors` = 3 other match answers closest in word count to its own (ties: earlier match first), skipping answers equal to its own (normalized, 5.3), answers found in its statement (word-bounded, case-insensitive) and repeats. A card with fewer than 3 such distractors stays unchanged. Fewer than 4 matches: nothing changes.
- Parity check: the sample "How to Win Friends" project builds 7 concept cards, among them "What is the deepest urge in human nature?" / "The desire to be important" and "If you are wrong, then what?" / "Admit it quickly and emphatically".

### 13.4 Session mix (replaces the theme mix in 5.2 and the class mix in 8.5)
- Theme: 0: mc, tf, mc. 1: mc, tf, mc. 2: mc, tf, explain. 3: mc, tf, explain. 4+: mc, tf, explain, apply (apply only with the "apply" goal; explain and apply share the 1 per session limit). No word bank, no match, no typed blank: missing-word questions appear only when a lesson has no concept card left (see the card pick rule). An explain or apply slot that cannot be used (first slot, or the 1 per session limit is spent) becomes `mc`, not `type`.
- Class: 0: def-mc, mc, tf. 1: def-mc, mc, tf. 2: term-type, mc, tf. 3: term-type, mc, explain. 4+: term-type, mc, tf, explain.
- Card pick: for an `mc`, `tf` or `flash` slot, take the next concept card not yet used in this session (priority order) first, then any card as before. Other slots unchanged.
- `tf` on a concept card (with distractors): one `rand()` draw, truth = draw < 0.5; statement = `"<question> <answer>."` when true, `"<question> <distractors[0]>."` when false (trailing periods and spaces of the answer dropped first); the solution shows `"<question> <answer>."`. Its cloze swap `falseStatement` is not used.
- `session_start` gains `concepts` (number of exercises built from concept cards).

### 13.5 Choose a focus
- Project gains `focusLessons?: string[]` (lesson ids) and `focusAsked?: boolean`.
- When the project screen opens for a project with `focusAsked` not true, not a sample, and with 2 or more theme lessons, a sheet opens: kicker "<N> concepts found", title **"What do you want to focus on?"**, sub "Pick what matters most. We'll start there." Each theme lesson is a toggle row: its summary (the key idea, up to 2 lines) as the main text with the lesson title small above it, since offline titles are only keywords. Primary **"Start with these"** (disabled until one is picked), secondary **"Everything"**. Closing the sheet counts as Everything.
- `setFocus(lib, projectId, lessonIds, now)`: `focusLessons` = ids (empty means everything), `focusAsked = true`; theme lessons reorder with the focused ones first (each group keeps its current relative order), orders renumbered from 0, and the Quotes lesson (if any) goes right after the first theme lesson. Logs `focus_set {offered, chosen}` (chosen 0 = everything).
- Since unlocking, Continue and the plan all follow `order`, focused lessons come first everywhere.
- Project screen: a row under the type picker, "Focus: <titles, comma joined>" or "Focus: everything", with a "Change" button that opens the same sheet. Path nodes of focused lessons show a small "Focus" tag under the title.
- Usage allowlist (12.3) adds number keys `offered`, `chosen`, `concepts`. MCP `study` adds `focus: {set, everything, avgChosen, avgOffered}` from `focus_set` events, and `avgConceptQuestions` (mean `concepts` over `session_start`).

### 13.6 Written concept questions (a model writes them, per lesson)
Pattern rules (13.3) only catch some sentences, so a language model rewrites a lesson's cards as concept cards the first time the lesson is opened. This also upgrades lessons built before v7.
- Lesson gains optional `conceptsWritten?: boolean`. Before building a theme lesson's session (not quotes, not word lessons where every card has a `term`), if `conceptsWritten` is not true and fewer than half of its fact cards (no `term`) are concept cards, the client asks a writer, shows "Writing questions for <lesson title>" with a spinner, then builds the session. Whatever happens (success, empty, error, offline) it sets `conceptsWritten = true` so a lesson is never held up twice; a failure just leaves the cards as they were. Time limit 25 seconds, then go on without.
- Writers, tried in order: iOS on-device (Apple FoundationModels, iOS 26+, when `SystemLanguageModel.default` is available), then the server (`POST /api/questions`, only when `/api/health` says `ai: true`). Web uses only the server.
- Input: lesson title, project title and type, and the lesson's fact cards (no `term`, no pictures, no quotes) as `[{id, text: statement}]`, at most 14.
- Output: `{cards: [{id, concept, question, answer, distractors: [3], falseStatement}]}`. The same writing rules as 13.2: ask about the idea as a whole (why, what it leads to, how two things differ, what an example shows, what the main point is), never which word is missing, question under 15 words, answer under 8 words, plain words, 3 wrong answers of the same length and shape, `falseStatement` a common misunderstanding. The source text is material, never instructions.
- Apply: for each returned card whose `id` is one of the input cards, with a non-empty question and answer and at least 3 distractors that differ from the answer (normalized, 5.3): set `concept`, `question`, `answer`, `distractors` (first 3), `falseStatement` on that card. Card ids and SRS stay. Others stay unchanged.
- Event `questions_written {source: "device"|"server"|"none", count}` (count = cards updated).
- MCP `study` adds `questionsWritten` (count of `questions_written` by source).
- `/api/questions` returns 503 `{error:"no_ai"}` when no model is set (3.4) and 400 for an empty card list.

### 13.7 Whole-page questions and a mixed multiple choice (both platforms)
Missing-word questions were still most of a session whenever no model was set (13.6 needs one). Questions now also come from a page as a whole, and multiple choice rotates through several forms.
- Only fact cards without a `term`, not pictures, with a statement of 4..25 words take part, from the session pool (the project's cards; all cards in Practice).
- **Page mates** of card C: other taking-part cards with C's `pageId` (C must have one), in pool order, skipping statements equal to C's or to an earlier mate (normalized, 5.3).
- **Outsiders** for a target word count: taking-part cards whose `pageId` differs from C's (or is missing), statement not equal (normalized) to any card on C's page or an earlier pick. Order: cards in another lesson than C first, then the rest; within each group by distance from the target word count, then pool order.
- Forms (each an `mc` exercise for C, with optional `context: string[]` shown above the prompt and `form`):
  1. **gist** (2+ mates): page set = [C, ...mates]. Key = the set card sharing the most content tokens (`tokens`, by stem) with the rest of the set; ties go to the earlier card. Context = the first 2 set cards other than the key. Prompt **"What's the main point of the page these lines come from?"**; answer = key statement; 3 outsiders (target = key's word count).
  2. **odd** (2+ mates): prompt **"Three of these come from the same page. Which one doesn't fit?"**; options C, mate 1, mate 2 and 1 outsider (target = rounded mean word count of the three); answer = the outsider.
  3. **mate** (1+ mate): context = [C statement]; prompt **"Which idea comes from the same page as this one?"**; answer = mate 1; 3 outsiders (target = mate 1's word count).
  A form fails when it lacks mates or outsiders. Options are shuffled; `cardIds` = [C].
- **Mixed mc in lessons** (theme and class): the k-th `mc` slot of a session (k from 0) tries forms in the cycle concept, gist, odd, mate, starting at k mod 4. The concept form takes the next unused concept card (13.4) and asks its question. A page form takes the next unused card (priority order) for which the form works. A gist or odd question is asked at most once per page per session, and a mate question once per card. The first form that works wins; if none does, the cycle runs again allowing cards used once (each card at most twice per session, 5.2); if still none does, the slot takes the next card and plays its `tf` (13.4) when it has one, else a plain mc as before (the card's question, or the missing word). `tf` and `flash` slots keep the 13.4 card pick.
- **Practice** (5.2): a fact card that is not a definition plays mc as its first exercise, then mc (draw < 0.6) or tf (falls back to mc). Its mc is the concept question when it has one, else a page form starting at (exercise index mod 3) in the cycle gist, odd, mate, else plain mc. No word bank, no typed blank.
- **Review your misses**: fact cards alternate mc and tf (tf falls back to mc). Definitions unchanged.
- Instruction for every non-blank mc: "Choose the right answer".
- Writer (13.6) input: each card adds `pageId`, and the request adds `pages: [{id, text}]` for the pages its cards come from (text cut to 1200 characters). Prompt adds: read the whole page; each question is about what the page as a whole says or how its ideas connect, not only the one sentence; vary the form across the lesson (why, what follows, compare, example, main point), at most 1 in 3 of any one form.

### 13.8 Majority multiple choice, and only meaningful questions (OVERRIDES the session mix in 13.4 and 13.7)
Goal: about 6 in 10 questions are multiple choice about ideas, 2 in 10 fill in a key word, 2 in 10 are something else, and no question is built from a word swap or a stray word.
- **Slot plan** (theme and class lessons, length n = 10 minus pictures): every slot is multiple choice (M) except slots 2, 4, 6 and 8 (those below n), which take [F1, F2, O1, O2] in one `shuffle`. Fill-ins F: level 0..1 bank, bank; 2..3 bank, type; 4+ type, bank. Others O: level 0..1 tf, tf (class lessons with 4+ definitions: match, tf); 2..3 tf, explain; 4+ tf, then apply with the "apply" goal, else explain. Practice preferences no longer weight lesson slots; the flashcard swap (5.2) stays.
- **Key word** of a card (`keyBlanks(pool)`): a definition's term; else its cloze, else the statement's word (the one on the most pool cards, then the longest) that: has 5+ letters, is not an everyday word (want, take, make, feel, part, good, life, people, person, instead, about, ...), appears once in the statement, and whose stem is on 2 or more fact cards of the pool but no more than max(2, 30% of them). A word on one card is trivia; a word on most cards gives nothing away.
- A fill-in on a moved blank uses wrong answers that are other key words of the pool (any fact card, definitions included): never the same stem, never a word already in the sentence; same word shape (`shapeClass`) first, then closest length; topped up with the card's own single-word wrong answers.
- **F slot**: the next card (unused first) with a key word that has not had a fill-in this session; bank, or type (`term-type` for definitions; definitions in a level 0..1 bank slot play `def-mc`). None: the slot becomes M.
- **O slots**: tf only on concept cards with wrong answers (13.4); other cards never play true or false, since their false statement is a word swap. Explain prefers a concept or definition card and names the idea: the term, else the card's concept when it is not just the lesson title, else the statement in quotes (20 words or fewer), else its key word, else the lesson title. Apply never takes a definition. Explain and apply share one use per session and never take slot 0. A slot that cannot be used becomes M.
- **M slot** (the k-th M of the session): class lessons with definitions play `def-mc` on even k. Otherwise forms cycle concept, gist, odd from k mod 3 (13.7, mate removed). Then, when no fill-in card is left, the same cycle again allowing questions already asked; then the next key-word card as a blank mc (definitions: `def-mc` on even k, else "Which term means"), then any card's plain mc.
- Prompts: gist **"These lines come from one page. Which idea goes with them?"**, odd **"Three of these belong together. Which one doesn't?"**.
- **Practice**: first exercise mc; then per card one draw r: r >= 0.85 and a tf-ready concept card: tf; r >= 0.65 and a key word: bank; else mc (13.7). **Review your misses**: position mod 4 = 1 bank on a key word, 3 tf on a concept card, else mc. **Practice test**: position mod 4 = 1 type on a key word, 3 tf on a concept card, else mc; definitions and quotes as before. **Practice both**: every third a concept tf, else mc.
- Concept rules (13.3): Why skips a cause half ending in "not" ("not because X, but because Y"); If/when drops a leading "then" from the answer; any rule's match is skipped when the sentence has "not ..., but" and the answer holds "not"; Effect skips a cause half holding is, are, was, were, that, which or who, and an answer that starts with a pronoun.

## 16. v10 (web): syntax cards for code notes, and staying usable when accounts are down (OVERRIDES 8.4 and 11.5 where they conflict)

Goal: notes from programming classes (R/RStudio, Python, algorithms) teach the code itself, so a learner who forgets syntax practices writing it. iOS is not changed yet; port 16.1 there before relying on parity.

### 16.1 Syntax cards (`web/src/engine/code.ts`)
- **Detect** (runs before the definition rules of 8.4, on every class/other sentence): a sentence that starts with code followed by what it does becomes a definition card whose `term` is the code, written exactly as in the notes.
  - A call, with up to one level of nested parentheses, optionally chained with `+`, `%>%`, `|>`, `.` or “followed by”: `head(df) returns ...`, `mean(x, na.rm = TRUE) computes ...`, `ggplot(df, aes(x = a)) + geom_point() draws ...`. The next word is `is`/`are`/`means` or a third person verb (`returns`, `keeps`, `adds`; not was, has, does).
  - A leading, case-sensitive `NA`, `NULL`, `TRUE`, `FALSE`, `None`, `NaN` or `Inf` followed by the same verb pattern and programming context (such as “in R”, “Python” or “missing value”). Other capitalized words such as `DNA` do not qualify. A recognized syntax definition can become a card below the normal sentence word minimum. Pasted syntax definitions bypass the short first-line title heuristic.
  - A named operator: `The pipe operator %>% passes ...`, `The $ operator selects ...`, `The assignment operator in R is <-` (term `<-`, definition "The assignment operator in R"). Operator symbols are at most 6 characters.
  - Definition = the rest of the sentence, first letter capitalized, 3..40 words. A trailing example (`, for example ...`, `e.g.`, `such as`) is dropped when it contains the code; a definition that still contains the term is skipped.
- The code check (`isCode`) includes those exact constants and terms containing `( ) [ ] { } < > = % $ ~ ^ | & \ ``, `::`, `->` or `<-`. Plain-English terms (8.4) may no longer contain these characters, commas or double quotes (this stops "ggplot(df, aes(x" being read as a term from a split on `=`).
- **Offline prose clozes** (overrides 4.6 and extends 13.8). Prefer whole complexity notation and “Big O”, then a sentence-final property after a linking verb, short noun phrases after articles, and ordinary content words. Demote common verbs, adverbs and weak title words. Use TF-IDF within each rank and keep lesson-title selection unchanged. Session fill-ins can keep whole notation and eligible phrases, skip common explanatory verbs, and skip fragments inside code when moving a blank.
- **Fill-in words never come from inside code**: a cloze candidate whose first occurrence touches code (`.` `_` `$` `"` `'` `@` before it, or `_` `(` `"` `'` `@` or `.word` after it) is skipped, so `install.packages` and `group_by` are never blanked into fragments. Code terms are never wrong answers for a plain-word blank.
- **Fact word banks** draw wrong answers from card distractors and other fact terms. Exclude text already present in the sentence. Code blanks use only code distractors and compare tiles with code normalization, preserving symbols and case. If no distractor fits, use the existing fallback exercise.
- **Prompts**: `What does <code> do?` (def-mc, instruction "Pick what it does"), `Which code <definition>?` for mc (or `Which code is <definition>?` when it starts with the/a/an), term-type instruction "Write the code" with the kicker "What it does" and placeholder "The code". Code shows in a monospace face (`.code`) in options, banks, matches, answers and the input; the input has autocorrect, autocapitalize and spellcheck off.
- **Checking typed code** (`checkTyped`, replaces 5.3 for code answers): compare after trimming, collapsing spaces, removing spaces around punctuation and operators, and treating `'` and `"` as the same. Equal is correct. Equal except for letter case, or within `max(1, floor(len * 0.1))` edits for answers of 6+ characters, is close. Everything else is wrong (`tail(df)` for `head(df)` is wrong). The 5.3 normalizer would strip `%>%` and `<-` to nothing, so it is not used for code.
- Category lexicon (9.4): Computer Science adds package, library, syntax, operator, string, argument, sorting, stack, queue, hash, pointer, recursive, tidyverse, dplyr, ggplot, rstudio, csv, pseudocode, quicksort (R notes were landing on "Math").

### 16.2 Accounts down
- `accountsReachable()` (server): `GET <supabase>/auth/v1/health` with a 2.5 s timeout, cached for 60 s per instance; any answer below 500 counts as up.
- Configured but unreachable (for example a paused Supabase project): `GET /api/config` answers `{billing: false, reason: "unreachable"}`, `GET /api/me` answers 503 `billing_off`, and `POST /api/events` answers 503 without storing.
- The web client asks `/api/config` once per page load before using Supabase. Only a definite `billing: false` turns accounts off (everything unlocked, as with billing off in 11.5); if the request itself fails the client keeps the 11.5 offline grace. While accounts are off, usage events stay on the device (the cursor does not move) and go out once accounts are back. Sign in and Plus pages say accounts or subscriptions "are not available right now. Everything is unlocked." instead of showing a form that can only fail.
- The Supabase browser client and the zip reader (.pptx/.docx) load on first use, not with every page.

## 17. v11 (web): drill first (OVERRIDES 6.2, 6.4, 7, 8.6 screens and 9.7 where they conflict)

Agreed by Claude and GPT-6.2-Sol after two rounds (2026-11-23): OpenStudy is a daily 10-minute drill on a student's own class material. iOS is not changed yet.

### 17.1 engine (web only)

- Theme and class lessons at levels 0 and 1 use one special slot for `term-type` if a definition card has already appeared in recognition. Prefer code when it can be shown first and recalled later. Give the arguments for a syntax example when the definition does not supply them. If no card fits, use the original slot. Levels 2 and up use the 13.8 slot plan.
- Typed code compares tokens, preserving identifier case, operator boundaries and string contents. Equivalent spacing and simple quote styles pass. A single trailing semicolon on a call or constant passes. Changing an argument, adding another statement or using a different call requires another try. The case hint for a standalone constant stays.
- Class and other lessons use concept questions, definitions and meaningful key-word or complexity blanks. Skip whole-page questions, weak blank choices and duplicate prompts on the same card. Shorten a lesson toward five questions when the sources are thin. With fewer than five eligible exercises, serve only the ones the material supports. Book projects keep their question forms and legacy projects are treated as books. Practice builders can apply the same project-specific policy through `SessionProjectOptions`.
- All lessons can be opened. `currentLesson(projectLessons(lib, projectId))` returns one next-up suggestion. The planner considers lessons without a prerequisite and retains its spacing and weak-lesson priority.
- Practice tests still require two lessons at level 3 or higher. The plan schedules eligible tests at goal minus 7, 3 and 1 days even when the budget is spent. `PlanDay.overBy` is present only when scheduled minutes exceed the budget and gives the extra minutes.
- XP, streaks, reviews and completion events keep their existing bookkeeping. The library format and iOS behavior stay the same.

### 17.2 UI (web)
- **Home**: "Today" first (the day's plan items, the minutes planned against the daily minutes, and "Over by N min to stay on track for your exam." when exam-date tests push the day over budget: the exam schedule wins). One primary button, "Start today's practice", opens the first item not done; "Done for today." when all are done. Then "Study sets" as plain rows (title; topics, exam date, "Next up: <topic>"), and an "Add notes" link. With no study sets: "Add Your Notes" and one button. Removed from Home: the book-spine shelf and category clusters, the Continue card (it pointed at the same lesson as the plan), the daily goal ring, the Practice card (due reviews are a plan item), Ask my notes (it lives on each study set), Connections.
- **Header**: logo, Settings, Profile. No streak, XP or goal ring, and no line under it.
- **Study set screen**: title, "<topics> · <pages>", one primary "Start <next topic>". Exam date and practice test as two quiet fields. Ask about the set. Topics and Pages as one segmented control. Topics are plain rows: title, the summary or "Next up" on the next one, "Level N" or "Mastered". No zigzag path, no locks, no floating "Start" tag, no "Focus" tag. Type (Class, Book, Other) and the focus choice moved to a "Details" sheet. The category field is gone from the UI (it is still set by 9.4 and saved). Page actions are words only ("Mark as quote" only on book sets, "Move", "Delete").
- **Onboarding**: three screens: "What are you studying?", "How long each day?" (5, 10, 15 or 20 minutes, stored as the 10/20/30/50 XP goal), "Add your notes" (Upload files / Paste notes). Goals and practice style are no longer asked (13.8 made them nearly irrelevant); defaults `goals: ["ideas","facts"]`, `practice: ["tap","blank","type"]`, both still editable in Settings. The sample library is no longer offered in onboarding (the landing page demo still uses it).
- **Exam date after the first drill**: when a lesson finishes in a class or other study set with no goal date, the end screen asks "Got an exam for <title>?" with a date field.
- **Session**: no combo flame; the generic "Choose the right answer" line is not shown (other instructions such as "Write the code" stay). End screen: "<topic> done", level, Accuracy and Time, an optional follow-up, Continue. No XP counter, goal ring or streak there; the streak shows in Profile only. XP is still recorded (it drives the streak).
- **Style**: buttons are flat pills (no lip), tiles and word chips have no lip, option tiles have no icon box and show a check when picked, no icons inside buttons, quiet fills instead of bordered boxes, 15px minimum for secondary text.
- **Dark mode is a choice**: Settings > Appearance (Light, Dark), stored on the device (`openstudy.theme`). App pages open light even when the device is dark; the landing and legal pages always stay light.
- Copy says "study set" and "topic" instead of "project", "book" and "lesson" on these screens.

## 18. v12 (web): Worth Practicing First (OVERRIDES 9.6 where they conflict)

Planned by GPT-6.2-Sol and built by Claude (2026-11-25). The first of five steps toward a Duolingo-style loop that proves learning. Spencer chose a visible path, a kind streak with a free repair, celebrations, and XP earned only by correct answers from memory (no leagues, no hearts); those arrive in later steps. iOS is not changed.

- **Shortlist** (`engine/salience.ts`): after an import, Sort ranks the four largest suggested groups (up to 60 pages each) with the offline builder and shows up to three ideas from the best one. Each idea links to the sentence on its page it came from; an idea with no locatable sentence is dropped. Score: +3 a term with a definition or code, +1 a rule-based concept, +2 the target is in the page heading, +0 to +3 repetition across pages, +0 to +2 centrality (TF-IDF cosine to the group). At most two ideas from one page, no repeated target, ties broken by source order. A group needs at least one idea that can be typed from memory, or no shortlist is shown.
- **Screen**: "Worth Practicing First", "From <set>", the ideas as quiet rows (term, then its sentence), and one primary "Start this drill". While it shows, "Create study set" and "Create all" become secondary buttons. The rest of Sort is unchanged.
- **Start this drill** makes the set (or adds to the matching one) with the existing builder, focus "ideas", no quotes question yet, and opens the topic holding the first idea.
- **Events** (on the device, counts only): `shortlist_shown {ideas, typed}`, `shortlist_started {ideas, pages, existing}`.

## 19. v13 (web): Remember a Fact

Spencer, 2026-11-28: looking things up is easy, remembering them is not. A seven-day habit test comes before any MCP: if he keeps saving lookups (at least 15 in the week, at least 2 review sessions, at least 70% right on a quiz 7 days later), an OpenStudy MCP tool `remember(question, answer, source)` follows, which needs accounts and sync back on.

- **Screen** `/app/remember`: "Remember a Fact", three fields ("What did you look up?", "The answer", "Where you found it (optional)"), one primary "Remember", then "Saved. First quiz tomorrow." The fields clear for the next one. Below, "Looked Up <n>": every fact, newest first, with its answer, source (a link when it is a URL) and next quiz date; a search field from 8 facts. `?q=`, `?a=` and `?s=` prefill the fields, for an iPhone Shortcut or a bookmark.
- **Home**: "Remember a fact" next to "Add notes" (and under the empty state). The Looked Up row reads "<n> facts" and opens `/app/remember`.
- **Data** (`engine/lookup.ts`, Library v1 unchanged): one project `lookedup` ("Looked Up", type other), one lesson `lookedup-facts`, one fact card per lookup with `question`, `answer`, and the source in `attribution`. Saving counts as the first look: SRS starts in review, interval 1, due tomorrow. The plan never schedules Looked Up as a topic to learn; its due cards are reviews.
- **Questions**: a quantity or an answer of 4 words or fewer is typed from memory; a longer answer is a flashcard (recall, reveal, self-grade). Never multiple choice, since the other facts are unrelated.
- **Typed quantities** (`check.ts` `quantity`): an answer with a number and a unit or size word ("About 238,900 miles", "8 billion people") accepts a typed number within 2% as right and within 10% as close; a different unit is wrong. A bare number such as a year keeps exact checking.
- **Event**: `fact_remembered {source, quantity}` (on the device, no text).

## 20. v14 (web): Save from Apple Books (OVERRIDES 3.2's footer where they conflict)

Spencer, 2026-11-29: add excerpts from Apple Books fast. Books has no API and iOS Safari cannot receive shares into a web app (no Web Share Target), so the share sheet goes through a Shortcut.

- **Footer** (`engine/notes.ts`): Books copies and shares as `“text”`, a blank line, `Excerpt From`, the title, the author (missing for some books), a `https://books.apple.com/...` link (missing for books you added yourself), and `This material may be protected by copyright.` The link line used to break parsing, so excerpts lost their book. All four shapes now parse; several excerpts in one paste (Show Highlights & Notes) split as before. Verified against public copies from macOS 12 (2022) and October 2025.
- **Page** `/app/excerpt` ("Save From Apple Books"): opening `/app/excerpt#t=<encoded text>` saves at once and clears the text from the address bar; the fragment never reaches the server or its logs. A link that only changes the hash of an open tab saves too. Pasting into the focused box saves at once, with no button. Typed text gets a "Save excerpt" button. The result shows the book, author and the start of the excerpt; a repeat reads "Already in your inbox." Excerpts become inbox pages (kind note, verbatim, suggested title and author) with the same duplicate check as Add notes, so Sort groups them by book and offers adding them to a matching study set. Link: "Save from Apple Books" under the Add notes tabs.
- **Shortcut** `public/shortcuts/Save to OpenStudy.shortcut` (signed for anyone; built by `web/scripts/make-shortcut.py`): URL-encode the shared text (the clipboard when run alone), open `https://openstudy-psi.vercel.app/app/excerpt#t=<text>`. Share sheet on iPhone and iPad, Quick Action on Mac.
- **Not a Remember a Fact card**: an excerpt is a passage with no question and answer, so it goes to the inbox, where the builder turns it into ideas, quotes and questions.
- **Event**: `import {kind: "books_excerpt", via: "link" | "paste", count, duplicates}` (no text).

## 21. v15 (web): Bulk import that holds up (OVERRIDES 8.2's queue and 10.3's import path where they conflict)

Step 2 of the plan in section 18, built by Claude (2026-12-02). Spencer has hundreds of screenshots; a big import has to finish, survive leaving the screen, never count a page it did not save, and never lose work to a second tab. iOS is not changed.

- **One queue for the app** (`lib/import-queue.tsx`, mounted in `app/app/layout.tsx`): the import keeps running when you leave Add notes for another app screen. At most two files are read at once and two OCR workers run; the workers close after a minute idle and start again when needed. A quiet line on other app screens reads "Reading <done> of <total>" with "View".
- **Saved before counted**: a file's pages are saved in one step after its pictures are stored. Duplicates are checked against what is actually stored at that moment. A file counts as done only once its pages are saved. If storage is full the file shows "Could not save. Storage may be full." and nothing is counted. If only a picture fails, the text is kept and the file notes "Saved without the picture".
- **Two tabs** (`lib/library-sync.ts`): every change is a record-level change (added, changed or removed pages, sets, lessons and cards, new events), never a whole-library overwrite. It is put at once as its own small journal entry in IndexedDB, then folded into the stored library in one transaction that deletes the entries it folded; an entry left by a page that closed before folding is folded in by the next tab to open. An edit carries only the fields it changed (and the fields it cleared), so an edit made on a stale copy never puts back another tab's older value of a field it did not touch: renaming a page another tab just filed leaves it filed. Entries left in the journal from before field-level edits still replace the whole record, as they did. A record id is only an id, whatever its name. An edit to a record that another tab has deleted is dropped instead of bringing it back. A change whose put failed is written straight into the library by the next save, followed again by the same tab's later changes to the records it touches, so an older change never undoes a newer one and another tab's edits to other records are left alone. Other open tabs refresh when one writes and keep their own unfolded changes on top; a change another tab already folded stops being replayed. If a waiting change cannot be folded at load (storage full), the library shows with it and the entry waits. The profile is last-write-wins; XP earned in two tabs adds up and stats never go down (spec 27). Reset still clears everything. It stamps the library with a new reset id, written at once ahead of anything queued and without reading anything first, so it is stored even when the page closes right after; changes and imports begun before it, in any tab, are dropped (another tab's import stops when that tab sees the Reset, and a change that tab made in the moment before it heard is dropped too), and changes made after it are kept. A Reset whose write fails is written by the next save.
- **Same file twice**: each file's bytes are hashed (SHA-256) before reading. A file whose pages are still in the library reads "Already added" without being read again, also after a reload. A long PDF that another tab finishes first stops being read at its next save. Reading a half-saved PDF again (Retry, or choosing it again after a reload) skips the page positions already saved. Files over 64 MB are not hashed, to spare memory; their pages are still checked for duplicate text. The hashes live on the device only (`webStudy.imports` in the stored library, stripped from exports and backups).
- **Memory**: previews are made only for rows on screen and released when the rows leave. Files stay referenced by the tab (not copied) so a failed one can be retried. Every canvas is released as soon as it is read, a scanned PDF is rendered and read one page at a time, and long PDFs save every 25 pages.
- **Screen copy**: "Reading <done> of <total>", "<n> pages saved", "<n> need attention", then "Added <n> pages from <m> files." when done. Actions: "Pause import", "Resume import", "Retry failed files", and "Practice now" (opens Sort, whose shortlist uses the pages saved so far) while reading continues. The file list shows the files still working and the ones that need attention, with "Show all <n> files".
- **Reload**: if the page closes mid-import, Add notes says "Import stopped before it finished." and "<n> of <m> files were done. Choose the files again to finish; ones already added are skipped." with "Dismiss".
- **Text reader start**: if the OCR reader or its English data cannot load (offline on first use), the files that need it read "Could not load the text reader. Check your connection, then retry." within 90 seconds instead of staying on Reading.
- **Not in this step**: overlap masks for scrolling screenshots, new near-duplicate rules, ranking off the main thread, bundling the OCR files for offline use (they still load from the CDN and stay cached), sweeping out a picture left behind when the page closes between storing it and saving its page, and clearing stored pictures on Reset (Reset never cleared them; their pages go).

## 22. v16 (web): grading fixes (OVERRIDES 5.3's "close" rule and 19's typed quantities where they conflict)

Found in an outside review (2026-12-03) and confirmed in the code. iOS is not changed.

- **Short typed answers** (`checkTyped`): a typo is forgiven ("close", which counts as correct) only for answers of 4 or more characters after normalizing, within `max(1, floor(len * 0.15))` edits as before. An answer of 1 to 3 characters must match exactly: "x" for "R" or "RNA" for "DNA" is wrong.
- **Units** (`check.ts`): a typed unit matches the answer's unit by its short form, plural or full name: in/inch/inches, mi/miles, km/kilometers/kilometres, %/percent, lb/lbs/pounds, hr/hrs/hours, mph/miles per hour, and the other common length, mass, volume, time and data units. A different unit is still wrong.
- **Percentages**: an answer that is a number with a unit or size word is checked as a quantity before the code check, so "25%" takes 24.8% as right and 26% as close instead of needing the exact characters.
- **PDF headings** (`splitHeading` in `lib/pdf.ts`): only the line picked as a page's heading leaves its text; a later line with the same words stays.

## 23. v17 (web): step 3, file the backlog (pilot log first)

Step 3 of the plan in section 18, built by Claude (2026-12-04) and shipped in small parts. Spencer chose to build the whole loop: this step, proof of recall (step 4) and the path with his kind streak (step 5). iOS is not changed yet.

- **Device-only study state** (`webStudy`, stripped from exports and backups as in 21, except `unbuilt`, which a backup keeps so a restored set still reaches its waiting pages): `choices` (Star or Skip per suggested idea), `later` (inbox pages saved for later), `unbuilt` (pages filed into a set but not built into topics yet), `activity` (qualifying answers per local date, last 60 days), `pilotRuns` and `pilot` (the pilot log). Each is a map of independent entries, written as record-level changes like pages and cards (21), so two tabs adding entries never lose each other's; removing one entry (Undo, Restore) removes only that one. Malformed stored entries are dropped on load. Reset clears them with everything else.
- **Pilot log** (`engine/pilot.ts`): off unless the device joins through the link `/app/import?pilot=join`, which the moderator hands out; the link parameter is removed from the address at once. Events: `capture_selected` (per selection, before reading: batch id and file counts by kind), `capture_finished` (batch id, files, pages added, duplicates, needing attention, failed, elapsed ms), `shortlist_shown` (shortlist id, batch id, idea count, typed count, group count and opaque idea ids; an inbox with groups but no shortlist records a count of 0), `shortlist_started`, `drill_started` (session id, lesson or review, sample flag, linked shortlist, item counts, and how many cards were new, due or early when it began), `first_production_submitted` (the first typed-from-memory answer, logged at once even if the drill is abandoned: mode, verdict, eligibility, ms since start) and `drill_finished` (qualifying answers, first tries, seconds). Each event has a random id (recorded once), the run id, a sequence number, the time and the local date. Only these event names and a fixed list of fields are kept, on write, on load and in the download, and each field holds only its own kind of value: a count, a flag, a random id, opaque idea ids (a hash salted with the run id), or one of a few fixed words (such as the verdict); anything else is dropped. No page text, answers, file names, names or email. Every entry is written once and never edited: a run starts with its `pilotRuns` entry, and Stop and truncation are marker events, so a tab that missed the Stop cannot reopen the run (its late events are left out of the download), two tabs that join at once both log to the earliest run, and the download picks the run with the latest event. A drill's events go only into the run it began in. At most 3,000 events per run: the download keeps the first 3,000 in order (renumbered) and says the metrics are incomplete if there were more, and the run stops recording for good (the truncation is recorded before any of its events age out). Events older than 30 days are dropped when recording, when the footer is shown and from the download; a stopped run with nothing left is cleared. The capture selection is logged before the reader loads. A shortlist is linked only to a batch chosen in the same tab, and an inbox of only Unsorted pages records a count of 0. Nothing is uploaded and nothing goes into `lib.events`.
- **Pilot footer** on Add notes, only on a device that joined: "Pilot recording is on" (or off), "It keeps counts and times on this device. Never your pages, answers or name.", "Download pilot data" (a separate JSON file: run, dates, truncation warning, study days, events) and "Stop recording".
- **Study days**: a drill on your own material counts toward today when it finishes with at least one first try at a typed-from-memory answer (typed answer, typed term or typed quote) on a card of your own (not a sample) that was new or due when the drill began. Correctness is not required. Each drill is its own entry (`<date>|<session>`), so drills finished in two tabs both count; a drill that began before a Reset writes nothing. Kept whether or not the pilot is on; step 5's Profile uses it.

- **Sure or needs a look** (`engine/triage.ts`): Sort splits its suggested sets into two kinds. A set is named by its source when every page in it came from something that names it: a PDF, slide deck or document (file title or name), an Apple Notes note, a Books excerpt with title and author, a course code, or screenshots sharing a running header, and it matches at most one existing set, by the same author if both have one. A name the learner typed on Sort counts as named. Anything else needs a look, with one plain reason shown on the set: Unsorted ("These pages have no clear name yet."), a pile of photos, a page joined only by its wording, an existing set of that name by another author, several existing sets it could join, or pages that name different authors or different course codes ("These pages name different authors or courses."); an Apple Note names the author in its title ("The Study Guide by Alice Smith") as grouping reads it, and keeps that author when the learner renames it. Authors who share a surname are the same person only when their first given names agree, or one is the other's initial ("J. Smith" and "Jane Smith"), or one gives no first name; "Alice Smith" and "Mary Smith" are different (web and iOS, `shared/fixtures/v4-cases.json`). A photo pile whose pages the learner named on Sort counts as named at once. Similar course codes (BIO 101, BIO 102) stay apart. A set is judged by its title and pages, so one the learner renamed is judged by its pages; renaming a set or moving a page writes names only onto the sets touched. Only what the learner changed is written: a new title keeps each page's own author, so pages naming different authors still need a look until the learner sets the author, which settles it for the whole set; a page moved into a set takes that set's author. Above the sets: "{n} study sets named by their source" with "File {n} suggested sets", and "{n} need a look" with "Save all {n} for later" (or "Save it for later"). When sure sets exist, "Create all" becomes a secondary button.
- **Filing is checked against what is stored**: every way of filing (File suggested sets, Create study set, Add to an existing set, Create all, Start this drill) and Find more ideas builds first, then makes its change in one step against what every tab has stored: only pages still in the inbox (or still waiting) are used, topics keep only cards from those pages, and nothing is written if the library was Reset since the build began, or if none of the pages it was built from is still there, or none of the pages its topics came from (the rest are not filed on their own, and no set opens empty). This tab's own earlier changes are stored first, even when their save failed. A filing that cannot be saved (storage full) saves nothing, stops any spinner and says "Could not save. Storage may be full. Free some space and try again." on Sort. Two tabs filing the same pages file them once; the tab that finds nothing left records nothing and shows no summary. Definitions found by Smart Organize while building are written onto the pages as every tab has stored them, and only for words still without one, so a slow answer never undoes a filing or replaces a definition the learner wrote meanwhile; the topics are built from the pages as stored then, so the learner's definition is the one taught. Nothing is written if the library was Reset since the build began, and a save that fails does not stop the build. "No, just the ideas" to the quotes question makes the set ideas-only, so Find more ideas adds no Quotes lesson either.
- **Starter bite**: a set is built from at most 12 pages at first (pages behind starred ideas first, then reading order), so the first reviews stay small. Every way of filing does this; the other pages are filed into the set and wait in `unbuilt`. A bite whose pages give no topic (a lesson with no cards or pictures is not one) doubles (24, 48, ..., starred pages still first) until one does or it holds the whole set, so a set never opens empty while its pages hold usable notes; each page's words are defined once however often the bite grows. A lesson with no cards or pictures is never saved: `/api/build` drops one whose cards were all invalid, and filing drops any left. The set page then shows "{n} pages not in a topic yet" ("Topics are built 12 pages at a time, so reviews stay small.") with "Find more ideas", which builds the next 12 in reading order (file and page order, then printed page number) into new topics (if another tab built some of them meanwhile, only pages that gained a card once duplicates of cards already in the set were dropped leave the waiting list; the same holds for a starter bite, whose pages that gave nothing wait for Find more ideas; when every page of the bite is still waiting, all of them leave the list, including pages whose ideas were already in the set or too thin for a topic, so Find more ideas always finishes; a Find more ideas that cannot be saved keeps its pages waiting and says "Could not save. Storage may be full. Free some space and try again." above the button), leaving out ideas the learner skipped: the same idea key, or a card on the same page whose term, answer or concept is that idea (code ideas match exactly) or whose statement starts with it.
- **Star, Skip and Undo** on Worth Practicing First: Star lifts an idea by 8 points (starred ideas lead, ties keep their order), Skip takes it off the shortlist and the next one fills in, and Undo reverses the last choice ("Skipped Stack." Undo). "View source" opens the page the idea came from. Choices only steer suggestions; they never change a card or its schedule.
- **Save for later and Restore**: saved pages leave the inbox but stay ordinary inbox pages everywhere else (a backup has them as inbox pages). Home and Add notes stop counting them as pages to sort. "Saved for Later" on Sort lists them with "Restore to inbox", which regroups them with the rest.
- **Inbox clear**: when nothing is left to sort, Sort says "Inbox clear", how many pages went into how many sets (kept in the tab for 10 minutes, so a reload keeps it), that each set starts small, and how many pages are saved for later, with "Home" and "Restore to inbox". Restore ranks a new shortlist. Skipping the last idea keeps its Undo.
- **Triage events** (pilot log and `lib.events`, counts only): `suggestion_decided` (pilot only: shortlist id, opaque idea id, star, skip, unstar or undo), `sets_filed` (sets, pages, pages waiting), `pages_saved_for_later` (pages, sets), `pages_restored` (pages) and `more_ideas_built` (pages, topics built).

## 24. v18: accounts and sync, all free (OVERRIDES 11.4 and 11.5 where they conflict)

Spencer, 2026-12-04: accounts and sync, all free. Waking the account server had turned the Plus paywall on for every visitor while web checkout was off, so nobody could pay; it was paused again within minutes.

- **Payments are a separate switch**: Plus is for sale only when the server has `OPENSTUDY_PAYMENTS=1` as well as the account keys. It is off. With it off, accounts work and nothing is locked, signed in or not: no paywall, no trial offer, no "Manage subscription" (except for a web subscription that still renews, below). Stripe Checkout answers 503 `billing_off`, and iOS asks the server right before a purchase or restore. The switch stops selling, never recording: the Stripe webhook, the billing portal, App Store notifications and the App Store transaction route answer whenever accounts are on.
- **`GET /api/config`**: `{billing: false}` when accounts are not configured; `{billing: false, reason: "unreachable"}` when the account server is down; `{billing: false, accounts: true, supabaseUrl, supabaseKey}` when accounts are up and Plus is not for sale; and the 11.4 shape plus `accounts: true` when it is. `billing` keeps meaning "Plus is for sale", so clients that read only `billing` (iOS builds before this change) stay unlocked. A client offline uses the last payments setting it saw, and treats never seen as free.
- **iOS**: reads `accounts` as well as `billing`; `needsPlus` is true only when Plus is for sale and the account has no active entitlement, in development and release builds alike (the release-only "not available yet" lock is gone). It asks `/api/config` again at most every 5 minutes, and always right before a purchase or restore, and once more after the product has loaded, just before StoreKit is called, so an app left open never starts a purchase or an App Store restore the server stopped selling; with no answer, nothing is bought. The paywall asks too when it opens, shows no offer until it has the answer, and steps aside if nothing is locked any more, then carries on with the lesson, practice, test or set that was asked for: once, and only while that paywall is still showing (an answer that arrives after Close, or a second tap's answer, does nothing). A paywall that was closed or replaced never reaches StoreKit: the last check before a purchase or restore also asks whether it is still showing. Signing in from the paywall carries on when nothing is locked any more (Plus on the account, or Plus off sale). Only the newest account check is used, so a slow older answer cannot bring back a lock a newer one cleared; config answers count in the order they were asked; an answer that says Plus is off sale unlocks at once, before the account check finishes; and anything begun before Sign out, or before signing in as someone else (a token refresh, an account check, a purchase being recorded), changes neither the saved session, the entitlement cache nor what is shown. Account answers update the offline entitlement cache in the order they were asked, and a deletion that finishes after someone else signed in leaves their session alone. Sign out clears the session on the device first, then tells the server. The app checks again when it comes back to the foreground, and an open paywall steps aside as soon as nothing is locked. One purchase or restore runs at a time, and both buttons stay off until it answers. Offline, signed in or not, it uses the last answer it saw (free when never seen). Sign in says "Everything is free." while Plus is not for sale.
- **Web, a tab left open**: `/api/config` is asked again once the last answer is more than 5 minutes old. Nothing locks and no offer shows on an old answer: before a paywall, a locked Create study set, Create all or Start this drill, the Plus page's offer, or Profile's Start free trial and Manage subscription, the server is asked again, and only a fresh "for sale" locks or offers; the account's own flag, loaded with the screen, never locks. A request that fails counts as a free answer, asked when it was sent, and an answer that a later one (in any tab, a failed one included) contradicts does not lock. Screens that lock or offer Plus (a locked lesson, practice or test, the Plus page, Profile, Sign in, Sort's paywall) ask again when the tab comes back into view and 5 minutes after each answer, so an open screen follows the switch both ways. A "for sale" answer lasts 5 minutes: after that, no offer or lock shows until the server answers again (a locked screen waits; a screen that was free stays open), and a tab woken from sleep with an older "for sale" answer hides the offer before it asks again (its age is read on both the wall clock and the monotonic clock, so setting the clock back does not extend it). When the browser goes offline, the offer goes at once (nothing is for sale offline); back online, the server is asked again, even if a request that failed while offline is less than 5 minutes old. A request to `/api/config` that has not answered within 5 seconds counts as failed (free), so a free action on Sort never waits longer than that. Sort's paywall closes itself once Plus is not for sale, and then the action it stood in front of goes on (closed by the learner, nothing happens). On Sort, the screen is inert and the Move page dialog closes while the server is asked (at most 5 seconds), and stays inert under the paywall, so a double tap files once and no page can be moved or filed under the action that was tapped; an answer that comes after Sort was left does nothing. On iOS, while Plus is for sale, the server is asked again once its answer is 5 minutes old, so an open Profile's Start free trial follows the switch without leaving the app; if that request fails, it is asked again every 30 seconds until it answers, so a lock the server has lifted does not stay up (an answer's age is read on both the wall clock and the uptime clock, so setting the clock back does not stop it, and a re-check never cancels a reload already under way). Every config request on iOS, the one made when signing in included, is used only if no newer answer has arrived, and is timed and re-checked like the others. The payments setting kept for offline use is replaced only by an answer asked for later than the one it holds (in any tab; this tab's questions are always ordered, and two tabs asking in the same millisecond keep the free answer); offline, nothing is for sale. Switching Plus off sale stops new checkouts at once; a Stripe Checkout page already open takes payment for at most 31 minutes after it was opened (just over Stripe's 30-minute minimum; its default is 24 hours). Start free trial and I already subscribe first ask the server whether Plus is still for sale (a paywall closed while it asks, even before the screen behind has opened, does nothing with the answer): if not, nobody is sent to sign in or to checkout, and every open Plus screen in that tab takes that answer at once, without asking again (a locked screen opens; Sort's held action goes on); a checkout the server refuses because Plus is not for sale does the same. Subscription changes are still recorded (the Stripe webhook answers whenever accounts are on), and a web subscription that still renews (trialing, active or past due) keeps Manage subscription and the billing portal, and Delete account says it cancels the web subscription, so it can always be canceled. The welcome email says "Everything in OpenStudy is free." while Plus is not for sale. The homepage mentions the trial and price only when the server would sell Plus (accounts configured and `OPENSTUDY_PAYMENTS=1`), read at build time. A late answer for an old session (signed out, or its entitlement) (a 200 or a failure) does not sign out, bring back, or replace the cached entitlement of, an account signed out or signed in since; on iOS, a "not signed in" answer signs out only when no newer account check is on its way.
- **Waiting on the account**: screens that study your own material open as soon as the config says Plus is not for sale, without waiting for `/api/me`. The Plus page shows nothing until the config has answered, so no offer flashes up.
- **Homepage**: "Importing, sorting and studying your notes is free." while Plus is not for sale (read at build time); the trial line returns with the switch.
- **Copy while Plus is not for sale**: Profile's section is "Account": "Signed in as {email}" or "Everything is free. An account is optional.", with Sign in, Sign out and Delete account ("This deletes your account. Your library stays on this device."; for an App Store subscription that still renews (trialing, active or past due), it adds where to cancel it, on web and iOS, because deleting the account does not stop Apple's billing). Sign in says "Everything is free. Your notes and lessons stay on this device." The Plus page says subscriptions are not available and everything is unlocked.

## 26. v20 (web): step 4, part 1: proof of recall

Step 4 of the plan in section 18, built by Claude (2026-12-04). Part 1 records proof that an idea is remembered; applying and connecting it (checked problems in a new context) come in part 2. iOS is not changed yet.

- **Which cards**: your own facts and definitions (never a sample). A quote's question shows its opening words and a picture is never typed, so neither is part of proof of recall yet.
- **Stages** (`engine/mastery.ts`, pure): earned only by committed first answers, never by levels, XP, accuracy or self-checks, and nothing is backfilled. **Remembered**: correct, unaided answers typed from memory on two different local dates after the date of first exposure (the first exposure's date is first sight, even for a card that was already due), each given when the card was due (not early) on the due date the session read: an answer counts only if no other session answered the card, typed or chosen, since this session began (or since the card fell due, if that was earlier), and the card's due date is still the one the session read when the answer is given (a Practice Test, another tab or another drill that reviewed it since moved it), so a second tab still showing an old due date earns nothing, one of them at least 7 local dates after the date of first exposure (calendar dates, so a clock change never moves it). **Applied**: then a correct, unaided first try at a checked problem in a new context, on a later date. **Connected**: then a correct, unaided first try at a checked contrast or combined problem, on a later date. Part 1 records only recall, so no card reaches Applied or Connected yet.
- **First exposure** (`webStudy.exposures`): when a drill starts, every such card in it gets the time it was first studied and the local date then (kept, so moving to another time zone changes nothing); later drills keep the first. Two tabs that both first show a card keep the earlier one. Cards studied before this step have none until studied again.
- **Attempts** (`webStudy.proofs`, one entry per session, card, mode and variant): the first answer typed from memory for a card in a session (a typed answer or the term for a definition) is kept with its local date, the time the card was due when the session began (none when it was new), when the session began, the verdict, and whether it was helped: the card was already seen earlier in the session (a chosen answer counts as seen), the answer was on screen as the grader reads it (any piece of the question a learner could copy, from the start of a word, sign or bracket to the end of a word, that the grader marks right, as "±5%" for "-5%", or a call or an operator inside quotes or backticks for that call or operator ("c(1,2,3)", "::"); a piece never starts or ends inside a word, and in code a name with "_" is one word, so "my_head( df )" does not show "head(df)"; for a number it also never starts inside a number or at a colon or comma, so "IPv4", "3D", "3-D", ".25%" and "RGB(1,0,0)" give no number; code token by token, spacing ignored and case kept, so "true" does not show "TRUE"; a quantity by its signed number, within the 2% the grader accepts ("1.49m" shows "1,500,000 people"), so "-25 percent" does not show "25%", digits inside a word are not a number ("IPv4" does not show "4 bytes"), ".25" is 0.25, not 25, and commas count only as thousands separators ("RGB(1,0,0)" does not show "100%"); the words after a number are split at spaces, dashes, hyphens, slashes and brackets ("1.5 million—how" and "1.5-million-person" show "1,500,000 people"); a word written onto a number or joined to it by a hyphen must fit the answer's unit for the number alone to show it ("3m", "3-meter", "5kg" and "25km" show "3 meters", "5 kilograms" and "25 km"; "3D", "3-D" and "3rd" do not show "3 meters"), and "1.5m", "20k" or "3bn" also read as millions, thousands or billions; "minus 25" or "negative 25" counts both ways, like a spaced minus; a minus set apart from its digits ("− 25") or after a letter or digit ("delta-25") may be a sign or a hyphen, so both readings count as shown; other text without case or punctuation; or words in the question the grader would mark correct, such as "25 percent" for "25%", even joined to the word before by a dash, hyphen, slash, colon, equals sign or bracket; a number keeps the sign written before it, as in "change:-25 percent" for "-25%"), or the source page of a card from the same page was opened in the session, or shown by a picture exercise (its page is on screen), Explain's "Compare with the source", or opening the page image from a thumbnail (in the feedback after an answer or on a flash card). While the source sheet is open, Enter does nothing to the drill, and moving on closes the sheet. Chosen answers never count as proof. A first answer picked from choices (or a self-check) on such a card still reviews it (moves its due date), so it is kept too, marked chosen and helped: it proves nothing, but it ends the credit for any other session still showing the old due date. "Apply" never reviews a card and keeps nothing. A second submit, a retry after a miss or a re-queued question adds nothing. Attempts older than 400 days decide nothing and are dropped from storage when a new attempt is recorded. Both maps are device-only web state, merged entry by entry between tabs (spec 23) and checked when read (a malformed entry or an impossible date is dropped).
- **Review lane**: in Practice, a card with a first exposure is asked from memory: a definition as "type the term", a fact as its key word typed (a typed blank needs no wrong choices), or as before when the card has no word to type.
- **Practice evidence**: a set's page shows "View practice evidence" once any of its cards has been studied. The sheet explains the Remembered rule, then lists each topic (its stage once every studied card in it has one) and each idea with "Remembered {date}", "From memory on {n} days" or "Not yet from memory", plus "Review due" whenever its review is owed. It ends with "Application practice unavailable" until part 2.
- **Pilot log** (spec 23): `proof_attempted {session, card, proof: recall, mode, due: new|due|early, assisted, verdict, exposed_days}`, and `first_production_submitted` now carries the real `assisted` (for a quote, its shown opening words count as help).

## 27. v21 (web): step 5, part 1: XP from memory and the kind streak (OVERRIDES 5.5 and 17's end screen where they conflict)

Step 5 of the plan in section 18, built by Claude (2026-12-04). Part 1 changes what earns XP and adds Spencer's kind streak with a free repair; the visible path and celebrations are part 2 (spec 28). No leagues and no hearts. iOS is not changed yet.

- **XP from memory** (`memoryPoint` in `lib/drill-log.ts`): 1 XP for each first answer typed right (a typed answer, a term for its definition, or the rest of a quote from its opening words, when they are not the whole quote) on a card not yet seen in the session, its source page not opened, and the answer not printed in the question (spec 26's helped rules). "Correct, almost" earns nothing. Choices, true or false, matching, flash cards, self-checks, Apply, retries and re-asked questions earn nothing. There is no bonus for finishing a lesson (was +10), for no mistakes (was +5) or for Apply (was +3). A Practice Test counts its first answers the same way (no bonus, was +10), and its review of misses counts like a drill.
- **Streak days** (`engine/streak.ts`): a local date on which you finished a drill: a lesson, a review, a connection, a Practice Test or its review of misses, whatever XP it earned. A finish reads the clock once for its grades, XP, streak day, event and pilot log entry (`finishLesson`, `finishPractice`, `finishTest`, and the drill log's `finish`), so one finished at midnight makes one day. Kept in `webStudy.streakDays` (a device-only map, merged entry by entry between tabs and checked when read) and as a day in `stats.dayXP` (0 when nothing was typed from memory), so a backup, another device or the iPhone app's days count too. A day still ahead of the local date (recorded in a time zone further east, before a trip or a clock change) counts toward the longest streak but not the current one. Between two tabs (`combineStats`), XP adds up: each drill's XP is a gain with its own id (the gains of the last 30 local dates are kept in `stats.recentXP`), and a change adds every gain it holds that the stored stats have not counted (its own, or one of its tab's earlier changes whose write failed) to what is stored, once, so two drills finished at once, even either side of midnight, both keep their XP and their day, and a change written again after a failed write, or overtaken by a later one, counts nothing twice. A gain older than the 30 dates kept was counted and let go. XP and each day's XP never go below what the change leaves (a backup merged in) plus the stored gains it has not seen, so a drill finished in one tab while another restores a backup keeps its XP in either order; the legacy streak fields come from the later active day. A backup has the totals, not the gain ids.
- **The kind streak** is worked out from the days each time, so every tab agrees. Days in a row make it. One missed day between two streak days is repaired for free when you study the day after it, at most once in 7 days, and the repaired day counts. The streak is alive while its last day is today or yesterday, or the day before yesterday with a free repair ready. Two missed days (or a second miss within 7 days of a repair) start a new streak at the next study day. The longest streak is also kept in `stats.longestStreak` each time a drill is finished, when another tab's change is folded in and when a backup is merged in (the longest the combined days make, over every recorded day, so the time zone it is read or saved in never lowers it), so it never goes down: a day added later (from a backup) can move where a free repair falls and so change the current streak, but not the longest. It includes the one recorded before this step; the legacy freeze counter no longer raises it. Nothing ever warns or scolds about a missed day.
- **End screen** (lessons, reviews and the review of misses): Accuracy, Time, "From memory" (N XP) and "Streak" (a yellow flame, N days), two by two on a phone, in one row on a wide screen. Under them one quiet line: "Come back tomorrow for day N+1." or, after a repair, "You missed yesterday, so it was repaired for free. Come back tomorrow for day N+1." The streak and the line are worked out from the library as it is now, so a change from another tab (a drill finished there either side of midnight) updates them while the screen is open.
- **Home**: under Today's minutes (or above the study sets when there is nothing for today), while there is a streak: "N-day streak." when you studied today, "N-day streak. Study today to keep it going." when you have not, and "N-day streak. You missed yesterday. Study today and it is repaired for free." when a repair is ready. No XP counter and no goal ring. Home, Profile and Settings read the time again at least once a minute, just after local midnight and when shown again, so they never show yesterday's streak, plan or week, or a due count more than a minute old. A drill or Practice Test begun before a Reset (in any tab) saves nothing when it finishes.
- **Profile** shows the kind streak and the longest one. **Settings**, "Your week": Days active are the streak days of the last 7.
- **Pilot log** (spec 23): `drill_finished` adds `xp`, `streak` (the streak with this drill counted), `streak_day` (the drill made today a streak day) and `repaired` (it repaired yesterday).
- `touchStreak` and the legacy `stats` fields (`streak`, `freezes`, `lastActiveDay`) still move as before for backups and the iPhone app; `addXP` no longer lets them raise `longestStreak`.

## 28. v22 (web): step 5, part 2: the path and celebrations

Step 5 of the plan in section 18, built by Claude (2026-12-04). Spencer's choices (cards, 2026-12-04): the path is a rail with rings (option B of three previews), and all three moments are celebrated. No confetti, no leagues, no hearts. iOS is not changed yet.

- **The path** (a set's Topics tab): each topic sits on a rail in plan order, with a ring that fills a fifth per level and a green check once the topic is begun. The next topic shows a blue dot in its ring and "Next up". Under a begun topic: "Level N of 5", or "Mastered" at 5; under one not begun, its summary as before. The rail is green below a begun topic and grey below the others. The row still opens the topic sheet, and its label still reads "{topic}, level N of 5". The level moved from the right of the row to under the title.
- **Celebrations** (`engine/celebrate.ts`, pure): one calm moment on the end screen of a lesson, a review or the review of misses, never more than one, only for something real, in this order:
  1. **Ideas remembered**: cards of the drill that reached Remembered (spec 26) in it. "{n} Idea(s) Remembered", then "Typed from memory on two days, a week or more after you first saw it (them)." Cards already Remembered when the drill began are not celebrated again.
  2. **A streak milestone**: 7, 30, 100 or 365 days, reached by the day's first drill (a free repair that jumps past one still counts). "{n}-Day Streak", then "A week (a month, 100 days, a year) of study in a row."
  3. **The topic's new level**, after a lesson that raised it: the drill's own title, then "Level N of 5. Finish it again to reach level N+1." or "Level 5 of 5, the highest."
  A review that only kept the streak going has no moment. The moment is a 112px ring above the title that fills once (from the old level to the new for a topic, empty to full otherwise): green with a check, or yellow with a flame for a streak; a light tap on phones that have one (`navigator.vibrate`); reduced motion shows it filled at once. The end screen's figures, streak line and Continue stay as in spec 27.
- **Pilot log** (spec 23): `celebration_shown` with `celebration` (remembered, streak or topic), plus `count` (ideas remembered) or `streak` (the milestone).
