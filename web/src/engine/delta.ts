// Record-level library changes (spec 21). The web app writes what changed on top of what is
// stored, so a second tab (or an import finishing in the background) never overwrites another
// writer's pages, sets, lessons or cards with a stale copy.
import { WEB_MAPS, type Card, type LibEvent, type Lesson, type Library, type Page, type Project, type WebImport, type WebMapKey } from "./types";

type Rec = { id: string };
/**
 * `add`: records that are new. `change`: edited records, applied only while the record still
 * exists (an edit made on a stale copy never brings back a record another tab deleted).
 * `order`: the full order, when it is not "stored order, then new records at the end".
 */
export type CollDelta<T extends Rec> = { add: T[]; change: T[]; remove: string[]; order?: string[] };
export type LibraryDelta = {
  profile?: Library["profile"];
  stats?: Library["stats"];
  projects?: CollDelta<Project>;
  pages?: CollDelta<Page>;
  lessons?: CollDelta<Lesson>;
  cards?: CollDelta<Card>;
  /** New events at the end, or (after a restore re-sorted them) the whole list. */
  events?: { append: LibEvent[] } | { all: LibEvent[] };
  imports?: { upsert: Record<string, WebImport>; remove: string[] };
  /** Entries of the other keyed web maps (spec 23), the same way as `imports`. */
  web?: Partial<Record<WebMapKey, MapDelta>>;
};
type MapDelta = { upsert: Record<string, unknown>; remove: string[] };

const COLLECTIONS = ["projects", "pages", "lessons", "cards"] as const;

/** Same keys with identical values: a copy that changed nothing is not a change. */
function shallowEqual(a: object, b: object): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]);
}

const sameValue = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
type CollKey = (typeof COLLECTIONS)[number];

function diffColl<T extends Rec>(prev: T[], next: T[]): CollDelta<T> | undefined {
  if (prev === next) return undefined;
  const before = new Map(prev.map((x) => [x.id, x]));
  const after = new Set<string>();
  const add: T[] = [];
  const change: T[] = [];
  for (const x of next) {
    after.add(x.id);
    const was = before.get(x.id);
    if (!was) add.push(x);
    else if (was !== x && !shallowEqual(was, x)) change.push(x);
  }
  const remove = prev.filter((x) => !after.has(x.id)).map((x) => x.id);
  // Applying gives the stored order with new records at the end; anything else carries the full
  // order (a reorder, or a record inserted ahead of existing ones).
  const common = next.filter((x) => before.has(x.id)).map((x) => x.id);
  const prevCommon = prev.filter((x) => after.has(x.id)).map((x) => x.id);
  const reordered = common.some((id, i) => id !== prevCommon[i]);
  const firstNew = next.findIndex((x) => !before.has(x.id));
  const insertedAhead = firstNew >= 0 && next.slice(firstNew).some((x) => before.has(x.id));
  if (!add.length && !change.length && !remove.length && !reordered) return undefined;
  return { add, change, remove, ...(reordered || insertedAhead ? { order: next.map((x) => x.id) } : {}) };
}

function applyColl<T extends Rec>(list: T[], d: CollDelta<T> & { upsert?: T[] }): T[] {
  const gone = new Set(d.remove ?? []);
  const edits = new Map((d.change ?? []).map((x) => [x.id, x]));
  // `upsert` is the first journal format (add or replace), still readable if one was left behind.
  const adds = new Map([...(d.add ?? []), ...(d.upsert ?? [])].map((x) => [x.id, x]));
  const out: T[] = [];
  for (const x of list) {
    if (gone.has(x.id)) continue;
    // A record added twice (the same change applied again) keeps one copy, the newer one.
    const u = adds.get(x.id) ?? edits.get(x.id);
    out.push(u ?? x);
    adds.delete(x.id);
  }
  out.push(...adds.values());
  const order = d.order;
  if (!order) return out;
  const rank = new Map(order.map((id, i) => [id, i]));
  // Records only the stored side has keep their place after the ordered ones.
  return out
    .map((x, i) => ({ x, k: rank.get(x.id) ?? order.length + i }))
    .sort((a, b) => a.k - b.k)
    .map((r) => r.x);
}

