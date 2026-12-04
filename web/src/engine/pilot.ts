// Pilot measurement and study days (spec 23). Everything here stays on the device in `webStudy`:
// it is stripped from backups and exports, never joins `lib.events`, and is never uploaded.
// The pilot log holds counts, flags, timings and opaque ids. It never holds page text, answers,
// file names, names or email.
//
// Every entry is written once under its own key and never edited, so two tabs writing at the same
// time merge (spec 21's record-level changes) instead of overwriting each other. A run is started by
// its `pilotRuns` entry and stopped or truncated by marker events; a marker can't be undone by a
// stale tab, so stopping is final.
import type { Library, PilotEvent, PilotRun, WebStudy } from "./types";
import { addDays, localDay, newId } from "./util";

/** Events kept per run. Past this the run is marked truncated and stops recording. */
export const PILOT_CAP = 3000;
/** Events older than this are dropped (and a stopped run with nothing left goes too). */
export const PILOT_KEEP_DAYS = 30;
/** Study days kept for the Profile and the pilot's attendance metric. */
export const ACTIVITY_KEEP_DAYS = 60;

const STOPPED = "run_stopped";
const TRUNCATED = "run_truncated";
const MARKERS = new Set([STOPPED, TRUNCATED]);

/** The events the app records. Anything else found in storage is dropped on load and export. */
export const PILOT_EVENTS = new Set([
  STOPPED,
  TRUNCATED,
  "capture_selected",
  "capture_finished",
  "shortlist_shown",
  "shortlist_started",
  "suggestion_decided",
  "drill_started",
  "first_production_submitted",
  "drill_finished",
  "celebration_shown",
  "sets_filed",
  "pages_saved_for_later",
  "pages_restored",
  "more_ideas_built",
  "proof_attempted",
]);

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A time as the app writes it (`toISOString`), nothing more. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const isIsoTime = (t: unknown): t is string => typeof t === "string" && ISO.test(t) && !Number.isNaN(Date.parse(t));
const HEX = /^[0-9a-f]{16}$/;
type Field = "n" | "b" | "id" | "ids" | string[];
const counts = (names: string) => Object.fromEntries(names.split(" ").map((k) => [k, "n" as Field]));
/** The only fields an event may carry, and what each may hold: a count, a flag, a random id, opaque idea ids, or one of a few words. */
export const PILOT_FIELDS: Record<string, Field> = {
  ...counts(
    "files pdf images slides docs other added duplicates attention failed ms count typed groups named pages items production " +
      "eligible_new eligible_due eligible_early qualifying answered seconds sets waiting starter built exposed_days xp streak",
  ),
  existing: "b",
  sample: "b",
  eligible: "b",
  assisted: "b",
  streak_day: "b",
  repaired: "b",
  batch: "id",
  shortlist: "id",
  session: "id",
  idea: "id",
  card: "id",
  ideas: "ids",
  decision: ["star", "skip", "unstar", "undo"],
  kind: ["lesson", "review", "connection"],
  mode: ["type", "term-type", "q-recall"],
  verdict: ["correct", "close", "wrong"],
  due: ["new", "due", "early"],
  proof: ["recall", "apply", "connect"],
  celebration: ["remembered", "streak", "topic"],
};

type PropValue = string | number | boolean | string[];
export type PilotProps = Record<string, PropValue | undefined>;

const web = (lib: Library): WebStudy => lib.webStudy ?? { schema: 1 };
const withWeb = (lib: Library, patch: Partial<WebStudy>): Library => ({ ...lib, webStudy: { ...web(lib), ...patch, schema: 1 } });
const markerId = (run: string, name: string) => `${run}:${name}`;

