"use client";

// Lessons from an assistant (spec 54.4): while signed in, reads the rows assistants saved for the account
// (themes, connections, looked-up items, answers given in a chat) and applies each to this device's
// library, once: on sign-in, when the tab comes back into view, and every minute. A row for a set that has
// not synced here yet waits in the cursor and is asked for again by id.
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { parseStudyCursor, takeStudyRows, WAIT_BATCH, type StudyCursor, type StudyRow } from "@/engine/study";
import type { Library } from "@/engine/types";
import { supabase } from "./auth";
import { inDrill, useFirstSyncDone, useUserId } from "./cloud-backup";
import { useLibrary } from "./store";

const EVERY_MS = 60_000;
/** Rows read at a time: one can hold a whole set's lessons. */
export const PAGE_ROWS = 25;
const PAGES_MAX = 40;
const cursorKey = (userId: string) => `openstudy.study.${userId}`;

/** The account's rows as the reader asks for them; the tests hand in their own. `null`: this server has no such table. */
export type StudyRows = {
  /** Rows saved at `from.at` or later, oldest first, without those in `from.ids` (already read). */
  after: (from: StudyCursor | null, limit: number) => Promise<StudyRow[] | null>;
  byId: (ids: string[]) => Promise<StudyRow[] | null>;
};

export type StudyInboxRead = {
  rows: StudyRows;
  cursor: StudyCursor | null;
  /** Ask for the waiting rows too: their set, theme or card may be here now. */
  waiting: boolean;
  /** The library as this tab shows it. */
  latest: () => Library;
  /** A change on what every tab has stored; it writes nothing when it gets its input back. */
  commit: (fn: (stored: Library) => Library) => Promise<unknown>;
  /** Keeps how far this device has read: only after the rows are in the stored library. */
  keep: (cursor: StudyCursor) => void;
  now?: () => Date;
};

/**
 * One read of the inbox. False when the server has no such table yet. Everything goes through
 * `takeStudyRows`, also when nothing new was saved: a merge with another device can bring back lessons that
 * had given way, and they give way again.
 */
export async function readStudyInbox({ rows, cursor, waiting, latest, commit, keep, now = () => new Date() }: StudyInboxRead): Promise<boolean> {
  let at = cursor;
  const take = async (got: StudyRow[]) => {
    const t = now();
    const seen = latest();
    if (!got.length && takeStudyRows(seen, [], at, t).lib === seen) return;
    let next = at;
    await commit((stored) => {
      const r = takeStudyRows(stored, got, at, t);
      next = r.cursor;
      return r.lib;
    });
    at = next;
    if (got.length && at) keep(at);
  };

  const again = waiting ? (cursor?.waiting ?? []).map((w) => w.id) : [];
  const held: StudyRow[] = [];
  for (let i = 0; i < again.length; i += WAIT_BATCH) {
    const some = await rows.byId(again.slice(i, i + WAIT_BATCH));
    if (!some) return false;
    held.push(...some);
  }
  for (let page = 0; page < PAGES_MAX; page++) {
    const fresh = await rows.after(at, PAGE_ROWS);
    if (!fresh) return false;
    await take(page === 0 ? [...held, ...fresh] : fresh);
    if (fresh.length < PAGE_ROWS) break;
  }
  return true;
}

/** The table is not there: the server is older than this app. */
const NO_TABLE = new Set(["42P01", "PGRST205"]);

function accountRows(sb: NonNullable<Awaited<ReturnType<typeof supabase>>>, userId: string): StudyRows {
  const read = () => sb.from("study_inbox").select("id,kind,body,created_at").eq("user_id", userId);
  const answer = ({ data, error }: { data: unknown; error: { code?: string } | null }): StudyRow[] | null => {
    if (error && NO_TABLE.has(error.code ?? "")) return null;
    if (error || !data) throw error ?? new Error("no answer");
    return data as StudyRow[];
  };
  return {
    after: async (from, limit) => {
      let q = read();
      if (from) q = q.gte("created_at", from.at);
      if (from?.ids.length) q = q.not("id", "in", `(${from.ids.join(",")})`);
      return answer(await q.order("created_at", { ascending: true }).order("id", { ascending: true }).limit(limit));
    },
    byId: async (ids) => answer(await read().in("id", ids)),
  };
}

export function StudyInbox() {
  const { lib, ready, commitChange, resetEpoch } = useLibrary();
  const userId = useUserId();
  // A new device takes the account's sets first: the rows are about them, and may already be in them.
  const synced = useFirstSyncDone(userId);
  const drilling = inDrill(usePathname() ?? "");
  const latest = useRef(lib);
  useEffect(() => {
    latest.current = lib;
  }, [lib]);

  useEffect(() => {
    if (!ready || !userId || !synced || drilling) return;
    let alive = true;
    let running = false;
    let missing = false;
    // What the waiting rows were last looked for in: they are asked for again once that has changed.
    let tried: Library | null = null;
    const poll = async () => {
      const sb = await supabase();
      if (!sb || !alive) return;
      // Read before the request: a Reset while it is out stops this read's change.
      const since = resetEpoch();
      const seen = latest.current;
      const changed = !tried || tried.projects !== seen.projects || tried.lessons !== seen.lessons || tried.pages !== seen.pages || tried.cards.length !== seen.cards.length;
      const there = await readStudyInbox({
        rows: accountRows(sb, userId),
        cursor: parseStudyCursor(localStorage.getItem(cursorKey(userId))),
        waiting: changed,
        latest: () => latest.current,
        commit: (fn) => {
          if (!alive) throw new Error("stopped");
          return commitChange(fn, since);
        },
        keep: (c) => localStorage.setItem(cursorKey(userId), JSON.stringify(c)),
      });
      tried = seen;
      missing = !there;
    };
    const run = async () => {
      if (running || missing || document.visibilityState !== "visible") return;
      running = true;
      try {
        // One tab reads at a time; a tab that finds the lock held skips.
        const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
        if (locks) await locks.request(cursorKey(userId), { ifAvailable: true }, async (lock) => (lock ? poll() : undefined));
        else await poll();
      } catch {
        // A Reset, or a read or a write that failed: the next run tries again.
      } finally {
        running = false;
      }
    };
    void run();
    const onVisible = () => void run();
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => void run(), EVERY_MS);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, [ready, userId, synced, drilling, commitChange, resetEpoch]);

  return null;
}
