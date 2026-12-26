// The migration of spec 54 on a real Postgres: what only the database can promise. It runs when
// OPENSTUDY_PGLITE names PGlite (see src/test/database.ts), and is skipped without it.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ALICE, BOB, migrations, OPEN_BY_DEFAULT, startPostgres, type Pglite, type Row } from "@/test/database";

const path = process.env.OPENSTUDY_PGLITE;
const hash = (c: string) => c.repeat(64);
const NOW = "2026-12-26T10:00:00Z";
const at = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe.runIf(path).each([
  ["a new project", ""],
  ["a project that opens new tables to the Data API by itself", OPEN_BY_DEFAULT],
])("the study migration on %s", (_name, extra) => {
  let db: Pglite;
  beforeAll(async () => {
    db = await startPostgres(path!, extra);
  }, 120_000);
  beforeEach(async () => {
    await db.exec("truncate auth.users, public.oauth_clients cascade");
    await db.query("insert into auth.users (id) values ($1), ($2)", [ALICE, BOB]);
  });

  /** Runs a statement as one of the Data API's roles, signed in as somebody or not. */
  const as = (role: "anon" | "authenticated" | "service_role", sql: string, params: unknown[] = [], user = "") =>
    db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
      await tx.exec(`set local role ${role}`);
      return (await tx.query(sql, params)).rows;
    });
  const server = async (sql: string, params: unknown[] = []) => (await as("service_role", `select ${sql} as r`, params))[0].r;
  /** `seen`: the time of the newest row the server had read, null when there was none. */
  const save = (user: string, kind = "links", body: unknown = { links: [] }, max = 300, seen: unknown = null) => server("public.study_save($1, $2, $3, $4, $5)", [user, kind, body, max, seen]) as Promise<Row>;
  const count = async (table: string) => Number((await db.query(`select count(*) as n from public.${table}`)).rows[0].n);
  const allow = (user: string, code: string, { client = "https://assistant.test/id.json", scopes = ["facts", "study"], now = NOW } = {}) =>
    server("public.oauth_allow($1, $2, 'Assistant', $3, $4, 'https://assistant.test/back', 'challenge', 'https://openstudy.test/mcp', $5, $6)", [user, client, scopes, hash(code), at(now, 60_000), now]) as Promise<string>;
  const exchange = (code: string, access: string, refresh: string, now = NOW) =>
    server("public.oauth_exchange($1, $2, $3, $4, $5, $6)", [hash(code), hash(access), at(now, HOUR), hash(refresh), at(now, 90 * DAY), now]);
  const rotate = (old: string, access: string, refresh: string, now = NOW) =>
    server("public.oauth_rotate($1, $2, $3, $4, $5, $6, $7)", [hash(old), hash(access), ["facts"], at(now, HOUR), hash(refresh), at(now, 90 * DAY), now]);
  const token = (t: string) => server("public.oauth_token($1)", [hash(t)]) as Promise<Row | null>;

  it("can be applied again and changes nothing the second time", async () => {
    await db.query("insert into public.remember_keys (user_id, key_hash, can_study) values ($1, $2, true)", [ALICE, hash("a")]);
    await save(ALICE);
    await db.exec(migrations().find((m) => m.name.endsWith("_study.sql"))!.sql);
    expect(await count("study_inbox")).toBe(1);
    expect((await db.query("select can_study from public.remember_keys")).rows).toEqual([{ can_study: true }]);
  });

  it("a key made before this may not study", async () => {
    await db.query("insert into public.remember_keys (user_id, key_hash) values ($1, $2)", [ALICE, hash("a")]);
    expect((await db.query("select can_study from public.remember_keys")).rows).toEqual([{ can_study: false }]);
  });

  it("an account reads only its own rows, and only the server writes them", async () => {
    await save(ALICE);
    await save(BOB);
    expect(await as("authenticated", "select user_id from public.study_inbox", [], ALICE)).toEqual([{ user_id: ALICE }]);
    expect(await as("authenticated", "select user_id from public.study_inbox")).toEqual([]);
    await expect(as("anon", "select user_id from public.study_inbox")).rejects.toThrow(/permission denied/);
    for (const role of ["anon", "authenticated"] as const) {
      await expect(as(role, "insert into public.study_inbox (user_id, kind, body) values ($1, 'links', '{}')", [ALICE], ALICE)).rejects.toThrow(/permission denied/);
      await expect(as(role, "update public.study_inbox set kind = 'more'", [], ALICE)).rejects.toThrow(/permission denied/);
      await expect(as(role, "delete from public.study_inbox", [], ALICE)).rejects.toThrow(/permission denied/);
    }
  });

  it("nobody but the server can touch keys, connections, codes or tokens, or call a server function", async () => {
    const functions = (await db.query("select p.oid::regprocedure::text as f, p.proname as name from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'oauth_%' or p.proname = 'study_save')")).rows;
    expect(functions.map((f) => f.name).sort()).toEqual(["oauth_allow", "oauth_code", "oauth_connected", "oauth_exchange", "oauth_register", "oauth_rotate", "oauth_sweep", "oauth_token", "study_save"]);
    for (const role of ["anon", "authenticated"]) {
      for (const { f } of functions) expect((await db.query("select has_function_privilege($1, $2, 'execute') as may", [role, f])).rows).toEqual([{ may: false }]);
      for (const table of ["remember_keys", "oauth_clients", "oauth_grants", "oauth_codes", "oauth_tokens"])
        expect((await db.query("select has_table_privilege($1, $2, 'select, insert, update, delete, truncate') as may", [role, `public.${table}`])).rows).toEqual([{ may: false }]);
    }
    for (const { f } of functions) expect((await db.query("select has_function_privilege('service_role', $1, 'execute') as may", [f])).rows).toEqual([{ may: true }]);
    // And were a privilege ever given by mistake, no row could be seen: RLS is on, with no policy.
    const open = await db.query("select relname from pg_class where relnamespace = 'public'::regnamespace and (relname like 'oauth_%' or relname = 'study_inbox') and relkind = 'r' and not relrowsecurity");
    expect(open.rows).toEqual([]);
  });

  it("saves under a lock per account, with times that only go up, also when the clock was set back", async () => {
    const locks = await db.transaction(async (tx) => {
      await tx.query("select public.study_save($1, 'links', '{}', 300, null)", [ALICE]);
      return (await tx.query("select count(*)::int as n from pg_locks where locktype = 'advisory' and granted")).rows[0].n;
    });
    expect(locks).toBe(1);
    // Two in one transaction: now() would give both the same time.
    const two = await db.transaction(async (tx) => {
      const one = async (body: string) => (await tx.query("select public.study_save($1, 'links', $2, 300, null) as r", [ALICE, body])).rows[0].r as Row;
      return [await one('{"links": [1]}'), await one('{"links": [2]}')];
    });
    expect(String(two[0].created_at) < String(two[1].created_at)).toBe(true);
    await db.query("insert into public.study_inbox (user_id, kind, body, created_at) values ($1, 'links', '{}', '2099-01-01T00:00:00Z')", [ALICE]);
    expect(await save(ALICE)).toMatchObject({ created_at: "2099-01-01T00:00:00.000001+00:00" });
    expect(String((await save(BOB)).created_at) < "2099").toBe(true);
  });

  it("refuses lessons for a set that others were saved for since the server read the account", async () => {
    const lessons = (setId: string, n: number) => ({ setId, pageIds: [], themes: [n] });
    const first = await save(ALICE, "lessons", lessons("liberty", 1));
    // Whoever had read nothing, or only what came before, does not know of them.
    expect(await save(ALICE, "lessons", lessons("liberty", 2))).toEqual({ error: "newer" });
    const other = await save(ALICE, "lessons", lessons("morals", 1), 300, first.created_at);
    expect(await save(ALICE, "lessons", lessons("morals", 2), 300, first.created_at)).toEqual({ error: "newer" });
    // To the microsecond: the row it had read is not newer than itself.
    expect(await save(ALICE, "lessons", lessons("morals", 2), 300, other.created_at)).toHaveProperty("id");
    // Another set, another kind and another account are no reason to refuse.
    const liberty = await save(ALICE, "lessons", lessons("liberty", 3), 300, other.created_at);
    expect(liberty).toHaveProperty("id");
    expect(await save(ALICE, "more", { setId: "liberty" })).toHaveProperty("id");
    expect(await save(BOB, "lessons", lessons("liberty", 2))).toHaveProperty("id");
    // A full day is said first: nothing it could change would help.
    expect(await save(ALICE, "lessons", lessons("liberty", 4), 1)).toEqual({ error: "daily_max" });
    expect(await count("study_inbox")).toBe(6);
  });

  it("the same thing sent again before the first was answered is the row it made", async () => {
    for (const [kind, body, reordered] of [["lessons", { setId: "liberty", themes: [1] }, { themes: [1], setId: "liberty" }], ["links", { links: [{ from: "a", to: "b" }] }, { links: [{ to: "b", from: "a" }] }]] as const) {
      const first = await save(ALICE, kind, body);
      expect(await save(ALICE, kind, reordered), kind).toEqual(first);
      // Also on a full day, since it adds nothing.
      expect(await save(ALICE, kind, body, 1), kind).toEqual(first);
      expect(await save(BOB, kind, body), kind).not.toEqual(first);
      // Whoever had read it and sends it all the same means it: the tools decide about that.
      expect((await save(ALICE, kind, body, 300, first.created_at)).id, kind).not.toBe(first.id);
    }
    expect(await count("study_inbox")).toBe(6);
    // Also when something else was saved before it that the server had not read either.
    const other = await save(BOB, "links", { links: [{ from: "b", to: "c" }] });
    expect(await save(BOB, "links", { links: [{ from: "b", to: "c" }] })).toEqual(other);
    expect(await count("study_inbox")).toBe(7);
  });

  it("the same additions within 10 minutes are the ones before, by the mark of what was sent, whatever came between", async () => {
    // What is kept of them differs: a question the theme has by now is left out.
    const more = (sent: string, questions: number[] = [], seen: unknown = "2099-01-01T00:00:00Z", user = ALICE) => save(user, "more", { lessonId: "t", items: [1], questions, sent }, 300, seen);
    const first = await more("a", [1, 2]);
    await more("b");
    for (const [questions, seen] of [[[1, 2], undefined], [[], undefined], [[2], null]] as const) expect(await more("a", [...questions], seen)).toEqual(first);
    // Also on a full day, since it adds nothing. Another account's are its own.
    expect(await save(ALICE, "more", { sent: "a" }, 1)).toEqual(first);
    expect((await more("a", [], null, BOB)).id).not.toBe(first.id);
    expect(await count("study_inbox")).toBe(3);
    await db.query("update public.study_inbox set created_at = created_at - interval '9 minutes 50 seconds'");
    expect(await more("a")).toMatchObject({ id: first.id });
    await db.query("update public.study_inbox set created_at = created_at - interval '15 seconds'");
    const restored = await more("a");
    expect(restored.id).not.toBe(first.id);
    expect(await more("a")).toEqual(restored);
    // Nothing without a mark is taken for something else without one.
    expect((await save(ALICE, "more", { lessonId: "t" })).id).not.toBe((await save(ALICE, "more", { lessonId: "t" })).id);
  });

  it("the same answer to a question within 10 minutes is the one given before, unless another came between", async () => {
    const answer = (grade: string, card = "c1", seen: unknown = "2099-01-01T00:00:00Z") => save(ALICE, "answer", { cardId: card, grade }, 300, seen);
    const good = await answer("good");
    // Whether or not the server had read it.
    expect(await answer("good")).toEqual(good);
    expect(await answer("good", "c1", null)).toEqual(good);
    expect((await answer("good", "c2")).id).not.toBe(good.id);
    // An answer to another question in between changes nothing.
    expect(await answer("good")).toEqual(good);
    const again = await answer("again");
    expect(again.id).not.toBe(good.id);
    const better = await answer("good");
    expect([good.id, again.id]).not.toContain(better.id);
    await db.query("update public.study_inbox set created_at = created_at - interval '9 minutes 50 seconds'");
    expect((await answer("good")).id).toBe(better.id);
    await db.query("update public.study_inbox set created_at = created_at - interval '15 seconds'");
    expect((await answer("good")).id).not.toBe(better.id);
  });

  it("refuses more than 200 KB, more than the day's limit, and a kind it does not know", async () => {
    const body = (bytes: number) => ({ x: "é".repeat((bytes - 10) / 2) });
    expect(await save(ALICE, "lessons", body(204_800))).toHaveProperty("id");
    expect(await save(ALICE, "lessons", body(204_802))).toEqual({ error: "too_large" });
    expect(await save(ALICE, "links", {}, 1)).toEqual({ error: "daily_max" });
    expect(await save(BOB, "links", {}, 1)).toHaveProperty("id");
    // Yesterday's do not count.
    await db.query("update public.study_inbox set created_at = created_at - interval '25 hours'");
    expect(await save(ALICE, "links", {}, 1)).toHaveProperty("id");
    await expect(save(ALICE, "notes")).rejects.toThrow(/check constraint/);
  });

  it("keeps one live connection per assistant and account, and renews it", async () => {
    const first = await allow(ALICE, "1");
    expect(await allow(ALICE, "2", { scopes: ["facts"], now: at(NOW, HOUR) })).toBe(first);
    expect(await allow(BOB, "3")).not.toBe(first);
    expect((await db.query("select scopes from public.oauth_grants where id = $1", [first])).rows).toEqual([{ scopes: ["facts"] }]);
    await db.query("update public.oauth_grants set revoked_at = now() where id = $1", [first]);
    expect(await allow(ALICE, "4")).not.toBe(first);
    await expect(allow(ALICE, "5", { scopes: [] })).rejects.toThrow(/check constraint/);
    await expect(allow(ALICE, "5", { scopes: ["everything"] })).rejects.toThrow(/check constraint/);
  });

  it("a code gives tokens once; a refresh token gives the next pair and keeps the time of its first use", async () => {
    await allow(ALICE, "1");
    expect(await exchange("1", "a", "b")).toBe(true);
    expect(await exchange("1", "c", "d")).toBe(false);
    expect(await token("c")).toBeNull();
    expect(await exchange("9", "c", "d")).toBe(false);
    expect(await token("a")).toMatchObject({ kind: "access", scopes: ["facts", "study"], user_id: ALICE, resource: "https://openstudy.test/mcp", revoked_at: null });
    // An access token is no refresh token.
    expect(await rotate("a", "c", "d")).toBe(false);
    expect(await rotate("b", "c", "d", at(NOW, HOUR))).toBe(true);
    expect(await token("c")).toMatchObject({ kind: "access", scopes: ["facts"] });
    expect(await token("d")).toMatchObject({ kind: "refresh", scopes: ["facts", "study"], used_at: null });
    expect(await rotate("b", "e", "f", at(NOW, HOUR + 5_000))).toBe(true);
    expect(Date.parse(String((await token("b"))!.used_at))).toBe(Date.parse(at(NOW, HOUR)));
  });

  it("only SHA-256 can be stored as a code or a token", async () => {
    const grant = await allow(ALICE, "1");
    for (const [table, column, rest] of [
      ["oauth_codes", "code_hash", "redirect_uri, challenge, scopes, resource, expires_at) values ($1, $2, 'r', 'c', '{facts}', 'x', now())"],
      ["oauth_tokens", "token_hash", "kind, scopes, resource, expires_at) values ($1, $2, 'access', '{facts}', 'x', now())"],
    ])
      await expect(db.query(`insert into public.${table} (${column}, grant_id, ${rest}`, ["osa_a-token-as-it-is-sent", grant])).rejects.toThrow(/check constraint/);
  });

  it("clears out what can never be used again, and nothing else", async () => {
    await server("public.oauth_register('client_never_connected', 'A', '{https://a.test/}', 100, $1)", [NOW]);
    await server("public.oauth_register('client_connected_once', 'B', '{https://b.test/}', 100, $1)", [NOW]);
    await allow(ALICE, "1", { client: "client_connected_once" });
    await exchange("1", "a", "b");
    const lapsed = await allow(BOB, "2");
    // An hour and a day later: the used code, the access token, the lapsed connection and the unused assistant go.
    const later = at(NOW, DAY + 2 * HOUR);
    await as("service_role", "select public.oauth_sweep($1)", [later]);
    expect((await db.query("select client_id from public.oauth_clients")).rows).toEqual([{ client_id: "client_connected_once" }]);
    expect(await count("oauth_codes")).toBe(0);
    expect((await db.query("select token_hash from public.oauth_tokens")).rows).toEqual([{ token_hash: hash("b") }]);
    expect((await db.query("select user_id from public.oauth_grants")).rows).toEqual([{ user_id: ALICE }]);
    // Allowing again right then makes a new connection.
    expect(await allow(BOB, "3", { now: later })).not.toBe(lapsed);
    await as("service_role", "select public.oauth_sweep($1)", [at(NOW, 91 * DAY)]);
    expect(await count("oauth_grants")).toBe(0);
  });

  it("limits registrations nobody connected with, and lists live connections only", async () => {
    const register = (n: number, now = NOW) => server("public.oauth_register($1, 'A', '{https://a.test/}', 2, $2)", [`client_number_${n}_of_many`, now]);
    expect([await register(1), await register(2), await register(3)]).toEqual([true, true, false]);
    await allow(ALICE, "1", { client: "client_number_1_of_many" });
    expect(await register(3)).toBe(true);
    expect(await register(4)).toBe(false);
    expect(await register(4, at(NOW, HOUR + 1000))).toBe(true);

    const connected = (now = NOW) => server("public.oauth_connected($1, $2)", [ALICE, now]) as Promise<Row[]>;
    expect(await connected()).toEqual([]);
    await exchange("1", "a", "b");
    expect(await connected()).toMatchObject([{ name: "Assistant", scopes: ["facts", "study"], last_used_at: null }]);
    expect(await connected(at(NOW, 91 * DAY))).toEqual([]);
    await db.query("update public.oauth_grants set revoked_at = now()");
    expect(await connected()).toEqual([]);
  });

  it("deleting an account deletes its rows, connections, codes and tokens", async () => {
    for (const [user, code, a, b] of [[ALICE, "1", "a", "b"], [BOB, "2", "c", "d"]] as const) {
      await save(user);
      await allow(user, code);
      await exchange(code, a, b);
    }
    await db.query("delete from auth.users where id = $1", [ALICE]);
    for (const [table, left] of [["study_inbox", 1], ["oauth_grants", 1], ["oauth_codes", 1], ["oauth_tokens", 2]] as const) expect(await count(table)).toBe(left);
  });
});
