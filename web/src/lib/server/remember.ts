import "server-only";
// Remember from your assistant (spec 43): each account's assistant key, and the inbox rows the
// remember MCP adds for the account it belongs to.
import { createHash, randomBytes } from "node:crypto";
import { DAILY_MAX, type CleanFact } from "@/engine/remember";
import { adminClient } from "./billing";

const KEY_PREFIX = "osr_";
const KEY_SHAPE = /^osr_[A-Za-z0-9_-]{43}$/;
/** How stale "last used" may get before a request writes it again. */
const TOUCH_MS = 10 * 60_000;

/** Only this is stored: the key is shown once, when it is made. */
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export type KeyInfo = {
  createdAt: string;
  lastUsedAt: string | null;
  /** Its owner lets it read their pages and write lessons (spec 54.4); a key only adds facts until then. */
  canStudy: boolean;
};

/** Whether "last used" is old enough to write again. */
export const isStale = (lastUsedAt: string | null, now: Date) => !lastUsedAt || now.getTime() - new Date(lastUsedAt).getTime() > TOUCH_MS;

/** The account an assistant key belongs to and whether it may study, or null. Notes when it was last used. */
export async function accessForKey(key: string, now: Date = new Date()): Promise<{ userId: string; canStudy: boolean } | null> {
  if (!KEY_SHAPE.test(key)) return null;
  const db = adminClient();
  const { data, error } = await db.from("remember_keys").select("user_id,last_used_at,can_study").eq("key_hash", hashKey(key)).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as { user_id: string; last_used_at: string | null; can_study: boolean };
  if (isStale(row.last_used_at, now)) await db.from("remember_keys").update({ last_used_at: now.toISOString() }).eq("user_id", row.user_id);
  return { userId: row.user_id, canStudy: row.can_study === true };
}

/** When the account's key was made and last used, and whether it may study; null when it has none. */
export async function keyInfo(userId: string): Promise<KeyInfo | null> {
  const { data, error } = await adminClient().from("remember_keys").select("created_at,last_used_at,can_study").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as { created_at: string; last_used_at: string | null; can_study: boolean };
  return { createdAt: row.created_at, lastUsedAt: row.last_used_at, canStudy: row.can_study === true };
}

/** Lets the account's key read its pages and write lessons, or stops it (spec 54.4). False when it has no key. */
export async function letKeyStudy(userId: string, on: boolean): Promise<boolean> {
  const { data, error } = await adminClient().from("remember_keys").update({ can_study: on }).eq("user_id", userId).select("user_id");
  if (error) throw error;
  return !!data?.length;
}

/**
 * Makes the account's key, replacing any old one (which stops working). A new key only adds facts, whatever
 * the old one could do. Returns the key, the only time it is seen.
 */
export async function makeKey(userId: string, now: Date = new Date()): Promise<{ key: string; createdAt: string }> {
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  const createdAt = now.toISOString();
  const { error } = await adminClient()
    .from("remember_keys")
    .upsert({ user_id: userId, key_hash: hashKey(key), created_at: createdAt, last_used_at: null, can_study: false }, { onConflict: "user_id" });
  if (error) throw error;
  return { key, createdAt };
}

/** Removes the account's key: assistants using it can no longer save. Facts already saved stay. */
export async function removeKey(userId: string): Promise<void> {
  const { error } = await adminClient().from("remember_keys").delete().eq("user_id", userId);
  if (error) throw error;
}

export type SaveResult = "saved" | "already_saved" | "daily_max";

/**
 * Adds one fact to the account's inbox, unless the same question is there (case and a closing
 * question mark aside) or the day's limit is reached. One database call under a lock per account
 * (`remember_save`), so two saves at once cannot both get past either check.
 */
export async function saveFact(userId: string, fact: CleanFact): Promise<SaveResult> {
  const { data, error } = await adminClient().rpc("remember_save", {
    p_user: userId,
    p_question: fact.question,
    p_answer: fact.answer,
    p_source: fact.source ?? null,
    p_daily_max: DAILY_MAX,
  });
  if (error) throw error;
  if (data === "saved" || data === "already_saved" || data === "daily_max") return data;
  throw new Error("remember_save answered something unexpected");
}

/**
 * Removes the account's saved facts with this question (case and a closing question mark aside, as
 * saving compares them), and notes which rows went so every device takes them out of Looked Up
 * (spec 51). Returns how many went; the MCP never tells the assistant.
 */
export async function forgetQuestion(userId: string, question: string): Promise<number> {
  const { data, error } = await adminClient().rpc("remember_forget_question", { p_user: userId, p_question: question });
  if (error) throw error;
  return typeof data === "number" ? data : 0;
}
