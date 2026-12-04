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

-- Starts one AI action: 'site' when the site's spending for the day reached the cap, 'account' when
-- this account used its actions or its spending for the day, else counts the action and returns 'ok'.
-- The day's site row is locked, so two requests at once cannot both pass the last allowed action.
create or replace function public.ai_begin(p_user uuid, p_day date, p_actions integer, p_account_cents numeric, p_cap_cents numeric)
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
  if spent >= p_cap_cents then
    return 'site';
  end if;
  insert into public.ai_usage as u (user_id, day, actions) values (p_user, p_day, 1)
    on conflict (user_id, day) do update set actions = u.actions + 1
    where u.actions < p_actions and u.cents < p_account_cents
    returning u.actions into used;
  if used is null then
    return 'account';
  end if;
  update public.ai_spend s set actions = s.actions + 1 where s.day = p_day;
  return 'ok';
end;
$$;

-- Records what an action cost, from the model's token counts.
create or replace function public.ai_spent(p_user uuid, p_day date, p_cents numeric)
returns void
language sql
set search_path = ''
as $$
  update public.ai_spend set cents = cents + p_cents where day = p_day;
  update public.ai_usage set cents = cents + p_cents where user_id = p_user and day = p_day;
$$;

revoke execute on function public.ai_begin(uuid, date, integer, numeric, numeric) from public, anon, authenticated;
revoke execute on function public.ai_spent(uuid, date, numeric) from public, anon, authenticated;
grant execute on function public.ai_begin(uuid, date, integer, numeric, numeric) to service_role;
grant execute on function public.ai_spent(uuid, date, numeric) to service_role;
