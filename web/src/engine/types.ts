// Library v1 (shared/SPEC.md section 2). Identical on web and iOS.

export type Bringing = "books" | "class" | "anything";
/** Values written by v1 clients; mapped to ["books"] on load. */
export type LegacyBringing = "screenshots" | "notes" | "both";
export type Goal = "ideas" | "facts" | "quotes" | "apply";
export type PracticePref = "tap" | "blank" | "type" | "flash";
export type DailyGoal = 10 | 20 | 30 | 50;

export type Profile = {
  onboarded: boolean;
  /** Shown on the Profile screen (spec 11.3). */
  name?: string;
  bringing: Bringing[];
  /** Exam date from onboarding, applied to the first class project created (then cleared). */
  pendingGoalDate?: string;
  goals: Goal[];
  practice: PracticePref[];
  dailyGoalXP: DailyGoal;
  reminder?: string;
};

export type Stats = {
  xp: number;
  streak: number;
  longestStreak: number;
  lastActiveDay?: string;
  freezes: number;
  dayXP: Record<string, number>;
  /** XP gains of the last 30 local dates (spec 27): two tabs' XP adds up, and a change applied twice counts once. */
  recentXP?: XPGain[];
};

/** XP earned by one finished drill, with its own id. */
export type XPGain = { id: string; day: string; xp: number };

export type ProjectColor = "blue" | "red" | "yellow" | "green" | "ink";
export const PROJECT_COLORS: ProjectColor[] = ["blue", "red", "yellow", "green", "ink"];

export type Project = {
  id: string;
  title: string;
  author?: string;
  color: ProjectColor;
  createdAt: string;
  focus: "ideas" | "ideas+quotes";
  quotesAsked: boolean;
  sample?: boolean;
  type?: ProjectType;
  goalDate?: string;
  minutesPerDay?: number;
  /** Subject shelf, e.g. "Biology" (spec 9.4). */
  category?: string;
  /** Theme lessons picked on "What do you want to focus on?" (spec 13.5); empty means everything. */
  focusLessons?: string[];
  focusAsked?: boolean;
  /** What the book or course is about, looked up by the assistant that wrote its lessons (spec 54). */
  about?: { text: string; sources?: { title: string; url: string }[]; /** When it was written: the newest one stays. */ at?: string };
  /** Pages an assistant has read for this set's lessons (spec 54); the others still wait for it. */
  written?: string[];
};

export type ProjectType = "book" | "class" | "other";

export type PageKind = "screenshot" | "note" | "photo" | "pdf" | "slides" | "doc";

export type Page = {
  id: string;
  projectId: string | null;
  kind: PageKind;
  text: string;
  sourceName?: string;
  sourceIndex?: number;
  /** PDF/PPTX metadata title of the source file, used to name the file's unit. */
  sourceTitle?: string;
  heading?: string;
  verbatim?: boolean;
  header?: string;
  suggestedTitle?: string;
  suggestedAuthor?: string;
  /** The page's set was named by the folder or album it came from (spec 47): only that exact name joins it. */
  setFrom?: "folder" | "album";
  image?: string;
  assetId?: string;
  /** Apple Notes folder and note id (spec 9.1). */
  folder?: string;
  noteId?: string;
  /** The page is a word list (spec 10.2). */
  words?: WordEntry[];
  /** dHash of the image, 16 hex chars (spec 10.3). */
  imageHash?: string;
  /** Printed page number read from a screenshot (spec 10.5). */
  pageNumber?: number;
  /** A Kindle highlight's or note's location range, start to end (spec 25). */
  kindleLocation?: [number, number];
  /** The book its source named at import (lowercased title and author): its identity for import duplicates, kept when Sort renames the group (spec 25). */
  sourceBook?: string;
  createdAt: string;
};

export type WordEntry = { term: string; definition?: string };

export type Lesson = {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  kind: "theme" | "quotes";
  order: number;
  level: number;
  sessions: number;
  /** A model already tried writing concept questions for this lesson (spec 13.6). */
  conceptsWritten?: boolean;
  /** Who wrote this theme (spec 54). Absent: built by the app's own rules (spec 4, 8.4). */
  by?: Writer;
  /** The theme's claim in one plain sentence. */
  idea?: string;
  /** A few sentences that teach it, shown before the first question. */
  teach?: string;
  /** When a later row wrote its idea and explanation anew: the newest text stays, whichever device read it. */
  textAt?: string;
  /** One sentence copied word for word from a page. */
  quote?: { text: string; pageId?: string };
  /** The pages it draws on. */
  pageIds?: string[];
  /** Looked up outside the pages. */
  more?: MoreItem[];
  /** Ideas in other sets it connects to; shown on both sides. */
  links?: IdeaLink[];
};

/** Who wrote a theme or a question (spec 54): an assistant the learner connected, or the device's own model. */
export type Writer = "assistant" | "device";

/** Something looked up outside the pages that helps with a theme (spec 54). `at`: when it was added; the newest stay. */
export type MoreItem = { id: string; title: string; text: string; url: string; source: string; at?: string };

/** A connection from the theme that holds it to a theme in another set (spec 54). */
export type IdeaLink = { id: string; lessonId: string; how: string; kind?: LinkKind };
export type LinkKind = "same" | "cause" | "contrast" | "example";

/** What a written question asks for (spec 54). "recall" is open: no choices, a full answer with key points. */
export type StudyForm = "meaning" | "why" | "effect" | "compare" | "example" | "apply" | "connect" | "recall";

export type Srs = {
  state: "new" | "learning" | "review";
  ease: number;
  interval: number;
  due: string;
  reps: number;
  lapses: number;
};

