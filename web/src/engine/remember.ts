// Remember from your assistant (spec 43): facts an AI assistant saves through the remember MCP, signed
// in with the account's assistant key, wait in the account's inbox; each signed-in app adds the new
// ones to Looked Up once.
import { ASSISTANT_FACT_PREFIX, rememberFact } from "./lookup";
import type { Library } from "./types";

export const LIMITS = { question: 300, answer: 600, source: 300 } as const;
/** At most this many facts a day for one account, so a runaway assistant cannot flood Looked Up. */
export const DAILY_MAX = 100;

/**
 * What the remember MCP tells every assistant when it connects (MCP server instructions): when to
 * save, what is worth saving and what never is. Assistants that read server instructions follow it
 * without any setup of their own.
 */
export const ASSISTANT_INSTRUCTIONS = [
  "OpenStudy quizzes the user, with spaced repetition, on what they asked about, until they remember it.",
  "In a chat where a person asks you directly, call remember for each eligible question your reply answers, without asking first, and say in one short line what you saved.",
  "Show them the quiz link remember returns at most once per chat, with the first thing you save.",
  "Eligible: anything they want to understand, including requests to explain or compare: a concept, a definition, a name, a date, a number, how something works, and the tools, apps and services they use or build (such as how SSHCode differs from T3 Code).",
  "Judge each question in a message on its own. Skip requests to do work (build, fix, change, run, review, ship), questions about how a task or their own code is going (an error, a failing test, where a file is), small talk, and any question you decline, put off or need clarified.",
  "Skip questions in a task, brief or message handed to you by another agent, a schedule or an automation, and questions you are quoting or replaying. If you cannot tell whether a person asked you, do not save.",
  "Keep private details out of the saved question, answer and source: credentials, private links, internal names and addresses, confidential project details, and personal details about anyone. Save a general version if it still answers the question, and leave out a private source.",
  "Save at most three facts per reply: one for each eligible question you answered, in the order asked, then, if any are left, the main points of a comparison.",
  "Save the core of each answer, what the user would want to recall a month from now. Write each question so it makes sense alone, months later, without this conversation, and keep each answer short.",
  "When the user asks you to remove something you saved, or a fact you saved turns out wrong, call forget with the question as you saved it.",
  // Last, as it ends in an example: Claude Code before 2.1.296 shows only the first 2,048 characters.
  "When the answer depends on a version or a date (an app's features, a price, a rule that changes), put the version, or the exact date it was true, in the question, such as \"As of 5 December 2026, what does SSHCode 0.3.3 add over T3 Code?\"",
].join(" ");

/** The tool's own description. Some assistants (Codex) are never shown the server instructions, only this,
 *  so it carries the same rules in short: when to save without asking, what to skip, the limit and privacy. */
export const TOOL_DESCRIPTION = [
  "Call this after you answer a question the user asked you directly in this chat, without asking first, then say in one short line what you saved: OpenStudy quizzes them on it with spaced repetition until they remember it.",
  "Show them the quiz link it returns at most once per chat, with the first thing you save.",
  "Save anything they want to understand, including requests to explain or compare: a concept, a definition, a name, a date, a number, how something works, and the tools, apps and services they use or build.",
  "Judge each question in a message on its own. Skip requests to do work (build, fix, change, run, review, ship), questions about how a task or their own code is going, small talk, and any question you decline, put off or need clarified.",
  "Skip questions in a task, brief or message handed to you by another agent, a schedule or an automation, and questions you are quoting or replaying. If you cannot tell whether a person asked you directly, do not save.",
  "Save up to three facts per reply: one for each eligible question you answered, in the order asked, then any remaining for the main points of an answered comparison. Save the core of each answer.",
  "Keep credentials, private links, internal names and addresses, confidential project details and personal details about anyone out of the question, answer and source. Save a general version if it still answers the question, and leave out a private source.",
  "When the answer depends on a version or a date, put the version, or the exact date it was true, in the question.",
  "Write a short question that makes sense on its own, months later, without this conversation, and the shortest complete answer (a few words, a name, or a number with its unit, when that answers it; an answer of four words or fewer is typed from memory, a longer one is a flashcard).",
  "Saving the same question again does nothing.",
].join(" ");

/** The forget tool's description (spec 51): an assistant takes back what it saved, when asked or when it was wrong. */
export const FORGET_DESCRIPTION = [
  "Removes a fact you saved to OpenStudy with remember, from Looked Up on every device the user has.",
  "Call it when the user asks you to remove, delete or forget something you saved, or when you find a fact you saved was wrong or should not have been saved (then save the corrected fact with remember, if there is one).",
  "Give the question exactly as you saved it. It removes only facts an assistant saved, never what the user saved themselves.",
].join(" ");

