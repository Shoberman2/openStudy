-- Each account's library, saved from the web app (shared/SPEC.md 29). One row per account, which only
-- its signed-in owner can read and write; it goes when the account is deleted.
create table if not exists public.library_backups (
  user_id uuid primary key references auth.users (id) on delete cascade,
  library jsonb not null,
  pages integer not null default 0 check (pages >= 0),
  -- One higher on every save: a save only replaces the version it read, so two devices saving at
  -- once never drop each other's pages.
  version bigint not null default 1 check (version >= 1),
  saved_at timestamptz not null default now(),
  -- The app saves at most 8 MB of JSON; this stops anything far larger.
  constraint library_backups_size check (pg_column_size(library) <= 16777216)
);

alter table public.library_backups enable row level security;

drop policy if exists "read own library backup" on public.library_backups;
create policy "read own library backup" on public.library_backups for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "add own library backup" on public.library_backups;
create policy "add own library backup" on public.library_backups for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "save own library backup" on public.library_backups;
create policy "save own library backup" on public.library_backups for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- New tables are not exposed to the Data API automatically: grant explicitly.
revoke all on public.library_backups from anon, authenticated;
grant select, insert, update on public.library_backups to authenticated;
grant select, insert, update, delete on public.library_backups to service_role;
