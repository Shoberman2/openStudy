// The account database for tests of the server: the few Supabase calls it makes, answered by lists in
// memory, or by a real Postgres with the real migrations. The same tests pass on both, which is what
// shows that the lists here behave like the SQL.
//
// For Postgres, put PGlite (not one of this project's packages) in a folder outside the project:
//   npm install --prefix /tmp/pglite @electric-sql/pglite
//   OPENSTUDY_PGLITE=/tmp/pglite/node_modules/@electric-sql/pglite/dist/index.js npx vitest run src/lib/server src/app
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export type Row = Record<string, unknown>;
/** `order`: columns, the later ones for ties, with " desc" for the last first. */
type Query = { kind: "select" | "update" | "upsert" | "delete"; table: string; columns: string; where: [string, unknown][]; order: string[]; range?: [number, number]; values: Row };
type Backend = {
  run(q: Query): Promise<Row[]>;
  call(fn: string, args: Row): Promise<unknown>;
  add(table: string, row: Row): Promise<void>;
  /** Deletes an account, and with it all that hangs on it. */
  dropUser(id: string): Promise<void>;
  clear(): Promise<void>;
};

// ---- In memory ----

const DAY = 86_400_000;
const ms = (t: unknown) => new Date(t as string).getTime();
const DEFAULTS: Record<string, () => Row> = {
  study_inbox: () => ({ id: randomUUID(), created_at: new Date().toISOString() }),
  remember_inbox: () => ({ id: randomUUID(), source: null, created_at: new Date().toISOString() }),
  remember_forgotten: () => ({ by: "assistant", saved_at: new Date().toISOString(), forgotten_at: new Date().toISOString() }),
  remember_keys: () => ({ created_at: new Date().toISOString(), last_used_at: null, can_study: false }),
  library_backups: () => ({ pages: 0, version: 1, saved_at: new Date().toISOString() }),
  oauth_clients: () => ({ created_at: new Date().toISOString(), used_at: null }),
  oauth_grants: () => ({ id: randomUUID(), created_at: new Date().toISOString(), last_used_at: null, revoked_at: null }),
  oauth_codes: () => ({ used_at: null }),
  oauth_tokens: () => ({ used_at: null }),
};

/** As a jsonb column keeps it: the keys in an order of its own, not the one they came in. */
const jsonb = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(jsonb) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)).map(([k, x]) => [k, jsonb(x)])) : v;