function diffEvents(prev: LibEvent[], next: LibEvent[]): LibraryDelta["events"] {
  if (prev === next) return undefined;
  const prefix = prev.length <= next.length && prev.every((e, i) => next[i] === e);
  if (prefix) return next.length > prev.length ? { append: next.slice(prev.length) } : undefined;
  return { all: next };
}

const eventKey = (e: LibEvent) => `${e.t}|${e.name}|${e.props ? JSON.stringify(e.props) : ""}`;

function applyEvents(list: LibEvent[], d: NonNullable<LibraryDelta["events"]>): LibEvent[] {
  if ("append" in d) {
    // A journal entry is deleted in the transaction that folds it, so this is a backstop: the same
    // events applied twice are added once. (Identical events in the same millisecond collapse.)
    const recent = new Set(list.slice(-Math.max(200, d.append.length * 2)).map(eventKey));
    const fresh = d.append.filter((e) => !recent.has(eventKey(e)));
    return fresh.length ? [...list, ...fresh] : list;
  }
  // Keep events another writer added that the replacing list does not have.
  const keys = new Set(d.all.map(eventKey));
  const extra = list.filter((e) => !keys.has(eventKey(e)));
  return extra.length ? [...d.all, ...extra].sort((a, b) => a.t.localeCompare(b.t)) : d.all;
}

function diffMap<V>(prev?: Record<string, V>, next?: Record<string, V>): { upsert: Record<string, V>; remove: string[] } | undefined {
  if (prev === next) return undefined;
  const a = prev ?? {};
  const b = next ?? {};
  const upsert: Record<string, V> = {};
  for (const [k, v] of Object.entries(b)) if (a[k] !== v) upsert[k] = v;
  const remove = Object.keys(a).filter((k) => !(k in b));
  if (!Object.keys(upsert).length && !remove.length) return undefined;
  return { upsert, remove };
}

function applyMap<V>(map: Record<string, V> | undefined, d: { upsert?: Record<string, V>; remove?: string[] }): Record<string, V> {
  const out = { ...(map ?? {}), ...(d.upsert ?? {}) };
  for (const k of d.remove ?? []) delete out[k];
  return out;
}

function restrictMap<V>(d: { upsert?: Record<string, V>; remove?: string[] }, keep: (k: string) => boolean): { upsert: Record<string, V>; remove: string[] } | undefined {
  const upsert = Object.fromEntries(Object.entries(d.upsert ?? {}).filter(([k]) => keep(k)));
  const remove = (d.remove ?? []).filter(keep);
  return Object.keys(upsert).length || remove.length ? { upsert, remove } : undefined;
}

const webKey = (field: string, key: string) => `${field}\u0000${key}`;

/** What changed from `prev` to `next`, by record. Unchanged records keep their object identity. */
export function diffLibrary(prev: Library, next: Library): LibraryDelta | null {
  if (prev === next) return null;
  const d: LibraryDelta = {};
  if (!sameValue(prev.profile, next.profile)) d.profile = next.profile;
  if (!sameValue(prev.stats, next.stats)) d.stats = next.stats;
  for (const k of COLLECTIONS) {
    const c = diffColl<Rec>(prev[k] as Rec[], next[k] as Rec[]);
    if (c) (d as Record<CollKey, CollDelta<Rec>>)[k] = c;
  }
  const ev = diffEvents(prev.events, next.events);
  if (ev) d.events = ev;
  const im = diffMap<WebImport>(prev.webStudy?.imports, next.webStudy?.imports);
  if (im) d.imports = im;
  for (const k of WEB_MAPS) {
    const m = diffMap<unknown>(prev.webStudy?.[k], next.webStudy?.[k]);
    if (m) (d.web ??= {})[k] = m;
  }
  return Object.keys(d).length ? d : null;
}

