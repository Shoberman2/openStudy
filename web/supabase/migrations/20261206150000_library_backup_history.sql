-- One library on the iPhone and the web (shared/SPEC.md 52): a device now writes its library over the
-- account's copy as it is, deletions included, so the account keeps its last 10 copies. Each save moves
-- the copy it replaces here, in the same step. Only the server reads them, to put a copy back by hand.
-- They go when the account is deleted.
create table if not exists public.library_backup_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  version bigint not null,
  library jsonb not null,
  pages integer not null default 0,
  saved_at timestamptz not null,
  replaced_at timestamptz not null default now()
);

create index if not exists library_backup_history_user on public.library_backup_history (user_id, id desc);

alter table public.library_backup_history enable row level security;

revoke all on public.library_backup_history from anon, authenticated;
grant select, insert, delete on public.library_backup_history to service_role;

create or replace function public.keep_library_backup_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.library_backup_history (user_id, version, library, pages, saved_at)
  values (old.user_id, old.version, old.library, old.pages, old.saved_at);
  -- The newest 10 stay.
  delete from public.library_backup_history h
  where h.user_id = old.user_id
    and h.id < (select min(id) from (select id from public.library_backup_history where user_id = old.user_id order by id desc limit 10) newest);
  return new;
end;
$$;

revoke all on function public.keep_library_backup_history() from public, anon, authenticated;

drop trigger if exists library_backups_keep_history on public.library_backups;
create trigger library_backups_keep_history
  before update on public.library_backups
  for each row
  when (old.library is distinct from new.library)
  execute function public.keep_library_backup_history();
