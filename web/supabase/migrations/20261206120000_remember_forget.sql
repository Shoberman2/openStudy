-- Removing a fact an assistant saved (spec 51). The fact's row leaves the inbox and a note of its id
-- stays, so every browser that already took the fact removes it too. The note holds no text: only
-- which row went, whose it was, who removed it (the app or an assistant) and when.
create table if not exists public.remember_forgotten (
  user_id uuid not null references auth.users (id) on delete cascade,
  row_id uuid not null,
  by text not null check (by in ('app', 'assistant')),
  forgotten_at timestamptz not null default now(),
  primary key (user_id, row_id)
);

alter table public.remember_forgotten enable row level security;

drop policy if exists "read own forgotten facts" on public.remember_forgotten;
create policy "read own forgotten facts" on public.remember_forgotten for select
  to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.remember_forgotten from anon, authenticated;
grant select on public.remember_forgotten to authenticated;
grant select, insert, delete on public.remember_forgotten to service_role;

-- The app removes one of the signed-in account's facts: its row goes and the note is kept, in one step.
-- A row that is not the account's, or is gone already, changes nothing. True when signed in.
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
  with gone as (
    delete from public.remember_inbox where id = p_row and user_id = uid returning id
  )
  insert into public.remember_forgotten (user_id, row_id, by)
  select uid, id, 'app' from gone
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
    returning id
  )
  insert into public.remember_forgotten (user_id, row_id, by)
  select p_user, id, 'assistant' from gone
  on conflict (user_id, row_id) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.remember_forget_question(uuid, text) from public, anon, authenticated;
grant execute on function public.remember_forget_question(uuid, text) to service_role;