function memory(): Backend {
  const tables = new Map<string, Row[]>();
  const t = (name: string): Row[] => tables.get(name) ?? (tables.set(name, []), tables.get(name)!);
  const add = (name: string, row: Row): Row => {
    const full = { ...DEFAULTS[name]?.(), ...row, ...(row.body ? { body: jsonb(row.body) } : {}) };
    t(name).push(full);
    return full;
  };
  const drop = (name: string, gone: (r: Row) => boolean) => void tables.set(name, t(name).filter((r) => !gone(r)));
  const same = (q: unknown) => String(q).replace(/\?+$/, "").toLowerCase();

  // What the SQL functions do, in the same order.
  const sweep = (now: unknown) => {
    drop("oauth_codes", (c) => ms(c.expires_at) < ms(now) - DAY);
    drop("oauth_tokens", (k) => ms(k.expires_at) < ms(now));
    drop("oauth_clients", (c) => !c.used_at && ms(c.created_at) < ms(now) - DAY);
    drop("oauth_grants", (g) => ms(g.created_at) < ms(now) - DAY && ![...t("oauth_tokens"), ...t("oauth_codes")].some((x) => x.grant_id === g.id));
  };
  const withGrant = (row: Row | undefined): Row | null => {
    const g = row && t("oauth_grants").find((x) => x.id === row.grant_id);
    return g ? { ...row, user_id: g.user_id, client_id: g.client_id, grant_scopes: g.scopes, revoked_at: g.revoked_at, last_used_at: g.last_used_at } : null;
  };
  const pair = (from: Row, a: Row, accessScopes: unknown) => {
    add("oauth_tokens", { token_hash: a.p_access, grant_id: from.grant_id, kind: "access", scopes: accessScopes, resource: from.resource, expires_at: a.p_access_expires });
    add("oauth_tokens", { token_hash: a.p_refresh, grant_id: from.grant_id, kind: "refresh", scopes: from.scopes, resource: from.resource, expires_at: a.p_refresh_expires });
    return true;
  };
  const functions: Record<string, (a: Row) => unknown> = {
    study_save(a) {
      if (Buffer.byteLength(JSON.stringify(a.p_body)) > 204800) return { error: "too_large" };
      const mine = t("study_inbox").filter((r) => r.user_id === a.p_user).sort((x, y) => ms(x.created_at) - ms(y.created_at));
      const about = (r: Row, key: string) => (r.body as Row)[key] === (a.p_body as Row)[key];
      const unread = mine.filter((r) => r.kind === a.p_kind && (a.p_seen === null || ms(r.created_at) > ms(a.p_seen)));
      const lately = (key: string) => mine.filter((r) => r.kind === a.p_kind && (r.body as Row)[key] !== undefined && about(r, key) && ms(r.created_at) > Date.now() - 600_000).at(-1);
      const before = a.p_kind === "answer" ? lately("cardId") : a.p_kind === "more" ? lately("sent") : unread.find((r) => isDeepStrictEqual(r.body, a.p_body));
      if (before && (a.p_kind === "more" || isDeepStrictEqual(before.body, a.p_body))) return { id: before.id, created_at: before.created_at };
      if (mine.filter((r) => ms(r.created_at) > Date.now() - DAY).length >= Number(a.p_daily_max)) return { error: "daily_max" };
      if (a.p_kind === "lessons" && unread.some((r) => about(r, "setId"))) return { error: "newer" };
      const at = new Date(Math.max(Date.now(), ...mine.map((r) => ms(r.created_at) + 1))).toISOString();
      const row = add("study_inbox", { user_id: a.p_user, kind: a.p_kind, body: a.p_body, created_at: at });
      return { id: row.id, created_at: at };
    },
    remember_save(a) {
      const mine = t("remember_inbox").filter((r) => r.user_id === a.p_user);
      if (mine.length + t("remember_forgotten").filter((r) => r.user_id === a.p_user).length >= Number(a.p_daily_max)) return "daily_max";
      if (mine.some((r) => same(r.question) === same(a.p_question))) return "already_saved";
      add("remember_inbox", { user_id: a.p_user, question: a.p_question, answer: a.p_answer, source: a.p_source });
      return "saved";
    },
    remember_forget_question(a) {
      const gone = t("remember_inbox").filter((r) => r.user_id === a.p_user && same(r.question) === same(a.p_question));
      drop("remember_inbox", (r) => gone.includes(r));
      gone.forEach((r) => add("remember_forgotten", { user_id: a.p_user, row_id: r.id, saved_at: r.created_at }));
      return gone.length;
    },
    oauth_register(a) {
      sweep(a.p_now);
      if (t("oauth_clients").filter((c) => !c.used_at && ms(c.created_at) > ms(a.p_now) - DAY / 24).length >= Number(a.p_hour_max)) return false;
      add("oauth_clients", { client_id: a.p_client, name: a.p_name, redirect_uris: a.p_redirects, created_at: a.p_now });
      return true;
    },
    oauth_allow(a) {
      sweep(a.p_now);
      const live = t("oauth_grants").find((g) => g.user_id === a.p_user && g.client_id === a.p_client && !g.revoked_at) ?? add("oauth_grants", { user_id: a.p_user, client_id: a.p_client });
      Object.assign(live, { name: a.p_name, scopes: a.p_scopes, created_at: a.p_now });
      add("oauth_codes", { code_hash: a.p_code_hash, grant_id: live.id, redirect_uri: a.p_redirect, challenge: a.p_challenge, scopes: a.p_scopes, resource: a.p_resource, expires_at: a.p_expires });
      t("oauth_clients").filter((c) => c.client_id === a.p_client).forEach((c) => Object.assign(c, { used_at: a.p_now }));
      return live.id;
    },
    oauth_code: (a) => withGrant(t("oauth_codes").find((c) => c.code_hash === a.p_hash)),
    oauth_token: (a) => withGrant(t("oauth_tokens").find((k) => k.token_hash === a.p_hash)),
    oauth_exchange(a) {
      const code = t("oauth_codes").find((c) => c.code_hash === a.p_code_hash && !c.used_at);
      if (!code) return false;
      code.used_at = a.p_now;
      return pair(code, a, code.scopes);
    },
    oauth_rotate(a) {
      const was = t("oauth_tokens").find((k) => k.token_hash === a.p_old && k.kind === "refresh");
      if (!was) return false;
      was.used_at ??= a.p_now;
      return pair(was, a, a.p_access_scopes);
    },
    oauth_connected: (a) =>
      t("oauth_grants")
        .filter((g) => g.user_id === a.p_user && !g.revoked_at && t("oauth_tokens").some((k) => k.grant_id === g.id && !k.used_at && ms(k.expires_at) > ms(a.p_now)))
        .sort((x, y) => ms(y.created_at) - ms(x.created_at))
        .map(({ id, name, scopes, created_at, last_used_at }) => ({ id, name, scopes, created_at, last_used_at })),
  };

  return {
    run: async (q) => {
      const found = t(q.table).filter((r) => q.where.every(([k, v]) => (r[k] ?? null) === v));
      if (q.kind === "update") found.forEach((r) => Object.assign(r, q.values));
      if (q.kind === "delete") drop(q.table, (r) => found.includes(r));
      if (q.kind === "upsert") {
        const old = t(q.table).find((r) => r.user_id === q.values.user_id);
        return [old ? Object.assign(old, q.values) : add(q.table, q.values)];
      }
      const by = q.order.map((o) => [o.split(" ")[0], o.endsWith(" desc") ? -1 : 1] as const);
      const sorted = [...found].sort((a, b) => by.reduce((n, [k, up]) => n || (String(a[k]) < String(b[k]) ? -up : String(a[k]) > String(b[k]) ? up : 0), 0));
      return structuredClone(q.range ? sorted.slice(q.range[0], q.range[1] + 1) : sorted);
    },
    call: async (fn, args) => {
      if (!functions[fn]) throw new Error(`no function ${fn}`);
      return structuredClone(functions[fn](structuredClone(args)));
    },
    add: async (table, row) => void add(table, structuredClone(row)),
    dropUser: async (id) => {
      for (const name of tables.keys()) drop(name, (r) => r.user_id === id);
      for (const name of ["oauth_codes", "oauth_tokens"]) drop(name, (r) => !t("oauth_grants").some((g) => g.id === r.grant_id));
    },
    clear: async () => tables.clear(),
  };
}