/** Keeps only known fields holding the kind of value each allows; anything else (a name, a sentence) is dropped. */
export function cleanProps(props: Record<string, unknown>): PilotEvent["props"] | undefined {
  const out: Record<string, PropValue> = {};
  for (const [k, v] of Object.entries(props)) {
    const f = Object.hasOwn(PILOT_FIELDS, k) ? PILOT_FIELDS[k] : undefined;
    if (!f || v === undefined) continue;
    if (f === "n") {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    } else if (f === "b") {
      if (typeof v === "boolean") out[k] = v;
    } else if (f === "id") {
      if (typeof v === "string" && ID.test(v)) out[k] = v;
    } else if (f === "ids") {
      if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string" && HEX.test(x)).slice(0, 50);
    } else if (typeof v === "string" && f.includes(v)) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A stored event in the expected shape, with only known names and safe values; otherwise null. */
export function cleanEvent(v: Record<string, unknown>): PilotEvent | null {
  if (typeof v.run !== "string" || typeof v.seq !== "number" || typeof v.t !== "string" || typeof v.day !== "string" || typeof v.name !== "string") return null;
  if (!PILOT_EVENTS.has(v.name) || !ID.test(v.run) || !/^\d{4}-\d{2}-\d{2}$/.test(v.day) || !isIsoTime(v.t) || !Number.isFinite(v.seq)) return null;
  const props = v.props && typeof v.props === "object" && !Array.isArray(v.props) ? cleanProps(v.props as Record<string, unknown>) : undefined;
  return { run: v.run, seq: v.seq, t: v.t, day: v.day, name: v.name, ...(props ? { props } : {}) };
}

const has = (lib: Library, run: string, name: string) => !!web(lib).pilot?.[markerId(run, name)];

/** Runs not stopped, earliest first (two tabs joining at once agree on the earliest). */
function openRuns(lib: Library): { id: string; run: PilotRun }[] {
  return Object.entries(web(lib).pilotRuns ?? {})
    .filter(([id]) => !has(lib, id, STOPPED))
    .sort((a, b) => a[1].startedAt.localeCompare(b[1].startedAt) || a[0].localeCompare(b[0]))
    .map(([id, run]) => ({ id, run }));
}

/** The open pilot run, if this device is enrolled. */
export function openRun(lib: Library): { id: string; run: PilotRun } | null {
  return openRuns(lib)[0] ?? null;
}

/**
 * The run to download: the open one, else the one with the latest recorded event (so after two tabs
 * joined at once and Stop closed both, the run that holds the log is the one downloaded).
 */
export function latestRun(lib: Library): { id: string; run: PilotRun } | null {
  const open = openRun(lib);
  if (open) return open;
  const lastAt = new Map<string, string>();
  for (const e of Object.values(web(lib).pilot ?? {})) if (!MARKERS.has(e.name) && e.t > (lastAt.get(e.run) ?? "")) lastAt.set(e.run, e.t);
  // A run with events beats an empty one; then the latest event (or start) wins.
  const runs = Object.entries(web(lib).pilotRuns ?? {}).sort((a, b) => {
    const ea = lastAt.has(a[0]) ? 1 : 0;
    const eb = lastAt.has(b[0]) ? 1 : 0;
    const ta = lastAt.get(a[0]) ?? a[1].startedAt;
    const tb = lastAt.get(b[0]) ?? b[1].startedAt;
    return eb - ea || tb.localeCompare(ta) || b[0].localeCompare(a[0]);
  });
  return runs.length ? { id: runs[0][0], run: runs[0][1] } : null;
}

/** Enrollment: opens a run unless one is already open. */
export function startPilot(lib: Library, now: Date = new Date(), id: string = newId()): Library {
  if (openRun(lib)) return lib;
  return withWeb(lib, { pilotRuns: { ...(web(lib).pilotRuns ?? {}), [id]: { startedAt: now.toISOString() } } });
}

function marker(run: string, name: string, now: Date, seq: number): PilotEvent {
  return { run, seq, t: now.toISOString(), day: localDay(now), name };
}

/** Stops every open run. Final: the stop marker is never removed while the run is kept. */
export function stopPilot(lib: Library, now: Date = new Date()): Library {
  const open = openRuns(lib);
  if (!open.length) return lib;
  const pilot = { ...(web(lib).pilot ?? {}) };
  for (const r of open) pilot[markerId(r.id, STOPPED)] = marker(r.id, STOPPED, now, 0);
  return withWeb(lib, { pilot });
}

/**
 * Drops events older than 30 days (markers stay with their run) and stopped runs whose events are
 * all gone. Returns the same library when nothing is old.
 */
export function prunePilot(lib: Library, now: Date = new Date()): Library {
  const w = web(lib);
  const cutoff = addDays(now, -PILOT_KEEP_DAYS).toISOString();
  const all = w.pilot ?? {};
  const runs = w.pilotRuns ?? {};
  const live = new Set<string>();
  const pilot: Record<string, PilotEvent> = {};
  // A run that reached the cap stays truncated after its events age out: the marker is written first.
  const perRun = new Map<string, { n: number; seq: number; t: string }>();
  for (const e of Object.values(all))
    if (!MARKERS.has(e.name)) {
      const r = perRun.get(e.run) ?? { n: 0, seq: 0, t: "" };
      perRun.set(e.run, { n: r.n + 1, seq: Math.max(r.seq, e.seq), t: e.t > r.t ? e.t : r.t });
    }
  for (const [run, r] of perRun)
    if (r.n >= PILOT_CAP && !all[markerId(run, TRUNCATED)]) pilot[markerId(run, TRUNCATED)] = { run, seq: r.seq + 1, t: r.t, day: r.t.slice(0, 10), name: TRUNCATED };
  for (const [id, e] of Object.entries(all)) {
    if (MARKERS.has(e.name) || e.t >= cutoff) pilot[id] = e;
    if (!MARKERS.has(e.name) && e.t >= cutoff) live.add(e.run);
  }
  const keptRuns: Record<string, PilotRun> = {};
  for (const [id, r] of Object.entries(runs)) {
    const stoppedAt = all[markerId(id, STOPPED)]?.t;
    const gone = stoppedAt !== undefined && stoppedAt < cutoff && !live.has(id);
    if (!gone) keptRuns[id] = r;
  }
  // Events of runs that are gone (or never existed) go too.
  for (const [id, e] of Object.entries(pilot)) if (!keptRuns[e.run]) delete pilot[id];
  const sameEvents = Object.keys(pilot).length === Object.keys(all).length && Object.keys(pilot).every((id) => id in all);
  const sameRuns = Object.keys(keptRuns).length === Object.keys(runs).length;
  if (sameEvents && sameRuns) return lib;
  return withWeb(lib, { pilot, pilotRuns: keptRuns });
}

/**
 * Records one pilot event while a run is open (otherwise the library is returned unchanged).
 * The same event id is recorded once. Old events age out here, so the log stays bounded.
 */
export function appendPilotEvent(
  lib: Library,
  name: string,
  props: PilotProps | ((runId: string) => PilotProps) = {},
  now: Date = new Date(),
  eventId: string = newId(),
  /** Only record into this run (a drill keeps the run it began in). */
  onlyRun?: string,
): Library {
  const open = openRun(lib);
  if (!open || !PILOT_EVENTS.has(name) || MARKERS.has(name)) return lib;
  if (onlyRun !== undefined && open.id !== onlyRun) return lib;
  if (web(lib).pilot?.[eventId] || has(lib, open.id, TRUNCATED)) return lib;
  const pruned = prunePilot(lib, now);
  // Pruning may have just recorded the run's truncation (its overflow aged out): stop here too.
  if (has(pruned, open.id, TRUNCATED)) return pruned;
  const kept = web(pruned).pilot ?? {};
  let count = 0;
  let seq = 0;
  for (const e of Object.values(kept))
    if (e.run === open.id && !MARKERS.has(e.name)) {
      count++;
      seq = Math.max(seq, e.seq);
    }
  if (count >= PILOT_CAP) return withWeb(pruned, { pilot: { ...kept, [markerId(open.id, TRUNCATED)]: marker(open.id, TRUNCATED, now, seq + 1) } });
  const p = cleanProps(typeof props === "function" ? props(open.id) : props);
  const event: PilotEvent = { run: open.id, seq: seq + 1, t: now.toISOString(), day: localDay(now), name, ...(p ? { props: p } : {}) };
  return withWeb(pruned, { pilot: { ...kept, [eventId]: event } });
}

/**
 * An opaque id for something with content in it (an idea, a group): stable within a run, and
 * not reversible without the run id, which never leaves the device with the content.
 */
export function opaqueId(runId: string, key: string): string {
  // Two FNV-1a passes with different seeds give 64 bits, plenty for ids within one device's run.
  const fnv = (s: string, seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };
  const s = `${runId}\u0000${key}`;
  return fnv(s, 2166136261) + fnv(s, 3735928559);
}

export type PilotExport = {
  format: "openstudy-pilot";
  version: 1;
  run: string;
  startedAt: string;
  endedAt?: string;
  exportedAt: string;
  truncated: boolean;
  warning?: string;
  /** Local study days in the last 60 (attendance), with qualifying answer counts. */
  studyDays: Record<string, number>;
  events: (PilotEvent & { id: string })[];
};

/**
 * The separate pilot download. Contains no page text, answers, file names, names or email. The
 * window, the cap and the stop are applied here too, so the file is right even if storage is not
 * (an old event not yet pruned, a few events two tabs added past the cap, a tab that missed the stop).
 */
export function exportPilotRun(lib: Library, now: Date = new Date()): PilotExport | null {
  const r = latestRun(lib);
  if (!r) return null;
  const all = web(lib).pilot ?? {};
  const cutoff = addDays(now, -PILOT_KEEP_DAYS).toISOString();
  const endedAt = all[markerId(r.id, STOPPED)]?.t;
  const sorted = Object.entries(all)
    .filter(([, e]) => e.run === r.id && !MARKERS.has(e.name) && e.t >= cutoff && (!endedAt || e.t <= endedAt))
    .map(([id, e]) => ({ id, e: cleanEvent(e as unknown as Record<string, unknown>) }))
    .filter((x): x is { id: string; e: PilotEvent } => !!x.e)
    .sort((a, b) => a.e.t.localeCompare(b.e.t) || a.e.seq - b.e.seq || a.id.localeCompare(b.id));
  const truncated = sorted.length > PILOT_CAP || !!all[markerId(r.id, TRUNCATED)];
  const events = sorted.slice(0, PILOT_CAP).map(({ id, e }, i) => ({ id, ...e, seq: i + 1 }));
  return {
    format: "openstudy-pilot",
    version: 1,
    run: r.id,
    startedAt: r.run.startedAt,
    ...(endedAt ? { endedAt } : {}),
    exportedAt: now.toISOString(),
    truncated,
    ...(truncated ? { warning: `This run reached ${PILOT_CAP} events and stopped recording. Metrics after that point are incomplete.` } : {}),
    studyDays: dailyActivity(lib, now),
    events,
  };
}

/** Qualifying answers by local date, from the per-drill entries (`<date>|<session>`), last 60 days. */
export function dailyActivity(lib: Library, now: Date = new Date()): Record<string, number> {
  const cutoff = localDay(addDays(now, -ACTIVITY_KEEP_DAYS));
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(web(lib).activity ?? {})) {
    const day = k.slice(0, 10);
    if (day >= cutoff) out[day] = (out[day] ?? 0) + n;
  }
  return out;
}

/**
 * Adds one drill's qualifying answers to today's study day. Each drill has its own entry, so two
 * tabs finishing drills on the same day both count. Days older than 60 are dropped.
 */
export function recordActivity(lib: Library, n: number, now: Date = new Date(), session: string = newId()): Library {
  if (n <= 0) return lib;
  const cutoff = localDay(addDays(now, -ACTIVITY_KEEP_DAYS));
  const activity: Record<string, number> = {};
  for (const [k, c] of Object.entries(web(lib).activity ?? {})) if (k.slice(0, 10) >= cutoff) activity[k] = c;
  activity[`${localDay(now)}|${session}`] = n;
  return withWeb(lib, { activity });
}

/** Days with qualifying study among the last `days` local dates, today included. */
export function studyDays(lib: Library, now: Date = new Date(), days = 7): number {
  const daily = dailyActivity(lib, now);
  let n = 0;
  for (let i = 0; i < days; i++) if ((daily[localDay(addDays(now, -i))] ?? 0) > 0) n++;
  return n;
}
