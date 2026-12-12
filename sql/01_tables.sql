-- =====================================================================
-- 전시 다이어리 · 01_tables.sql  (PRD v2)
-- 표 3개(exhibitions, artworks, ai_usage) + RLS
-- + 표 app_settings(한도 값) + 함수 bump_ai_usage(하루 한도) · delete_my_account(탈퇴) · my_file_count(파일 수 한도)
-- + 비공개 버킷(art-photos: 사진·녹음) + 버킷 정책
-- Supabase 대시보드 → SQL Editor → 전체 붙여넣기 → Run
-- 여러 번 실행해도 안전하다. 예전 버전(v1)을 이미 실행했어도 그대로 다시 실행하면 된다.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) 전시
-- ---------------------------------------------------------------------
create table if not exists public.exhibitions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid()
              references auth.users(id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 200),
  venue       text check (venue is null or char_length(venue) <= 200),
  visited_on  date not null default current_date,
  rating      smallint check (rating between 1 and 5),
  memo        text check (memo is null or char_length(memo) <= 5000),
  created_at  timestamptz not null default now()
);

-- v2: 전시 검색으로 채우는 값
alter table public.exhibitions add column if not exists period_start date;
alter table public.exhibitions add column if not exists period_end   date;
alter table public.exhibitions add column if not exists poster_url   text;
alter table public.exhibitions add column if not exists homepage     text;
alter table public.exhibitions add column if not exists source       text not null default 'manual';
alter table public.exhibitions add column if not exists external_id  text;

alter table public.exhibitions drop constraint if exists exhibitions_source_check;
alter table public.exhibitions add  constraint exhibitions_source_check
  check (source in ('manual', 'seoul', 'kcisa', 'web'));
alter table public.exhibitions drop constraint if exists exhibitions_urls_check;
alter table public.exhibitions add  constraint exhibitions_urls_check
  check ((poster_url is null or (poster_url ~* '^https?://' and char_length(poster_url) <= 1000))
     and (homepage   is null or (homepage   ~* '^https?://' and char_length(homepage)   <= 1000)));

-- ---------------------------------------------------------------------
-- 2) 작품
--    ai       : Gemini 해설 JSON (다시 해설하면 덮어씀)
--    my_title / my_artist : 내가 고친 제목·작가 (다시 해설해도 유지)
--    answers  : 감상 질문 3개에 대한 내 답 [{"text":"","audio":"경로","sec":12}, ...]
--    chat     : 도슨트에게 묻기 [{"q":"","a":"","at":"시각"}, ...]
-- ---------------------------------------------------------------------
create table if not exists public.artworks (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid()
                references auth.users(id) on delete cascade,
  exhibition_id uuid not null
                references public.exhibitions(id) on delete cascade,
  photo_path    text not null,
  label_path    text,
  my_title      text check (my_title  is null or char_length(my_title)  <= 300),
  my_artist     text check (my_artist is null or char_length(my_artist) <= 300),
  ai            jsonb,
  answers       jsonb not null default '[]'::jsonb,
  my_note       text check (my_note is null or char_length(my_note) <= 2000),
  favorite      boolean not null default false,
  created_at    timestamptz not null default now()
);

alter table public.artworks add column if not exists chat jsonb not null default '[]'::jsonb;

alter table public.artworks drop constraint if exists artworks_json_shape_check;
alter table public.artworks add  constraint artworks_json_shape_check
  check (jsonb_typeof(answers) = 'array' and jsonb_typeof(chat) = 'array'
         and jsonb_array_length(chat) <= 50);

create index if not exists exhibitions_user_visited_idx
  on public.exhibitions (user_id, visited_on desc);
create index if not exists artworks_exhibition_idx
  on public.artworks (exhibition_id, created_at);
create index if not exists artworks_user_created_idx
  on public.artworks (user_id, created_at desc);

-- ---------------------------------------------------------------------
-- 3) 하루 AI 호출 수 (계정당)
-- ---------------------------------------------------------------------
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day     date not null default ((now() at time zone 'Asia/Seoul')::date),
  count   integer not null default 0 check (count >= 0),
  primary key (user_id, day)
);

-- ---------------------------------------------------------------------
-- 4) 권한: 로그인한 사용자(authenticated)만. ai_usage는 화면에서 읽기만.
-- ---------------------------------------------------------------------
revoke all on public.exhibitions, public.artworks, public.ai_usage from anon;
grant select, insert, update, delete on public.exhibitions, public.artworks to authenticated;
revoke all on public.ai_usage from authenticated;
grant select on public.ai_usage to authenticated;

-- ---------------------------------------------------------------------
-- 5) RLS: 본인 행만
-- ---------------------------------------------------------------------
alter table public.exhibitions enable row level security;
alter table public.artworks    enable row level security;
alter table public.ai_usage    enable row level security;

