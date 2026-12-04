// Record-level library changes (spec 21). The web app writes what changed on top of what is
// stored, so a second tab (or an import finishing in the background) never overwrites another
// writer's pages, sets, lessons or cards with a stale copy.
import { keepLongest } from "./streak";
import { keptFrom, xpGains } from "./xp";
import { WEB_MAPS, type Card, type Exposure, type LibEvent, type Lesson, type Library, type Page, type Project, type WebImport, type WebMapKey, type XPGain } from "./types";

type Rec = { id: string };
/**
 * `add`: records that are new. `change`: the fields an edit changed, by record id, applied only while
 * the record still exists (an edit made on a stale copy never brings back a record another tab
 * deleted), and only those fields, so it never puts back another writer's older value of a field it
 * did not touch (a page another tab filed stays filed when this tab renames it); `patch` marks this
 * form. `unset`: fields the
 * edit cleared, by record id. `order`: the full order, when it is not "stored order, then new records
 * at the end". Entries written before field-level edits carry whole records in `change`, and still apply.
 */
export type CollDelta<T extends Rec> = {
  add: T[];
  change: (Partial<T> & Rec)[];
  remove: string[];
  /** `change` holds only changed fields. Without it (entries written before), each is a whole record. */
  patch?: true;
  unset?: Record<string, string[]>;
  order?: string[];
};

/** A record's own entry in a map keyed by record id ("constructor" is an id like any other). */
const own = <V>(m: Record<string, V> | undefined, id: string): V | undefined => (m && Object.prototype.hasOwnProperty.call(m, id) ? m[id] : undefined);
/** Sets an own entry, even for the key "__proto__". */
const put = <V>(m: Record<string, V>, k: string, v: V) => Object.defineProperty(m, k, { value: v, enumerable: true, writable: true, configurable: true });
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
  const change: (Partial<T> & Rec)[] = [];
  const unset: Record<string, string[]> = {};
  for (const x of next) {
    after.add(x.id);
    const was = before.get(x.id);
    if (!was) add.push(x);
    else if (was !== x && !shallowEqual(was, x)) {
      const edit = editOf(was, x);
      if (!edit) continue;
      change.push(edit.set);
      if (edit.unset.length) put(unset, x.id, edit.unset);
    }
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
  return {
    add,
    change,
    remove,
    ...(change.length ? { patch: true as const } : {}),
    ...(Object.keys(unset).length ? { unset } : {}),
    ...(reordered || insertedAhead ? { order: next.map((x) => x.id) } : {}),
  };
}

/** The fields that differ between two versions of a record: values set, and fields cleared. */
function editOf<T extends Rec>(was: T, x: T): { set: Partial<T> & Rec; unset: string[] } | null {
  const a = was as Record<string, unknown>;
  const b = x as Record<string, unknown>;
  const set: Record<string, unknown> = { id: x.id };
  const unset: string[] = [];
  let n = 0;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === "id" || a[k] === b[k]) continue;
    if (b[k] === undefined) {
      if (a[k] !== undefined) unset.push(k);
      continue;
    }
    if (typeof b[k] === "object" && b[k] !== null && sameValue(a[k], b[k])) continue;
    set[k] = b[k];
    n++;
  }
  return n || unset.length ? { set: set as Partial<T> & Rec, unset } : null;
}

/** An edit on top of the stored record: its fields replace those, its cleared fields go. */
function applyEdit<T extends Rec>(x: T, edit: Partial<T> & Rec, unset: string[] = []): T {
  const out = { ...x, ...edit } as Record<string, unknown>;
  for (const k of unset) delete out[k];
  return out as T;
}

