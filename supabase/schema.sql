-- Tinbook cloud sync: your shelf and your place in each book.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Audio is never uploaded; each device makes its own chapters.

create table if not exists public.tinbook_books (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  book_id text not null,
  gutenberg_id integer not null,
  title text not null,
  authors jsonb not null default '[]'::jsonb,
  voice text not null,
  skipped jsonb not null default '[]'::jsonb,      -- chapter numbers left skipped
  added_at bigint not null,                        -- ms since epoch
  meta_updated_at bigint not null,                 -- ms; newest voice/skipped/deleted wins
  deleted boolean not null default false,
  primary key (user_id, book_id)
);

create table if not exists public.tinbook_progress (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  book_id text not null,
  chapter integer not null default 0,
  position double precision not null default 0,
  speed double precision not null default 1,
  finished boolean not null default false,
  updated_at bigint not null,                      -- ms; newest wins
  primary key (user_id, book_id)
);

alter table public.tinbook_books enable row level security;
alter table public.tinbook_progress enable row level security;

drop policy if exists "own books" on public.tinbook_books;
create policy "own books" on public.tinbook_books
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "own progress" on public.tinbook_progress;
create policy "own progress" on public.tinbook_progress
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.tinbook_books to authenticated;
grant select, insert, update, delete on public.tinbook_progress to authenticated;