// ---- On Postgres ----

export type Pglite = {
  query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }>;
  exec(sql: string): Promise<unknown>;
  transaction<T>(run: (tx: Omit<Pglite, "transaction">) => Promise<T>): Promise<T>;
};

/** What Supabase has before any migration runs: the roles, the accounts and who is signed in. */
const SUPABASE = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated, service_role;
  set timezone to 'UTC';
`;
/** What a project made before 2026 also has: everything new in public is open to the Data API's roles. */
export const OPEN_BY_DEFAULT = `
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

const MIGRATIONS = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));
/** Every migration, in the order they are applied. */
export const migrations = () => readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort().map((name) => ({ name, sql: readFileSync(MIGRATIONS + name, "utf8") }));

export async function startPostgres(path: string, extra = ""): Promise<Pglite> {
  const { PGlite } = (await import(/* @vite-ignore */ path)) as { PGlite: new () => Pglite };
  const db = new PGlite();
  await db.exec(SUPABASE + extra);
  for (const m of migrations()) await db.exec(m.sql);
  return db;
}

const TABLES = ["library_backups", "library_backup_history", "remember_inbox", "remember_forgotten", "remember_keys", "study_inbox", "oauth_clients", "oauth_grants", "oauth_codes", "oauth_tokens"];

