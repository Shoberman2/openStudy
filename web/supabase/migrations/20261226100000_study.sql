-- Lessons from your pages (shared/SPEC.md 54): an assistant the learner connected reads their pages and
-- sends back lessons, connections, looked-up items and answers given in a chat. This adds where those
-- wait for the learner's devices, the permission on the assistant key, and what an assistant that
-- connects by signing in needs. Only additions: nothing that exists changes. Apply it before the
-- website that uses it is deployed.

-- ---------------------------------------------------------------------------------------------------
-- What an assistant sent (54.4). One row per saved body. Only the server adds rows; the account's
-- signed-in apps read the ones after the last they read, and apply each to their own library once.
-- They go when the account is deleted.
create table if not exists public.study_inbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('lessons', 'links', 'more', 'answer')),
  body jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);

-- The apps read an account's rows in the order they were saved.
create index if not exists study_inbox_user_created on public.study_inbox (user_id, created_at);

alter table public.study_inbox enable row level security;

drop policy if exists "read own study rows" on public.study_inbox;
create policy "read own study rows" on public.study_inbox for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- New tables are not exposed to the Data API automatically: grant explicitly. Only the server adds rows.
revoke all on public.study_inbox from anon, authenticated;
grant select on public.study_inbox to authenticated;
grant select, insert on public.study_inbox to service_role;

-- Saves one row for an account, under a lock per account. The time is taken inside the lock, and is
-- always later than the account's newest row (also when the clock was set back), so rows become visible
-- in the order of their times: an app that asks for what came after the last row it read never skips one.
--
-- The server reads the account first and checks what an assistant sent against it. p_seen is the time of
-- the newest row it had read, null when there was none. What was saved after that is looked at here, under
-- the lock, where nothing can come between:
--   The same thing again, sent before the first was answered, is that row: it comes back, and none is added.
--   An answer is the same one when it is the newest to its question, with the same grade, and less than
--   10 minutes old, whether or not the server had read it.
--   Additions to a theme are the same ones for 10 minutes too, whatever was saved in between, by the mark
--   of what was sent (body.sent): what is kept of them leaves out the questions the theme has by then.
--   Lessons for a set that other lessons were saved for meanwhile: {error: 'newer'}. Both would be kept.
-- Returns {id, created_at}, or {error}: 'too_large' over 200 KB, 'daily_max' or 'newer'. Server only.
create or replace function public.study_save(p_user uuid, p_kind text, p_body jsonb, p_daily_max int, p_seen timestamptz)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  read_until timestamptz := coalesce(p_seen, '-infinity');
  before public.study_inbox;
  newest timestamptz;
  saved_at timestamptz;
  row_id uuid;
begin
  if octet_length(p_body::text) > 204800 then
    return jsonb_build_object('error', 'too_large');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('study_save:' || p_user::text, 0));
  if p_kind = 'answer' then
    select * into before from public.study_inbox
    where user_id = p_user and kind = 'answer' and body ->> 'cardId' = p_body ->> 'cardId'
      and created_at > clock_timestamp() - interval '10 minutes'
    order by created_at desc limit 1;
  elsif p_kind = 'more' then
    select * into before from public.study_inbox
    where user_id = p_user and kind = 'more' and body ->> 'sent' = p_body ->> 'sent'
      and created_at > clock_timestamp() - interval '10 minutes'
    order by created_at desc limit 1;
  else
    select * into before from public.study_inbox
    where user_id = p_user and kind = p_kind and body = p_body and created_at > read_until
    order by created_at limit 1;
  end if;
  if before.body = p_body or (p_kind = 'more' and before.id is not null) then
    return jsonb_build_object('id', before.id, 'created_at', before.created_at);
  end if;
  if (select count(*) from public.study_inbox where user_id = p_user and created_at > clock_timestamp() - interval '1 day') >= p_daily_max then
    return jsonb_build_object('error', 'daily_max');
  end if;
  if p_kind = 'lessons' and exists (
    select 1 from public.study_inbox
    where user_id = p_user and kind = 'lessons' and created_at > read_until and body ->> 'setId' = p_body ->> 'setId'
  ) then
    return jsonb_build_object('error', 'newer');
  end if;
  select max(created_at) into newest from public.study_inbox where user_id = p_user;
  saved_at := greatest(clock_timestamp(), newest + interval '1 microsecond');
  insert into public.study_inbox (user_id, kind, body, created_at) values (p_user, p_kind, p_body, saved_at) returning id into row_id;
  return jsonb_build_object('id', row_id, 'created_at', saved_at);
end;
$$;

revoke all on function public.study_save(uuid, text, jsonb, int, timestamptz) from public, anon, authenticated;
grant execute on function public.study_save(uuid, text, jsonb, int, timestamptz) to service_role;

-- ---------------------------------------------------------------------------------------------------
-- The assistant key (spec 43) only adds facts until its owner lets it read their pages and write lessons.
alter table public.remember_keys add column if not exists can_study boolean not null default false;