function applyColl<T extends Rec>(list: T[], d: CollDelta<T> & { upsert?: T[] }): T[] {
  const gone = new Set(d.remove ?? []);
  const edits = new Map((d.change ?? []).map((x) => [x.id, x]));
  const unset = d.unset;
  // `upsert` is the first journal format (add or replace), still readable if one was left behind.
  const adds = new Map([...(d.add ?? []), ...(d.upsert ?? [])].map((x) => [x.id, x]));
  const out: T[] = [];
  for (const x of list) {
    if (gone.has(x.id)) continue;
    // A record added twice (the same change applied again) keeps one copy, the newer one.
    const added = adds.get(x.id);
    const edit = edits.get(x.id);
    // An edit replaces only its fields; an entry from before field-level edits replaces the whole record.
    out.push(added ?? (edit ? (d.patch ? applyEdit(x, edit, own(unset, x.id)) : (edit as T)) : x));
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
  for (const [k, v] of Object.entries(b)) if (own(a, k) !== v || !Object.prototype.hasOwnProperty.call(a, k)) put(upsert, k, v);
  const remove = Object.keys(a).filter((k) => !Object.prototype.hasOwnProperty.call(b, k));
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

/** The incoming first exposures, minus any card that already has an earlier (or equal) one stored. */
function earlierExposures(stored: Record<string, Exposure> | undefined, incoming: Record<string, Exposure> | undefined): Record<string, Exposure> | undefined {
  if (!incoming || !stored) return incoming;
  const out: Record<string, Exposure> = {};
  for (const [id, e] of Object.entries(incoming)) {
    const had = own(stored, id);
    if (!had || Date.parse(e.at) < Date.parse(had.at)) put(out, id, e);
  }
  return out;
}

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

/**
 * Stats as a change leaves them, on top of stats another tab may have moved since (spec 27). Every XP
 * gain the change's stats hold that the stored stats have not counted (its own, or one of its tab's
 * earlier changes whose write failed) is added to what is stored, once: two tabs finishing drills at
 * once both keep their XP, and a change written again, or overtaken by a later one, never counts a gain
 * twice. A gain older than the 30 kept dates was counted and let go. XP and each day's XP never go below
 * what the change leaves (a backup merged in) plus the gains stored that the change has not seen (a drill
 * another tab finished while this one restored a backup), every study day is kept, and the streak fields
 * come from whichever has the later active day.
 */
export function combineStats(stored: Library["stats"], next: Library["stats"]): Library["stats"] {
  const counted = xpGains(stored.recentXP);
  const carried = xpGains(next.recentXP);
  const from = keptFrom([...counted, ...carried]);
  const seen = new Set(counted.map((g) => g.id));
  const fresh: XPGain[] = [];
  for (const g of carried) {
    if (g.day < from || seen.has(g.id)) continue;
    seen.add(g.id);
    fresh.push(g);
  }
  // Gains stored that the change has not seen: they are in neither its total nor its days.
  const carriedIds = new Set(carried.map((g) => g.id));
  const unseen = counted.filter((g) => g.day >= from && !carriedIds.has(g.id));
  const sum = (gains: XPGain[], day?: string) => gains.reduce((n, g) => n + (day === undefined || g.day === day ? g.xp : 0), 0);
  const dayXP: Record<string, number> = {};
  for (const [d, x] of Object.entries(stored.dayXP ?? {})) if (typeof x === "number") put(dayXP, d, x + sum(fresh, d));
  for (const [d, x] of Object.entries(next.dayXP ?? {})) if (typeof x === "number") put(dayXP, d, Math.max(own(dayXP, d) ?? 0, x + sum(unseen, d)));
  const newer = (next.lastActiveDay ?? "") >= (stored.lastActiveDay ?? "") ? next : stored;
  const recentXP = [...counted, ...fresh].filter((g) => g.day >= from);
  const out: Library["stats"] = {
    ...next,
    xp: Math.max(stored.xp + sum(fresh), next.xp + sum(unseen)),
    longestStreak: Math.max(stored.longestStreak, next.longestStreak),
    streak: newer.streak,
    freezes: newer.freezes,
    ...(newer.lastActiveDay ? { lastActiveDay: newer.lastActiveDay } : {}),
    dayXP,
    recentXP,
  };
  if (!recentXP.length) delete out.recentXP;
  return out;
}

/** Apply a change on top of a (possibly newer) stored library. */
export function applyDelta(lib: Library, d: LibraryDelta): Library {
  const out: Library = { ...lib };
  if (d.profile) out.profile = d.profile;
  if (d.stats) out.stats = combineStats(lib.stats, d.stats);
  for (const k of COLLECTIONS) {
    const c = d[k] as CollDelta<Rec> | undefined;
    if (c) (out as unknown as Record<CollKey, Rec[]>)[k] = applyColl(lib[k] as Rec[], c);
  }
  if (d.events) out.events = applyEvents(lib.events, d.events);
  if (d.imports) out.webStudy = { schema: 1, ...(out.webStudy ?? {}), imports: applyMap(lib.webStudy?.imports, d.imports) };
  for (const k of WEB_MAPS) {
    const m = d.web?.[k];
    if (!m) continue;
    const stored = lib.webStudy?.[k] as Record<string, unknown> | undefined;
    // A first exposure is kept once stored: another tab's later "first" one does not replace it (spec 26).
    const change = k === "exposures" ? { ...m, upsert: earlierExposures(stored as Record<string, Exposure> | undefined, m.upsert as Record<string, Exposure> | undefined) } : m;
    out.webStudy = { schema: 1, ...(out.webStudy ?? {}), [k]: applyMap(stored, change) };
  }
  // Study days from two tabs can make a longer streak together than either saw: it is kept too (spec 27).
  return d.stats || d.web?.streakDays ? keepLongest(out) : out;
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
      for (const id of [...(c.remove ?? []), ...Object.keys(c.unset ?? {})]) t.ids[k].add(id);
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
    const unset = Object.fromEntries(Object.entries(c.unset ?? {}).filter(([id]) => t.ids[k].has(id)));
    const r: CollDelta<Rec> = {
      add: [...(c.add ?? []), ...(c.upsert ?? [])].filter(keep),
      change: (c.change ?? []).filter(keep),
      remove: (c.remove ?? []).filter((id) => t.ids[k].has(id)),
      ...(c.patch ? { patch: true as const } : {}),
      ...(Object.keys(unset).length ? { unset } : {}),
    };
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

