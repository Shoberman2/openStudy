"use client";

// Remember from your assistant (spec 43): while signed in, brings the facts an assistant saved for the
// account into Looked Up: on sign-in, when the tab comes back into view, and every five minutes. Each
// fact is taken once per device (the cursor keeps the rows read), so a fact deleted or reset away is
// not added back; its card id comes from its row, so another device or tab never adds it twice.
// Each read also takes out the facts removed since (spec 51), from this app anywhere or by an assistant.
import { useEffect } from "react";
import { advanceCursor, parseCursor, unreadRows, type InboxRow } from "@/engine/remember";
import { takeInbox } from "@/engine/remove";
import { supabase } from "./auth";
import { useUserId } from "./cloud-backup";
import { useLibrary } from "./store";

const EVERY_MS = 5 * 60_000;
/** The newest removals read each time; applying them again changes nothing. */
const FORGOTTEN_READ = 1000;
const cursorKey = (userId: string) => `openstudy.remember.${userId}`;

export function RememberInbox() {
  const { ready, commitChange, resetEpoch } = useLibrary();
  const userId = useUserId();

  useEffect(() => {
    if (!ready || !userId) return;
    let alive = true;
    let running = false;
    const poll = async () => {
      const sb = await supabase();
      if (!sb || !alive) return;
      // Read before the request: a Reset while it is out stops this read's change.
      const since = resetEpoch();
      const cursor = parseCursor(localStorage.getItem(cursorKey(userId)));
      // From the last saved time read on, inclusive (two facts saved in the same instant are both
      // read); the rows already taken at that time are skipped.
      let q = sb.from("remember_inbox").select("id,question,answer,source,created_at").eq("user_id", userId).order("created_at", { ascending: true }).limit(500);
      if (cursor) q = q.gte("created_at", cursor.at);
      const read = await q;
      if (!alive) return;
      // The notes after the facts: a fact removed before the facts were read has its note by now.
      const gone = await sb.from("remember_forgotten").select("row_id").eq("user_id", userId).order("forgotten_at", { ascending: false }).limit(FORGOTTEN_READ);
      // Without the notes nothing is taken (one of the facts may be removed already): the next run tries again.
      if (!alive || gone.error || !gone.data) return;
      // Every removal read, every time: a fact brought back from the account's copy goes again.
      const forgotten = (gone.data as { row_id: string }[]).map((r) => r.row_id);
      const rows = !read.error && read.data ? unreadRows(read.data as InboxRow[], cursor) : [];
      if (!rows.length && !forgotten.length) return;
      await commitChange((l) => takeInbox(l, rows, forgotten), since);
      if (!rows.length) return;
      const next = advanceCursor(rows, cursor);
      if (next) localStorage.setItem(cursorKey(userId), JSON.stringify(next));
    };
    const run = async () => {
      if (running || document.visibilityState !== "visible") return;
      running = true;
      try {
        // One tab reads at a time, so no tab takes rows from a read that began before another tab
        // took them (and the user deleted or reset them away); a tab that finds the lock held skips.
        const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
        if (locks) await locks.request(cursorKey(userId), { ifAvailable: true }, async (lock) => (lock ? poll() : undefined));
        else await poll();
      } catch {
        // A Reset or a failed read: the next run tries again.
      } finally {
        running = false;
      }
    };
    void run();
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => void run(), EVERY_MS);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, [ready, userId, commitChange, resetEpoch]);

  return null;
}

/**
 * Deletes the inbox row of a fact an assistant saved, so no device adds it to Looked Up again, and
 * notes it so the devices that added it take it out (spec 51). True once the account has no such row;
 * false when signed out or the server could not be reached.
 */
export async function forgetInboxRow(rowId: string): Promise<boolean> {
  try {
    const sb = await supabase();
    if (!sb || !(await sb.auth.getSession()).data.session) return false;
    const { data, error } = await sb.rpc("remember_forget_row", { p_row: rowId });
    return !error && data === true;
  } catch {
    return false;
  }
}