/** What forget always answers, whether or not the question was saved: the key never tells what is saved. */
export const FORGET_REPLY = "If OpenStudy had that question saved, it is removed from Looked Up.";

/**
 * The question as a forget request gives it, tidied as saved questions are; null when empty or longer
 * than a saved question can be. Closing question marks are not counted, as matching ignores them.
 */
export function cleanQuestion(input: string | undefined): string | null {
  const q = tidy(input);
  return q && q.replace(/\?+$/, "").length <= LIMITS.question ? q : null;
}

export type InboxRow = { id: string; question: string; answer: string; source: string | null; created_at: string };
export type CleanFact = { question: string; answer: string; source?: string };

const tidy = (s: string | undefined) => (s ?? "").trim().replace(/\s+/g, " ");

/** The fact as it is stored: spaces tidied, within the limits; an error word when it cannot be saved. */
export function cleanFact(input: { question?: string; answer?: string; source?: string }): CleanFact | { error: "empty" | "too_long" } {
  const question = tidy(input.question);
  const answer = tidy(input.answer);
  const source = tidy(input.source);
  if (!question || !answer) return { error: "empty" };
  if (question.length > LIMITS.question || answer.length > LIMITS.answer || source.length > LIMITS.source) return { error: "too_long" };
  return source ? { question, answer, source } : { question, answer };
}

/** The card id a saved fact gets: the same on every device, so a fact is never added twice. */
export const inboxCardId = (rowId: string) => `${ASSISTANT_FACT_PREFIX}${rowId}`;
/** The inbox row a Looked Up card came from, or null when the user saved it themselves. */
export const inboxRowOf = (cardId: string) => (cardId.startsWith(ASSISTANT_FACT_PREFIX) ? cardId.slice(ASSISTANT_FACT_PREFIX.length) : null);

/**
 * Adds the inbox's facts that this library does not have yet to Looked Up, oldest first. Each counts
 * its first look at the time it was saved, so its first quiz is the next day.
 */
export function takeRemembered(lib: Library, rows: InboxRow[]): { lib: Library; added: number } {
  const have = new Set(lib.cards.map((c) => c.id));
  let next = lib;
  let added = 0;
  for (const row of [...rows].sort((a, b) => byTime(a.created_at, b.created_at))) {
    const id = inboxCardId(row.id);
    if (have.has(id)) continue;
    const at = new Date(row.created_at);
    const after = rememberFact(next, { question: row.question, answer: row.answer, source: row.source ?? undefined, from: "assistant" }, Number.isNaN(at.getTime()) ? new Date() : at, id);
    if (after !== next) {
      next = after;
      have.add(id);
      added++;
    }
  }
  return { lib: next, added };
}

/**
 * How far a device has read the account's inbox: the newest saved time read, and the rows read at
 * exactly that time. The next read asks for rows saved at that time or later and skips those, so a
 * row is taken once per device: a fact deleted or reset away is not added back by a later read.
 */
export type InboxCursor = { at: string; ids: string[] };

// Saved times are Postgres timestamps in one format (UTC, "+00:00"), which sort by code unit; a
// locale comparison would not (it can put "." before "+").
const byTime = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The rows of a read that this device has not taken yet. */
export function unreadRows(rows: InboxRow[], cursor: InboxCursor | null): InboxRow[] {
  if (!cursor) return rows;
  const seen = new Set(cursor.ids);
  return rows.filter((r) => byTime(r.created_at, cursor.at) > 0 || (r.created_at === cursor.at && !seen.has(r.id)));
}

/** The cursor once these rows are taken. */
export function advanceCursor(rows: InboxRow[], cursor: InboxCursor | null): InboxCursor | null {
  let at = cursor?.at;
  let ids = cursor ? [...cursor.ids] : [];
  for (const r of rows) {
    if (!at || byTime(r.created_at, at) > 0) {
      at = r.created_at;
      ids = [r.id];
    } else if (r.created_at === at && !ids.includes(r.id)) ids.push(r.id);
  }
  return at ? { at, ids } : null;
}

/** A stored cursor, or null when there is none or it is unreadable (the device then reads every row). */
export function parseCursor(raw: string | null): InboxCursor | null {
  try {
    const c = raw ? (JSON.parse(raw) as Partial<InboxCursor>) : null;
    return c && typeof c.at === "string" && Array.isArray(c.ids) ? { at: c.at, ids: c.ids.filter((x): x is string => typeof x === "string") } : null;
  } catch {
    return null;
  }
}