export type Card = {
  id: string;
  lessonId: string;
  projectId: string;
  pageId?: string;
  /** "picture": a photo or diagram page to recall from the image (spec 11.2). */
  kind: "fact" | "quote" | "picture";
  statement: string;
  cloze?: string;
  question?: string;
  answer?: string;
  distractors?: string[];
  falseStatement?: string;
  attribution?: string;
  term?: string;
  definition?: string;
  /** The idea a concept card tests (spec 13.1). */
  concept?: string;
  /** Who wrote it (spec 54). Absent: built by the app's own rules. */
  by?: Writer;
  form?: StudyForm;
  /** Why the answer is right, shown after answering. */
  why?: string;
  /** The first step of help before answering: a nudge that does not give the answer away. */
  hint?: string;
  /** What a full answer covers (recall questions). */
  points?: string[];
  /** The connection a "connect" question tests. */
  linkId?: string;
  /** The learner said it is not a good question: never asked again. */
  bad?: true;
  /** When it was last answered, in the app or to an assistant: no device counts an answer twice, and a merge keeps the newest. */
  answered?: string;
  srs: Srs;
};

export type LibEvent = {
  t: string;
  name: string;
  props?: Record<string, string | number | boolean>;
};

/** A file already imported on this device (spec 21): its pages, so a repeat is skipped while they exist. */
export type WebImport = { pageIds: string[]; at: string; /** Still saving in chunks (a long PDF); not a finished import yet. */ partial?: true };

/** A learner's call on a suggested idea (spec 23): starred ideas rank first, skipped ones stop being suggested. */
export type IdeaChoice = { d: "star" | "skip"; at: string };

/** An inbox page put aside with Save for later (spec 23). It stays an ordinary inbox page everywhere else. */
export type LaterHold = { at: string };

/** A page filed into a set that the set has not been built from yet (spec 23); Find more ideas builds it. */
export type Unbuilt = { projectId: string; at: string };

/** One pilot recording on this device (spec 23). Written once; stopping and truncation are marker events. */
export type PilotRun = { startedAt: string };

/** A pilot observation: counts, flags and opaque ids only, never page text, answers, file names or people. */
export type PilotEvent = {
  run: string;
  seq: number;
  t: string;
  /** Local date when it happened (YYYY-MM-DD). */
  day: string;
  name: string;
  props?: Record<string, string | number | boolean | string[]>;
};

/**
 * One committed first answer that can count as proof of learning (spec 26). Counts, flags and ids
 * only: never the answer itself.
 */
export type ProofAttempt = {
  card: string;
  /** recall: from memory; apply: a checked problem in a new context; connect: a contrast or combined problem. */
  mode: "recall" | "apply" | "connect";
  /** The checked variant answered (apply and connect), versioned. */
  variant?: string;
  session: string;
  at: string;
  /** Local date when it was answered (YYYY-MM-DD). */
  day: string;
  /** When the card was due as the session began; absent when it was new or not due yet. */
  dueAt?: string;
  /** Helped before answering: a hint or example shown, or the card already seen earlier in the session. */
  assisted: boolean;
  verdict: "correct" | "close" | "wrong";
  /** When the session began, so its due date can be checked against other sessions' answers since. */
  began?: string;
  /** A chosen (not typed) answer: it proves nothing, but it reviewed the card (its due date moved). */
  chosen?: true;
};

/** Device-only web state (spec 21). Never exported, never sent to iOS. */
export type WebStudy = {
  schema: 1;
  imports?: Record<string, WebImport>;
  /** Set by each Reset; work begun before a Reset (in any tab) checks it and stops. */
  resetId?: string;
  /** Star or Skip per suggested idea, by idea key. */
  choices?: Record<string, IdeaChoice>;
  /** Inbox pages saved for later, by page id. */
  later?: Record<string, LaterHold>;
  /** Filed pages waiting for Find more ideas, by page id. */
  unbuilt?: Record<string, Unbuilt>;
  /** Qualifying answers per finished drill, keyed `<YYYY-MM-DD>|<session>`, kept for the last 60 days. */
  activity?: Record<string, number>;
  /** Pilot recordings, by run id. */
  pilotRuns?: Record<string, PilotRun>;
  /** Pilot events, by event id. */
  pilot?: Record<string, PilotEvent>;
  /** Proof attempts (spec 26), keyed `<session>|<card>|<mode>|<variant>`: the first answer in a session counts. */
  proofs?: Record<string, ProofAttempt>;
  /** When each card was first studied in the proof lane, by card id. Two tabs keep the earlier one. */
  exposures?: Record<string, Exposure>;
  /** Local dates (YYYY-MM-DD) on which a drill was finished: the kind streak's days (spec 27). */
  streakDays?: Record<string, 1>;
};

/** A card's first exposure (spec 26): the time, and the local date then (so a time zone change never moves it). */
export type Exposure = { at: string; day: string };

/** WebStudy fields that are maps of independent entries, so two tabs can each add entries without losing the other's. */
export const WEB_MAPS = ["choices", "later", "unbuilt", "activity", "pilotRuns", "pilot", "proofs", "exposures", "streakDays"] as const;
export type WebMapKey = (typeof WEB_MAPS)[number];

export type Library = {
  version: 1;
  profile: Profile;
  stats: Stats;
  projects: Project[];
  pages: Page[];
  lessons: Lesson[];
  cards: Card[];
  events: LibEvent[];
  webStudy?: WebStudy;
};

export type Grade = "again" | "hard" | "good" | "easy";
