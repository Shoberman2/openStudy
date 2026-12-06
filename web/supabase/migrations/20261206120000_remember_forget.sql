-- Removing a fact an assistant saved (spec 51). The fact's row leaves the inbox and a note of its id
-- stays, so every browser that already took the fact removes it too. The note holds no text: only
-- which row went, whose it was, who removed it (the app or an assistant), when it was saved (so it
-- still counts toward the day's limit) and when it went.
create table if not exists public.remember_forgotten (
  user_id uuid not null references auth.users (id) on delete cascade,
  row_id uuid not null,
  by text not null check (by in ('app', 'assistant')),
  saved_at timestamptz not null,
  forgotten_at timestamptz not null default now(),
  primary key (user_id, row_id)
);

-- The apps read an account's newest notes.
create index if not exists remember_forgotten_user_forgotten on public.remember_forgotten (user_id, forgotten_at desc);

alter table public.remember_forgotten enable row level security;

drop policy if exists "read own forgotten facts" on public.remember_forgotten;
create policy "read own forgotten facts" on public.remember_forgotten for select
  to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.remember_forgotten from anon, authenticated;
grant select on public.remember_forgotten to authenticated;
grant select, insert, delete on public.remember_forgotten to service_role;

-- A fact leaves the inbox only through the functions below, which keep its note; a direct delete would
-- leave it on the devices that already took it.
drop policy if exists "delete own remembered facts" on public.remember_inbox;
revoke delete on public.remember_inbox from authenticated;

-- Saving as before (spec 43), except that the day's limit also counts facts saved that day and removed
-- since: removing one never frees a place, so the limit cannot tell whether a question was saved, and
-- saving and removing over and over cannot go past it.
create or replace function public.remember_save(p_user uuid, p_question text, p_answer text, p_source text, p_daily_max int)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  same text := lower(regexp_replace(p_question, '\?+$', ''));
  since timestamptz := now() - interval '1 day';
begin
  perform pg_advisory_xact_lock(hashtextextended('remember_save:' || p_user::text, 0));
  -- The limit first: a full day answers the same whether or not the question is saved.
  if (select count(*) from public.remember_inbox where user_id = p_user and created_at >= since)
    + (select count(*) from public.remember_forgotten where user_id = p_user and saved_at >= since) >= p_daily_max then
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

-- The app removes one of the signed-in account's facts: its row goes and the note is kept, in one step,
-- under the same lock per account as saving. A row that is not the account's, or is gone already,
-- changes nothing. True when signed in.
create or replace function public.remember_forget_row(p_row uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('remember_save:' || uid::text, 0));
  with gone as (
    delete from public.remember_inbox where id = p_row and user_id = uid returning id, created_at
  )
  insert into public.remember_forgotten (user_id, row_id, by, saved_at)
  select uid, id, 'app', created_at from gone
  on conflict (user_id, row_id) do nothing;
  return true;
end;
$$;

revoke all on function public.remember_forget_row(uuid) from public, anon;
grant execute on function public.remember_forget_row(uuid) to authenticated;

-- An assistant removes a fact it saved, by its question (case and a closing question mark aside, as
-- remember_save compares them), under the same lock per account as saving. Returns how many rows went.
-- Server only.
create or replace function public.remember_forget_question(p_user uuid, p_question text)
returns int
language plpgsql
security invoker
set search_path = ''
as $$
declare
  same text := lower(regexp_replace(p_question, '\?+$', ''));
  n int;
begin
  perform pg_advisory_xact_lock(hashtextextended('remember_save:' || p_user::text, 0));
  with gone as (
    delete from public.remember_inbox
    where user_id = p_user and lower(regexp_replace(question, '\?+$', '')) = same
    returning id, created_at
  )
  insert into public.remember_forgotten (user_id, row_id, by, saved_at)
  select p_user, id, 'assistant', created_at from gone
  on conflict (user_id, row_id) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.remember_forget_question(uuid, text) from public, anon, authenticated;
grant execute on function public.remember_forget_question(uuid, text) to service_role;
