"use client";

// Remember from your assistant (spec 43): while signed in, brings the facts an assistant saved for the
// account into Looked Up: on sign-in, when the tab comes back into view, and every five minutes. Each
// fact is added once (its card id comes from its row), and this device remembers how far it has read.
import { useEffect } from "react";
import { newestAt, takeRemembered, type InboxRow } from "@/engine/remember";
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
    const run = async () => {
      if (running || document.visibilityState !== "visible") return;
      running = true;
      try {
        const sb = await supabase();
        if (!sb || !alive) return;
        const since = localStorage.getItem(cursorKey(userId)) ?? undefined;
        // From the last one read on (inclusive: two facts saved in the same instant are both read).
        let q = sb.from("remember_inbox").select("id,question,answer,source,created_at").eq("user_id", userId).order("created_at", { ascending: true }).limit(500);
        if (since) q = q.gte("created_at", since);
        const { data, error } = await q;
        if (error || !alive || !data?.length) return;
        const rows = data as InboxRow[];
        await commitChange((l) => takeRemembered(l, rows).lib, resetEpoch());
        const newest = newestAt(rows, since);
        if (newest && alive) localStorage.setItem(cursorKey(userId), newest);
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
