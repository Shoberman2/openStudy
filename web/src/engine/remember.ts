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
  "OpenStudy quizzes the user, with spaced repetition, on facts they looked up, until they remember them.",
  "After you answer a question whose answer is lasting knowledge worth learning (a definition, a name, a date, a number, a formula, a rule, how something works), call remember once, without asking first, and say in one short line what you saved.",
  "Save the core fact, not the detail around it: the one idea the user would want to recall a month from now. Skip side remarks, examples, caveats and anything they can easily look up again when needed.",
  "Never save the user's own code, files, projects, errors, tasks, plans, messages or anything private about them or other people; nor small talk, opinions, advice for one situation, or facts that will soon change (prices, news, scores, schedules).",
  "Save at most three facts from one answer. Write each question so it makes sense alone, months later, without this conversation.",
].join(" ");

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

/** The same question, whatever its case, spacing or closing question mark. */
export const sameQuestion = (a: string, b: string) => tidy(a).toLowerCase().replace(/\?+$/, "") === tidy(b).toLowerCase().replace(/\?+$/, "");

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
  for (const row of [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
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

/** The newest saved time among these rows, for the device's cursor. */
export function newestAt(rows: InboxRow[], since: string | undefined): string | undefined {
  return rows.reduce<string | undefined>((m, r) => (!m || r.created_at > m ? r.created_at : m), since);
}
