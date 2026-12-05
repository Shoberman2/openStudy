"use client";

// Remember from your assistant (spec 43): while signed in, brings the facts an assistant saved for the
// account into Looked Up: on sign-in, when the tab comes back into view, and every five minutes. Each
// fact is taken once per device (the cursor keeps the rows read), so a fact deleted or reset away is
// not added back; its card id comes from its row, so another device or tab never adds it twice.
import { useEffect } from "react";
import { advanceCursor, parseCursor, takeRemembered, unreadRows, type InboxRow } from "@/engine/remember";
import { supabase } from "./auth";
import { useUserId } from "./cloud-backup";
import { useLibrary } from "./store";

const EVERY_MS = 5 * 60_000;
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
      const { data, error } = await q;
      if (error || !alive || !data) return;
      const rows = unreadRows(data as InboxRow[], cursor);
      if (!rows.length) return;
      await commitChange((l) => takeRemembered(l, rows).lib, since);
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
 * Deletes the inbox row of a fact an assistant saved, so no device adds it to Looked Up again. True
 * once the account has no such row; false when signed out or the server could not be reached.
 */
export async function forgetInboxRow(rowId: string): Promise<boolean> {
  try {
    const sb = await supabase();
    if (!sb || !(await sb.auth.getSession()).data.session) return false;
    const { error } = await sb.from("remember_inbox").delete().eq("id", rowId);
    return !error;
  } catch {
    return false;
  }
}
