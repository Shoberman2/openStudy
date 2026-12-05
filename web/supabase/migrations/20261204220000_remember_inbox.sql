-- Facts an assistant saved for an account to remember (shared/SPEC.md 43). The server adds them (the
-- remember MCP, signed in with the account's assistant key, with the service role); the account's
-- signed-in apps read the new ones and add each to Looked Up once, keyed by the row id. They go when
-- the account is deleted.
create table if not exists public.remember_inbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  question text not null check (char_length(question) between 1 and 300),
  answer text not null check (char_length(answer) between 1 and 600),
  source text check (source is null or char_length(source) between 1 and 300),
  created_at timestamptz not null default now()
);

-- The apps read an account's facts newer than the last one they took.
create index if not exists remember_inbox_user_created on public.remember_inbox (user_id, created_at);

alter table public.remember_inbox enable row level security;

drop policy if exists "read own remembered facts" on public.remember_inbox;
create policy "read own remembered facts" on public.remember_inbox for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Deleting a fact the assistant saved removes its row too, so no device adds it again.
drop policy if exists "delete own remembered facts" on public.remember_inbox;
create policy "delete own remembered facts" on public.remember_inbox for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- New tables are not exposed to the Data API automatically: grant explicitly. Only the server adds rows.
revoke all on public.remember_inbox from anon, authenticated;
grant select, delete on public.remember_inbox to authenticated;
grant select, insert, delete on public.remember_inbox to service_role;

-- Each account's assistant key (one per account): only its SHA-256 is kept, so the key itself is
-- shown once, when it is made. The remember MCP looks up the account by it. Server only.
create table if not exists public.remember_keys (
  user_id uuid primary key references auth.users (id) on delete cascade,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

alter table public.remember_keys enable row level security;

revoke all on public.remember_keys from anon, authenticated;
grant select, insert, update, delete on public.remember_keys to service_role;

-- Saves one fact for an account in one step (spec 43), under a lock per account, so two saves at once
-- can neither go past the day's limit nor both add the same question (case and a closing question
-- mark aside; the server tidies spaces first). Returns daily_max, already_saved or saved. Server only.
create or replace function public.remember_save(p_user uuid, p_question text, p_answer text, p_source text, p_daily_max int)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  same text := lower(regexp_replace(p_question, '\?+$', ''));
begin
  perform pg_advisory_xact_lock(hashtextextended('remember_save:' || p_user::text, 0));
  -- The limit first: a full day answers the same whether or not the question is saved.
  if (select count(*) from public.remember_inbox where user_id = p_user and created_at >= now() - interval '1 day') >= p_daily_max then
    return 'daily_max';
  end if;
  if exists (select 1 from public.remember_inbox where user_id = p_user and lower(regexp_replace(question, '\?+$', '')) = same) then
    return 'already_saved';
  end if;
  insert into public.remember_inbox (user_id, question, answer, source) values (p_user, p_question, p_answer, p_source);
  return 'saved';
end;
$$;

revoke all on function public.remember_save(uuid, text, text, text, int) from public, anon, authenticated;
grant execute on function public.remember_save(uuid, text, text, text, int) to service_role;