-- ---------------------------------------------------------------------------------------------------
-- Assistants that connect by signing in (54.5), as OAuth 2.1 asks. Server only: no app and no signed-in
-- account can read any of it. Codes and tokens are kept only as SHA-256, so the database never holds
-- one that works.

-- Assistants that registered themselves. One that publishes its own details at an https address uses
-- that address as its id and has no row here.
create table if not exists public.oauth_clients (
  client_id text primary key check (char_length(client_id) between 16 and 100),
  name text not null check (char_length(name) between 1 and 60),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 20),
  created_at timestamptz not null default now(),
  -- When somebody last connected with it; one nobody ever connected with goes after a day.
  used_at timestamptz
);

create index if not exists oauth_clients_unused on public.oauth_clients (created_at) where used_at is null;

-- The connection of one assistant to one account, and what its owner allows it. Every use of a code or a
-- token looks here first, so ending it (revoked_at) ends access at once. created_at is when its owner
-- last allowed it.
create table if not exists public.oauth_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null,
  name text not null,
  scopes text[] not null check (cardinality(scopes) > 0 and scopes <@ array['facts', 'study']),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists oauth_grants_user on public.oauth_grants (user_id);
-- One live connection per assistant and account: connecting again renews it.
create unique index if not exists oauth_grants_live on public.oauth_grants (user_id, client_id) where revoked_at is null;

-- One-time codes, each good for one exchange by the assistant that asked for it.
create table if not exists public.oauth_codes (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  grant_id uuid not null references public.oauth_grants (id) on delete cascade,
  redirect_uri text not null,
  challenge text not null,
  scopes text[] not null,
  resource text not null,
  expires_at timestamptz not null,
  used_at timestamptz
);

create index if not exists oauth_codes_grant on public.oauth_codes (grant_id);
create index if not exists oauth_codes_expires on public.oauth_codes (expires_at);

-- Access and refresh tokens. A used refresh token stays until it would have expired, so using it again
-- is noticed.
create table if not exists public.oauth_tokens (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  grant_id uuid not null references public.oauth_grants (id) on delete cascade,
  kind text not null check (kind in ('access', 'refresh')),
  scopes text[] not null,
  -- The address it works at (its audience).
  resource text not null,
  expires_at timestamptz not null,
  used_at timestamptz
);

create index if not exists oauth_tokens_grant on public.oauth_tokens (grant_id);
create index if not exists oauth_tokens_expires on public.oauth_tokens (expires_at);

alter table public.oauth_clients enable row level security;
alter table public.oauth_grants enable row level security;
alter table public.oauth_codes enable row level security;
alter table public.oauth_tokens enable row level security;

revoke all on public.oauth_clients, public.oauth_grants, public.oauth_codes, public.oauth_tokens from anon, authenticated;
grant select, insert, update, delete on public.oauth_clients, public.oauth_grants, public.oauth_codes, public.oauth_tokens to service_role;

-- Takes out what can never be used again. Runs whenever an assistant registers or is allowed, so it
-- needs no timer; one at a time, and a second one meanwhile has nothing to do. A used code stays a day,
-- so using it again is noticed. Server only.
create or replace function public.oauth_sweep(p_now timestamptz)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not pg_try_advisory_xact_lock(hashtextextended('oauth_sweep', 0)) then
    return;
  end if;
  delete from public.oauth_codes where expires_at < p_now - interval '1 day';
  delete from public.oauth_tokens where expires_at < p_now;
  delete from public.oauth_clients where used_at is null and created_at < p_now - interval '1 day';
  delete from public.oauth_grants g
  where g.created_at < p_now - interval '1 day'
    and not exists (select 1 from public.oauth_tokens t where t.grant_id = g.id)
    and not exists (select 1 from public.oauth_codes c where c.grant_id = g.id);
end;
$$;

-- Adds an assistant that registers itself, unless p_hour_max registered in the last hour that nobody has
-- connected with yet. False when it was not added. Server only.
create or replace function public.oauth_register(p_client text, p_name text, p_redirects text[], p_hour_max int, p_now timestamptz)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('oauth_register', 0));
  perform public.oauth_sweep(p_now);
  if (select count(*) from public.oauth_clients where used_at is null and created_at > p_now - interval '1 hour') >= p_hour_max then
    return false;
  end if;
  insert into public.oauth_clients (client_id, name, redirect_uris, created_at) values (p_client, p_name, p_redirects, p_now);
  return true;
end;
$$;

