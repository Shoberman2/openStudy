import "server-only";
// The account's library as its devices will have it (spec 54.4): the copy a device last saved, with the
// facts its assistants saved (spec 43, 51) and everything assistants sent since applied to it, so a theme
// written a minute ago can be connected before any device has read it. The copy itself is never changed
// here: every device applies the rows to its own library and saves that.
import { normalizeLibrary, type RawLibrary } from "@/engine/library";
import type { InboxRow } from "@/engine/remember";
import { takeInbox } from "@/engine/remove";
import { applyStudyRows, settleWritten, type StudyRow } from "@/engine/study";
import type { Library } from "@/engine/types";
import { adminClient } from "./billing";

/** At most this many rows a day for one account, so a runaway assistant cannot flood it. */
export const STUDY_DAILY_MAX = 300;
const PAGE = 500;

/** Every row of one of the account's tables, by its time and then its id: the Data API gives a limited number at a time. */
async function allRows<T>(userId: string, table: string, columns: string, [time, id]: [string, string]): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await adminClient()
      .from(table)
      .select(columns)
      .eq("user_id", userId)
      .order(time, { ascending: true })
      .order(id, { ascending: true })
      .range(rows.length, rows.length + PAGE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE) return rows;
  }
}

/** Another one whenever a device saves the account's copy or an assistant's row arrives. */
export const markOf = (version: number | null, newestRow?: string): string => `${version ?? 0}-${newestRow ?? 0}`;

/** The account's mark now, from two small reads. */
export async function accountMark(userId: string): Promise<string> {
  const [copy, row] = await Promise.all([
    adminClient().from("library_backups").select("version").eq("user_id", userId).maybeSingle(),
    adminClient().from("study_inbox").select("id").eq("user_id", userId).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (copy.error || row.error) throw copy.error ?? row.error;
  return markOf((copy.data as { version: number } | null)?.version ?? null, (row.data as { id: string } | null)?.id);
}

export type AccountLibrary = {
  lib: Library;
  /** Null when no device has saved a copy yet: then the library holds only its assistants' facts. */
  version: number | null;
  /** What assistants sent, already applied to the library, in the order it was saved. */
  rows: StudyRow[];
};

export async function accountLibrary(userId: string, now: Date = new Date()): Promise<AccountLibrary> {
  const [copy, facts, rows] = await Promise.all([
    adminClient().from("library_backups").select("library,version").eq("user_id", userId).maybeSingle(),
    allRows<InboxRow>(userId, "remember_inbox", "id,question,answer,source,created_at", ["created_at", "id"]),
    allRows<StudyRow>(userId, "study_inbox", "id,kind,body,created_at", ["created_at", "id"]),
  ]);
  if (copy.error) throw copy.error;
  // Read after the facts: one removed before they were read has its note by now.
  const gone = await allRows<{ row_id: string }>(userId, "remember_forgotten", "row_id", ["forgotten_at", "row_id"]);
  const saved = copy.data as { library: RawLibrary; version: number } | null;
  const lib = takeInbox(normalizeLibrary(saved?.library ?? {}, now), facts, gone.map((g) => g.row_id));
  // As on the devices: what gave way to an assistant's themes stays away, also when the copy still has it.
  return { lib: settleWritten(applyStudyRows(lib, rows, now)), version: saved ? Number(saved.version) : null, rows };
}

/** `sent` marks what an assistant sent, when what is kept of it leaves something out: the same thing again is known by it. */
export type MoreSent = Extract<StudyRow, { kind: "more" }>["body"] & { sent?: string };
/** What an assistant sent, before it is a row. */
export type StudyDraft = { [K in StudyRow["kind"]]: { kind: K; body: Extract<StudyRow, { kind: K }>["body"] } }[StudyRow["kind"]];
export type SavedRow = { id: string; created_at: string };

/** Over 200 KB, the day's limit is reached, or other lessons were saved for the set since the library was read. */
export type NotSaved = "too_large" | "daily_max" | "newer";

/**
 * Keeps one row for the account's devices, or says why not. `rows` is what the draft was checked against: what was
 * saved since then is looked at again under the account's lock. The same thing sent twice is one row, and gets it back.
 */
export async function saveStudyRow(userId: string, { kind, body }: StudyDraft, rows: StudyRow[]): Promise<SavedRow | NotSaved> {
  // The time as the database gave it: a Date would round it to before the row it belongs to.
  const { data, error } = await adminClient().rpc("study_save", { p_user: userId, p_kind: kind, p_body: body, p_daily_max: STUDY_DAILY_MAX, p_seen: rows.at(-1)?.created_at ?? null });
  if (error) throw error;
  const r = data as Partial<SavedRow> & { error?: string };
  if (r.error === "too_large" || r.error === "daily_max" || r.error === "newer") return r.error;
  if (!r.id || !r.created_at) throw new Error("study_save answered something unexpected");
  return { id: r.id, created_at: r.created_at };
}