/** Apply a change on top of a (possibly newer) stored library. */
export function applyDelta(lib: Library, d: LibraryDelta): Library {
  const out: Library = { ...lib };
  if (d.profile) out.profile = d.profile;
  if (d.stats) out.stats = d.stats;
  for (const k of COLLECTIONS) {
    const c = d[k] as CollDelta<Rec> | undefined;
    if (c) (out as unknown as Record<CollKey, Rec[]>)[k] = applyColl(lib[k] as Rec[], c);
  }
  if (d.events) out.events = applyEvents(lib.events, d.events);
  if (d.imports) out.webStudy = { schema: 1, ...(out.webStudy ?? {}), imports: applyMap(lib.webStudy?.imports, d.imports) };
  for (const k of WEB_MAPS) {
    const m = d.web?.[k];
    if (m) out.webStudy = { schema: 1, ...(out.webStudy ?? {}), [k]: applyMap(lib.webStudy?.[k] as Record<string, unknown> | undefined, m) };
  }
  return out;
}

/** The records a set of changes touches. */
export type Touched = { profile: boolean; stats: boolean; ids: Record<CollKey, Set<string>>; imports: Set<string>; web: Set<string> };

export function touchedBy(ds: LibraryDelta[]): Touched {
  const t: Touched = { profile: false, stats: false, ids: { projects: new Set(), pages: new Set(), lessons: new Set(), cards: new Set() }, imports: new Set(), web: new Set() };
  for (const d of ds) {
    if (d.profile) t.profile = true;
    if (d.stats) t.stats = true;
    for (const k of COLLECTIONS) {
      const c = d[k] as (CollDelta<Rec> & { upsert?: Rec[] }) | undefined;
      if (!c) continue;
      for (const x of [...(c.add ?? []), ...(c.change ?? []), ...(c.upsert ?? [])]) t.ids[k].add(x.id);
      for (const id of c.remove ?? []) t.ids[k].add(id);
    }
    if (d.imports) {
      for (const h of Object.keys(d.imports.upsert ?? {})) t.imports.add(h);
      for (const h of d.imports.remove ?? []) t.imports.add(h);
    }
    for (const k of WEB_MAPS) {
      const m = d.web?.[k];
      if (!m) continue;
      for (const key of [...Object.keys(m.upsert ?? {}), ...(m.remove ?? [])]) t.web.add(webKey(k, key));
    }
  }
  return t;
}

/** Only the parts of a change that touch the given records (no events, no reorders). */
export function restrictDelta(d: LibraryDelta, t: Touched): LibraryDelta | null {
  const out: LibraryDelta = {};
  if (d.profile && t.profile) out.profile = d.profile;
  if (d.stats && t.stats) out.stats = d.stats;
  for (const k of COLLECTIONS) {
    const c = d[k] as (CollDelta<Rec> & { upsert?: Rec[] }) | undefined;
    if (!c) continue;
    const keep = (x: Rec) => t.ids[k].has(x.id);
    const r: CollDelta<Rec> = { add: [...(c.add ?? []), ...(c.upsert ?? [])].filter(keep), change: (c.change ?? []).filter(keep), remove: (c.remove ?? []).filter((id) => t.ids[k].has(id)) };
    if (r.add.length || r.change.length || r.remove.length) (out as Record<CollKey, CollDelta<Rec>>)[k] = r;
  }
  if (d.imports) {
    const im = restrictMap(d.imports, (h) => t.imports.has(h));
    if (im) out.imports = im;
  }
  for (const k of WEB_MAPS) {
    const m = d.web?.[k];
    const r = m && restrictMap(m, (key) => t.web.has(webKey(k, key)));
    if (r) (out.web ??= {})[k] = r;
  }
  return Object.keys(out).length ? out : null;
}

