// Pilot measurement and study days (spec 23). Everything here stays on the device in `webStudy`:
// it is stripped from backups and exports, never joins `lib.events`, and is never uploaded.
// The pilot log holds counts, flags, timings and opaque ids. It never holds page text, answers,
// file names, names or email.
import type { Library, PilotEvent, PilotRun, WebStudy } from "./types";
import { addDays, localDay, newId } from "./util";

/** Events kept per run. Past this the run is marked truncated and stops recording. */
export const PILOT_CAP = 3000;
/** Events older than this are dropped. */
export const PILOT_KEEP_DAYS = 30;
/** Study days kept for the Profile and the pilot's attendance metric. */
export const ACTIVITY_KEEP_DAYS = 60;

type PropValue = string | number | boolean | string[];
export type PilotProps = Record<string, PropValue | undefined>;

const web = (lib: Library): WebStudy => lib.webStudy ?? { schema: 1 };
const withWeb = (lib: Library, patch: Partial<WebStudy>): Library => ({ ...lib, webStudy: { ...web(lib), ...patch, schema: 1 } });

/** The open pilot run, if this device is enrolled. */
export function openRun(lib: Library): { id: string; run: PilotRun } | null {
  const runs = Object.entries(web(lib).pilotRuns ?? {}).filter(([, r]) => !r.endedAt);
  if (!runs.length) return null;
  runs.sort((a, b) => b[1].startedAt.localeCompare(a[1].startedAt));
  return { id: runs[0][0], run: runs[0][1] };
}

/** The run to download: the open one, else the latest. */
export function latestRun(lib: Library): { id: string; run: PilotRun } | null {
  const open = openRun(lib);
  if (open) return open;
  const runs = Object.entries(web(lib).pilotRuns ?? {}).sort((a, b) => b[1].startedAt.localeCompare(a[1].startedAt));
  return runs.length ? { id: runs[0][0], run: runs[0][1] } : null;
}

/** Enrollment: opens a run unless one is already open. */
export function startPilot(lib: Library, now: Date = new Date(), id: string = newId()): Library {
  if (openRun(lib)) return lib;
  return withWeb(lib, { pilotRuns: { ...(web(lib).pilotRuns ?? {}), [id]: { startedAt: now.toISOString() } } });
}

/** Stops recording. The run's events stay for download until they age out. */
export function stopPilot(lib: Library, now: Date = new Date()): Library {
  const open = openRun(lib);
  if (!open) return lib;
  return withWeb(lib, { pilotRuns: { ...(web(lib).pilotRuns ?? {}), [open.id]: { ...open.run, endedAt: now.toISOString() } } });
}

/** A value safe to keep: numbers, flags, and short id-like strings (no spaces, so no sentences). */
const SAFE = /^[A-Za-z0-9_:.-]{0,64}$/;
function cleanProps(props: PilotProps): PilotEvent["props"] | undefined {
  const out: Record<string, PropValue> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (typeof v === "number") {
      if (Number.isFinite(v)) out[k] = v;
    } else if (typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") {
      if (SAFE.test(v)) out[k] = v;
    } else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === "string" && SAFE.test(x)).slice(0, 50);
  }
  return Object.keys(out).length ? out : undefined;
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
): Library {
  const open = openRun(lib);
  if (!open) return lib;
  const w = web(lib);
  const all = w.pilot ?? {};
  if (all[eventId]) return lib;
  const cutoff = addDays(now, -PILOT_KEEP_DAYS).toISOString();
  const kept: Record<string, PilotEvent> = {};
  let count = 0;
  let seq = 0;
  for (const [id, e] of Object.entries(all)) {
    if (e.t < cutoff) continue;
    kept[id] = e;
    if (e.run === open.id) {
      count++;
      seq = Math.max(seq, e.seq);
    }
  }
  if (count >= PILOT_CAP) {
    if (open.run.truncated) return Object.keys(kept).length === Object.keys(all).length ? lib : withWeb(lib, { pilot: kept });
    return withWeb(lib, { pilot: kept, pilotRuns: { ...(w.pilotRuns ?? {}), [open.id]: { ...open.run, truncated: true } } });
  }
  const p = cleanProps(typeof props === "function" ? props(open.id) : props);
  const event: PilotEvent = { run: open.id, seq: seq + 1, t: now.toISOString(), day: localDay(now), name, ...(p ? { props: p } : {}) };
  return withWeb(lib, { pilot: { ...kept, [eventId]: event } });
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

/** The import batch most recently selected in the open run, to link a shortlist to its capture. */
export function latestBatch(lib: Library): string | undefined {
  const open = openRun(lib);
  if (!open) return undefined;
  let best: PilotEvent | undefined;
  for (const e of Object.values(web(lib).pilot ?? {}))
    if (e.run === open.id && e.name === "capture_selected" && (!best || e.t > best.t || (e.t === best.t && e.seq > best.seq))) best = e;
  const b = best?.props?.batch;
  return typeof b === "string" ? b : undefined;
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

/** The separate pilot download. Contains no page text, answers, file names, names or email. */
export function exportPilotRun(lib: Library, now: Date = new Date()): PilotExport | null {
  const r = latestRun(lib);
  if (!r) return null;
  const events = Object.entries(web(lib).pilot ?? {})
    .filter(([, e]) => e.run === r.id)
    .map(([id, e]) => ({ id, ...e }))
    .sort((a, b) => a.t.localeCompare(b.t) || a.seq - b.seq || a.id.localeCompare(b.id));
  return {
    format: "openstudy-pilot",
    version: 1,
    run: r.id,
    startedAt: r.run.startedAt,
    ...(r.run.endedAt ? { endedAt: r.run.endedAt } : {}),
    exportedAt: now.toISOString(),
    truncated: !!r.run.truncated,
    ...(r.run.truncated ? { warning: `This run reached ${PILOT_CAP} events and stopped recording. Metrics after that point are incomplete.` } : {}),
    studyDays: { ...(web(lib).activity ?? {}) },
    events,
  };
}

/** Counts qualifying answers toward today's study day; days older than 60 are dropped. */
export function recordActivity(lib: Library, n: number, now: Date = new Date()): Library {
  if (n <= 0) return lib;
  const day = localDay(now);
  const cutoff = localDay(addDays(now, -ACTIVITY_KEEP_DAYS));
  const activity: Record<string, number> = {};
  for (const [d, c] of Object.entries(web(lib).activity ?? {})) if (d >= cutoff) activity[d] = c;
  activity[day] = (activity[day] ?? 0) + n;
  return withWeb(lib, { activity });
}

/** Days with qualifying study among the last `days` local dates, today included. */
export function studyDays(lib: Library, now: Date = new Date(), days = 7): number {
  const activity = web(lib).activity ?? {};
  let n = 0;
  for (let i = 0; i < days; i++) if ((activity[localDay(addDays(now, -i))] ?? 0) > 0) n++;
  return n;
}