drop policy if exists "exhibitions_own" on public.exhibitions;
create policy "exhibitions_own" on public.exhibitions
  for all to authenticated
  using      ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- 작품은 "내 행"이면서 "내 전시"에만 붙일 수 있다.
drop policy if exists "artworks_own" on public.artworks;
create policy "artworks_own" on public.artworks
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.exhibitions e
      where e.id = exhibition_id
        and e.user_id = (select auth.uid())
    )
  );

drop policy if exists "ai_usage_read_own" on public.ai_usage;
create policy "ai_usage_read_own" on public.ai_usage
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------
-- 6) AI 사용량 한도
--    한도 값은 app_settings 표에만 있고, 사용자는 이 표를 읽지도 바꾸지도 못한다.
--    (함수에 한도를 인자로 받으면 사용자가 직접 불러 큰 값을 넣을 수 있어서 인자를 없앴다)
--    한도를 바꾸려면 Supabase → Table Editor → app_settings 에서 value를 고친다.
-- ---------------------------------------------------------------------
create table if not exists public.app_settings (
  key   text primary key,
  value integer not null
);
alter table public.app_settings enable row level security;   -- 정책 없음 = 아무도 못 읽음
revoke all on public.app_settings from anon, authenticated;
insert into public.app_settings (key, value) values
  ('daily_ai_limit', 30),          -- 계정당 하루
  ('global_daily_ai_limit', 500)   -- 모든 계정 합쳐 하루 (0이면 없음)
on conflict (key) do nothing;

-- 오늘 호출 수를 1 올리고 새 값을 돌려준다.
-- 계정 한도에 닿았으면 -1, 전체 한도에 닿았으면 -2. 서버 함수가 로그인 토큰으로 부른다.
drop function if exists public.bump_ai_usage(integer);
drop function if exists public.bump_ai_usage(integer, integer);
create or replace function public.bump_ai_usage()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid      uuid := auth.uid();
  today    date := (now() at time zone 'Asia/Seoul')::date;
  lim      integer := coalesce((select value from public.app_settings where key = 'daily_ai_limit'), 30);
  glob     integer := coalesce((select value from public.app_settings where key = 'global_daily_ai_limit'), 500);
  n        integer;
begin
  if uid is null then
    raise exception 'not signed in';
  end if;

  if glob > 0 and (select coalesce(sum(u.count), 0) from public.ai_usage u where u.day = today) >= glob then
    return -2;
  end if;

  insert into public.ai_usage (user_id, day, count)
  values (uid, today, 0)
  on conflict (user_id, day) do nothing;

  update public.ai_usage
     set count = count + 1
   where user_id = uid and day = today and count < lim
  returning count into n;

  return coalesce(n, -1);
end;
$$;

revoke all on function public.bump_ai_usage() from public, anon;
grant execute on function public.bump_ai_usage() to authenticated;

-- 계정 삭제: 내 auth 사용자 행을 지우면 전시·작품·사용량이 CASCADE로 함께 지워진다.
-- 사진·녹음 파일은 화면이 먼저 지운다 (Storage 파일은 SQL로 지우지 않는다).
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not signed in';
  end if;
  delete from auth.users where id = uid;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- 계정당 파일 수 (사진·녹음). 버킷 정책에서 한도를 거는 데 쓴다.
create or replace function public.my_file_count()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from storage.objects o
  where o.bucket_id = 'art-photos'
    and (storage.foldername(o.name))[1] = (select auth.uid())::text;
$$;

revoke all on function public.my_file_count() from public, anon;
grant execute on function public.my_file_count() to authenticated;

-- ---------------------------------------------------------------------
-- 7) 버킷: 비공개, 파일당 5MB, 사진 + 녹음
--    경로 규칙: {user_id}/{exhibition_id}/{파일명}
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('art-photos', 'art-photos', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp',
              'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/webm',
              'audio/mpeg', 'audio/ogg', 'audio/wav'])
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------
-- 8) 버킷 정책: 경로 첫 폴더가 내 user_id인 파일만
-- ---------------------------------------------------------------------
drop policy if exists "art_photos_select_own" on storage.objects;
create policy "art_photos_select_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'art-photos'
         and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "art_photos_insert_own" on storage.objects;
-- 자기 폴더에만, 계정당 파일 3000개까지 (작품 약 700점 + 녹음). 저장 공간 채우기 방지.
create policy "art_photos_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'art-photos'
              and (storage.foldername(name))[1] = (select auth.uid())::text
              and public.my_file_count() < 3000);

drop policy if exists "art_photos_update_own" on storage.objects;
create policy "art_photos_update_own" on storage.objects
  for update to authenticated
  using      (bucket_id = 'art-photos'
              and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'art-photos'
              and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "art_photos_delete_own" on storage.objects;
create policy "art_photos_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'art-photos'
         and (storage.foldername(name))[1] = (select auth.uid())::text);
