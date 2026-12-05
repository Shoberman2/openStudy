import "server-only";
// Remember from your assistant (spec 43): each account's assistant key, and the inbox rows the
// remember MCP adds for the account it belongs to.
import { createHash, randomBytes } from "node:crypto";
import { DAILY_MAX, sameQuestion, type CleanFact } from "@/engine/remember";
import { adminClient } from "./billing";

const KEY_PREFIX = "osr_";
const KEY_SHAPE = /^osr_[A-Za-z0-9_-]{43}$/;
/** How stale "last used" may get before a request writes it again. */
const TOUCH_MS = 10 * 60_000;

/** Only this is stored: the key is shown once, when it is made. */
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export type KeyInfo = { createdAt: string; lastUsedAt: string | null };

/** The account an assistant key belongs to, or null. Notes when it was last used. */
export async function userForKey(key: string, now: Date = new Date()): Promise<string | null> {
  if (!KEY_SHAPE.test(key)) return null;
  const db = adminClient();
  const { data, error } = await db.from("remember_keys").select("user_id,last_used_at").eq("key_hash", hashKey(key)).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as { user_id: string; last_used_at: string | null };
  if (!row.last_used_at || now.getTime() - new Date(row.last_used_at).getTime() > TOUCH_MS) {
    await db.from("remember_keys").update({ last_used_at: now.toISOString() }).eq("user_id", row.user_id);
  }
  return row.user_id;
}

/** When the account's key was made and last used; null when it has none. */
export async function keyInfo(userId: string): Promise<KeyInfo | null> {
  const { data, error } = await adminClient().from("remember_keys").select("created_at,last_used_at").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as { created_at: string; last_used_at: string | null };
  return { createdAt: row.created_at, lastUsedAt: row.last_used_at };
}

/** Makes the account's key, replacing any old one (which stops working). Returns the key, the only time it is seen. */
export async function makeKey(userId: string, now: Date = new Date()): Promise<{ key: string; createdAt: string }> {
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  const createdAt = now.toISOString();
  const { error } = await adminClient()
    .from("remember_keys")
    .upsert({ user_id: userId, key_hash: hashKey(key), created_at: createdAt, last_used_at: null }, { onConflict: "user_id" });
  if (error) throw error;
  return { key, createdAt };
}

/** Removes the account's key: assistants using it can no longer save. Facts already saved stay. */
export async function removeKey(userId: string): Promise<void> {
  const { error } = await adminClient().from("remember_keys").delete().eq("user_id", userId);
  if (error) throw error;
}

export type SaveResult = "saved" | "already_saved" | "daily_max";

/** Adds one fact to the account's inbox, unless the same question is there or the day's limit is reached. */
export async function saveFact(userId: string, fact: CleanFact, now: Date = new Date()): Promise<SaveResult> {
  const db = adminClient();
  const { data, error } = await db.from("remember_inbox").select("question,created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(5000);
  if (error) throw error;
  const rows = (data ?? []) as { question: string; created_at: string }[];
  if (rows.some((r) => sameQuestion(r.question, fact.question))) return "already_saved";
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();
  if (rows.filter((r) => r.created_at >= dayAgo).length >= DAILY_MAX) return "daily_max";
  const { error: insertError } = await db.from("remember_inbox").insert({ user_id: userId, question: fact.question, answer: fact.answer, source: fact.source ?? null });
  if (insertError) throw insertError;
  return "saved";
}