function onPostgres(db: Pglite): Backend {
  // As the Data API does it: in the server's role, with the answer made into JSON by Postgres.
  const asServer = (sql: string, params: unknown[]) =>
    db.transaction(async (tx) => {
      await tx.exec("set local role service_role");
      return (await tx.query(sql, params)).rows[0].answer;
    });
  return {
    run: async (q) => {
      const params: unknown[] = [];
      const p = (v: unknown) => `$${params.push(v)}`;
      const where = () => (q.where.length ? ` where ${q.where.map(([k, v]) => (v === null ? `${k} is null` : `${k} = ${p(v)}`)).join(" and ")}` : "");
      const names = Object.keys(q.values);
      const table = `public.${q.table}`;
      const body = {
        select: () => `select ${q.columns} from ${table}${where()}${q.order.length ? ` order by ${q.order.join(", ")}` : ""}${q.range ? ` limit ${q.range[1] - q.range[0] + 1} offset ${q.range[0]}` : ""}`,
        update: () => `update ${table} set ${names.map((k) => `${k} = ${p(q.values[k])}`).join(", ")}${where()} returning ${q.columns}`,
        upsert: () => `insert into ${table} (${names.join(", ")}) values (${names.map((k) => p(q.values[k])).join(", ")}) on conflict (user_id) do update set ${names.map((k) => `${k} = excluded.${k}`).join(", ")} returning ${q.columns}`,
        delete: () => `delete from ${table}${where()} returning ${q.columns}`,
      }[q.kind]();
      return (await asServer(`with found as (${body}) select coalesce(json_agg(found), '[]') as answer from found`, params)) as Row[];
    },
    call: (fn, args) => asServer(`select to_jsonb(public.${fn}(${Object.keys(args).map((k, i) => `${k} => $${i + 1}`).join(", ")})) as answer`, Object.values(args)),
    add: async (table, row) => {
      if (row.user_id) await db.query("insert into auth.users (id) values ($1) on conflict do nothing", [row.user_id]);
      const names = Object.keys(row);
      await db.query(`insert into public.${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(row));
    },
    dropUser: async (id) => void (await db.query("delete from auth.users where id = $1", [id])),
    clear: async () => void (await db.exec(`truncate ${TABLES.map((n) => `public.${n}`).join(", ")}, auth.users cascade`)),
  };
}

// ---- What a test uses ----

const path = process.env.OPENSTUDY_PGLITE;
const pg = path ? await startPostgres(path) : null;
const backend = pg ? onPostgres(pg) : memory();

const state = { on: true, down: false, lost: false };
/** The tables and functions asked for since the last reset, in order. */
const calls: string[] = [];
type Answer = { data: unknown; error: { message: string; code?: string } | null };
/** A call's answer the way Supabase gives it: an error is returned, not thrown. */
const answer = async (run: () => Promise<unknown>): Promise<Answer> => {
  if (state.down) return { data: null, error: { message: "fetch failed" } };
  try {
    return { data: await run(), error: null };
  } catch (e) {
    return { data: null, error: e as Error };
  }
};

function from(table: string) {
  const q: Query = { kind: "select", table, columns: "*", where: [], order: [], values: {} };
  const run = () => (calls.push(q.table), answer(() => backend.run(q)));
  const query = {
    select: (columns: string) => ((q.columns = columns), query),
    update: (values: Row) => (Object.assign(q, { kind: "update", values }), query),
    upsert: (values: Row) => (Object.assign(q, { kind: "upsert", values }), query),
    delete: () => (Object.assign(q, { kind: "delete" }), query),
    eq: (column: string, value: unknown) => (q.where.push([column, value]), query),
    is: (column: string, value: null) => (q.where.push([column, value]), query),
    order: (column: string, by?: { ascending: boolean }) => (q.order.push(by?.ascending === false ? `${column} desc` : column), query),
    range: (start: number, end: number) => ((q.range = [start, end]), query),
    limit: (n: number) => ((q.range = [0, n - 1]), query),
    maybeSingle: async () => {
      const r = await run();
      return { ...r, data: (r.data as Row[] | null)?.[0] ?? null };
    },
    then: <T>(done: (a: Answer) => T, failed?: (e: unknown) => T) => run().then(done, failed),
  };
  return query;
}

export const ALICE = "a11ce000-0000-4000-8000-000000000001";
export const BOB = "b0b00000-0000-4000-8000-000000000002";

export const db = {
  /** Whether the site has accounts, whether the account server is out of reach, and whether the next function runs with its answer lost on the way. */
  state,
  calls,
  rows: (table: string, order = "") => backend.run({ kind: "select", table, columns: "*", where: [], order: order ? [order] : [], values: {} }),
  add: (table: string, row: Row) => backend.add(table, row),
  dropUser: (id: string) => backend.dropUser(id),
  /** The access token of an assistant this account connected by signing in, for one of the MCP's addresses. */
  connect: async (user: string, scopes: string[], resource: string): Promise<string> => {
    const id = randomUUID();
    const token = `osa_${(randomUUID() + randomUUID()).replace(/-/g, "").slice(0, 43)}`;
    await backend.add("oauth_grants", { id, user_id: user, client_id: `https://assistant.test/${id}`, name: "Assistant", scopes });
    await backend.add("oauth_tokens", { token_hash: createHash("sha256").update(token).digest("hex"), grant_id: id, kind: "access", scopes, resource, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    return token;
  },
  /** An empty database with two accounts. */
  reset: async () => {
    Object.assign(state, { on: true, down: false, lost: false });
    calls.length = 0;
    await backend.clear();
    if (pg) await pg.query("insert into auth.users (id) values ($1), ($2)", [ALICE, BOB]);
  },
};

/** Stands in for `lib/server/billing`: a session is "session-" and the account's id. */
export const billing = {
  billingEnabled: () => state.on,
  accountsOn: async () => state.on,
  billingOff: () => Response.json({ error: "billing_off" }, { status: 503 }),
  unauthorized: () => Response.json({ error: "unauthorized" }, { status: 401 }),
  adminClient: () => ({
    from,
    rpc: (fn: string, args: Row) =>
      answer(async () => {
        calls.push(fn);
        const data = await backend.call(fn, args);
        if (!state.lost) return data;
        state.lost = false;
        throw new Error("fetch failed");
      }),
  }),
  userFromRequest: async (req: Request) => {
    const id = /^Bearer session-(.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    return id ? { id } : null;
  },
};
