-- AI limits (shared/SPEC.md 30): each account's AI actions per day, and what the site spent on AI per
-- day (UTC). Only the server (service role) reads or writes them; the app never sees these tables.
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  actions integer not null default 0 check (actions >= 0),
  cents numeric(12, 4) not null default 0 check (cents >= 0),
  primary key (user_id, day)
);

create table if not exists public.ai_spend (
  day date primary key,
  actions integer not null default 0 check (actions >= 0),
  cents numeric(12, 4) not null default 0 check (cents >= 0)
);

alter table public.ai_usage enable row level security;
alter table public.ai_spend enable row level security;
revoke all on public.ai_usage from anon, authenticated;
revoke all on public.ai_spend from anon, authenticated;
grant select, insert, update, delete on public.ai_usage to service_role;
grant select, insert, update, delete on public.ai_spend to service_role;

-- An earlier draft of these functions (applied to production on 2026-12-04) took other arguments.
drop function if exists public.ai_begin(uuid, date, integer, numeric, numeric);
drop function if exists public.ai_spent(uuid, date, numeric);

-- Starts one AI action. p_reserve is the most the action can cost, in cents; it counts as spent until
-- ai_end records the real cost. Returns 'site' when the site's spending for the day plus p_reserve would
-- pass the cap, 'account' when this account used its actions, or its spending (with its running actions)
-- reached its stop, else counts the action, holds p_reserve and returns 'ok'.
-- The day's site row is locked, so two requests at once cannot both pass a limit.
create or replace function public.ai_begin(p_user uuid, p_day date, p_actions integer, p_account_cents numeric, p_cap_cents numeric, p_reserve numeric)
returns text
language plpgsql
set search_path = ''
as $$
declare
  spent numeric;
  used integer;
begin
  insert into public.ai_spend (day) values (p_day) on conflict (day) do nothing;
  select s.cents into spent from public.ai_spend s where s.day = p_day for update;
  if spent + p_reserve > p_cap_cents then
    return 'site';
  end if;
  insert into public.ai_usage as u (user_id, day, actions, cents) values (p_user, p_day, 1, p_reserve)
    on conflict (user_id, day) do update set actions = u.actions + 1, cents = u.cents + p_reserve
    where u.actions < p_actions and u.cents < p_account_cents
    returning u.actions into used;
  if used is null then
    return 'account';
  end if;
  update public.ai_spend s set actions = s.actions + 1, cents = s.cents + p_reserve where s.day = p_day;
  return 'ok';
end;
$$;

-- Ends an action: swaps the amount it held for what it really cost, from the model's token counts.
-- Rows are locked in the same order as ai_begin (site, then account).
create or replace function public.ai_end(p_user uuid, p_day date, p_reserved numeric, p_cents numeric)
returns void
language sql
set search_path = ''
as $$
  update public.ai_spend set cents = greatest(0, cents - p_reserved + p_cents) where day = p_day;
  update public.ai_usage set cents = greatest(0, cents - p_reserved + p_cents) where user_id = p_user and day = p_day;
$$;

revoke execute on function public.ai_begin(uuid, date, integer, numeric, numeric, numeric) from public, anon, authenticated;
revoke execute on function public.ai_end(uuid, date, numeric, numeric) from public, anon, authenticated;
grant execute on function public.ai_begin(uuid, date, integer, numeric, numeric, numeric) to service_role;
grant execute on function public.ai_end(uuid, date, numeric, numeric) to service_role;