-- The owner allowed an assistant: makes its connection, or renews the live one with what is allowed now,
-- and keeps the code it can exchange. Returns the connection. Server only.
create or replace function public.oauth_allow(
  p_user uuid, p_client text, p_name text, p_scopes text[],
  p_code_hash text, p_redirect text, p_challenge text, p_resource text, p_expires timestamptz, p_now timestamptz
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  grant_row uuid;
begin
  perform public.oauth_sweep(p_now);
  insert into public.oauth_grants (user_id, client_id, name, scopes, created_at) values (p_user, p_client, p_name, p_scopes, p_now)
  -- The new created_at also keeps a sweep running at this moment from taking a connection that had lapsed.
  on conflict (user_id, client_id) where revoked_at is null
  do update set name = excluded.name, scopes = excluded.scopes, created_at = excluded.created_at
  returning id into grant_row;
  insert into public.oauth_codes (code_hash, grant_id, redirect_uri, challenge, scopes, resource, expires_at)
  values (p_code_hash, grant_row, p_redirect, p_challenge, p_scopes, p_resource, p_expires);
  update public.oauth_clients set used_at = p_now where client_id = p_client;
  return grant_row;
end;
$$;

-- A code with the connection it is for, or null. Server only.
create or replace function public.oauth_code(p_hash text)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select to_jsonb(c) || jsonb_build_object('user_id', g.user_id, 'client_id', g.client_id, 'grant_scopes', g.scopes, 'revoked_at', g.revoked_at)
  from public.oauth_codes c join public.oauth_grants g on g.id = c.grant_id
  where c.code_hash = p_hash;
$$;

-- A token with the connection it is for, or null. Server only.
create or replace function public.oauth_token(p_hash text)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select to_jsonb(t) || jsonb_build_object('user_id', g.user_id, 'client_id', g.client_id, 'grant_scopes', g.scopes, 'revoked_at', g.revoked_at, 'last_used_at', g.last_used_at)
  from public.oauth_tokens t join public.oauth_grants g on g.id = t.grant_id
  where t.token_hash = p_hash;
$$;

-- Swaps a code for the first pair of tokens. The code is taken and the tokens are made in one step, so of
-- two exchanges at once only one gets tokens. False when the code was used before. Server only.
create or replace function public.oauth_exchange(p_code_hash text, p_access text, p_access_expires timestamptz, p_refresh text, p_refresh_expires timestamptz, p_now timestamptz)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  code public.oauth_codes;
begin
  update public.oauth_codes set used_at = p_now where code_hash = p_code_hash and used_at is null returning * into code;
  if not found then
    return false;
  end if;
  insert into public.oauth_tokens (token_hash, grant_id, kind, scopes, resource, expires_at) values
    (p_access, code.grant_id, 'access', code.scopes, code.resource, p_access_expires),
    (p_refresh, code.grant_id, 'refresh', code.scopes, code.resource, p_refresh_expires);
  return true;
end;
$$;

-- Swaps a refresh token for the next pair: the old one is marked as used (its first use is kept), and the
-- new refresh token carries the same permissions to the same address. The access token may ask for less.
-- Server only.
create or replace function public.oauth_rotate(p_old text, p_access text, p_access_scopes text[], p_access_expires timestamptz, p_refresh text, p_refresh_expires timestamptz, p_now timestamptz)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  was public.oauth_tokens;
begin
  update public.oauth_tokens set used_at = coalesce(used_at, p_now) where token_hash = p_old and kind = 'refresh' returning * into was;
  if not found then
    return false;
  end if;
  insert into public.oauth_tokens (token_hash, grant_id, kind, scopes, resource, expires_at) values
    (p_access, was.grant_id, 'access', p_access_scopes, was.resource, p_access_expires),
    (p_refresh, was.grant_id, 'refresh', was.scopes, was.resource, p_refresh_expires);
  return true;
end;
$$;

-- The assistants connected to an account now (a live connection with a token that still works), the
-- newest first. Server only.
create or replace function public.oauth_connected(p_user uuid, p_now timestamptz)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'scopes', g.scopes, 'created_at', g.created_at, 'last_used_at', g.last_used_at) order by g.created_at desc, g.id), '[]'::jsonb)
  from public.oauth_grants g
  where g.user_id = p_user and g.revoked_at is null
    and exists (select 1 from public.oauth_tokens t where t.grant_id = g.id and t.used_at is null and t.expires_at > p_now);
$$;

revoke all on function public.oauth_sweep(timestamptz) from public, anon, authenticated;
revoke all on function public.oauth_register(text, text, text[], int, timestamptz) from public, anon, authenticated;
revoke all on function public.oauth_allow(uuid, text, text, text[], text, text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.oauth_code(text) from public, anon, authenticated;
revoke all on function public.oauth_token(text) from public, anon, authenticated;
revoke all on function public.oauth_exchange(text, text, timestamptz, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.oauth_rotate(text, text, text[], timestamptz, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.oauth_connected(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.oauth_sweep(timestamptz) to service_role;
grant execute on function public.oauth_register(text, text, text[], int, timestamptz) to service_role;
grant execute on function public.oauth_allow(uuid, text, text, text[], text, text, text, text, timestamptz, timestamptz) to service_role;
grant execute on function public.oauth_code(text) to service_role;
grant execute on function public.oauth_token(text) to service_role;
grant execute on function public.oauth_exchange(text, text, timestamptz, text, timestamptz, timestamptz) to service_role;
grant execute on function public.oauth_rotate(text, text, text[], timestamptz, text, timestamptz, timestamptz) to service_role;
grant execute on function public.oauth_connected(uuid, timestamptz) to service_role;
