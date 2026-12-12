-- =====================================================================
-- 전시 다이어리 · 02_check.sql  (PRD v2)
-- 01_tables.sql을 실행한 뒤 Run → 모든 줄이 ✅ OK면 설치 완료
-- (SQL Editor는 마지막 결과만 보여 주므로 한 개의 표로 모았다)
-- =====================================================================
with checks as (
  select 1 as no, '표 exhibitions·artworks·ai_usage 있음' as item,
         to_regclass('public.exhibitions') is not null
         and to_regclass('public.artworks') is not null
         and to_regclass('public.ai_usage') is not null as ok
  union all
  select 2, '세 표 모두 RLS 켜짐',
         coalesce((select bool_and(relrowsecurity) from pg_class
                   where oid in (to_regclass('public.exhibitions'),
                                 to_regclass('public.artworks'),
                                 to_regclass('public.ai_usage'))), false)
  union all
  select 3, '본인 정책 3개 있음',
         (select count(*) from pg_policies
          where schemaname = 'public'
            and policyname in ('exhibitions_own', 'artworks_own', 'ai_usage_read_own')) = 3
  union all
  select 4, 'v2 열 있음 (period_start, poster_url, source, chat)',
         (select count(*) from information_schema.columns
          where table_schema = 'public'
            and ((table_name = 'exhibitions' and column_name in ('period_start', 'period_end', 'poster_url', 'homepage', 'source', 'external_id'))
              or (table_name = 'artworks' and column_name = 'chat'))) = 7
  union all
  select 5, '전시 삭제 시 작품도 삭제(CASCADE)',
         exists (select 1 from pg_constraint
                 where conrelid  = to_regclass('public.artworks')
                   and confrelid = to_regclass('public.exhibitions')
                   and contype = 'f' and confdeltype = 'c')
  union all
  select 6, '함수 3개(사용량·탈퇴·파일 수) 있음 + 로그인 사용자만 실행',
         to_regprocedure('public.bump_ai_usage()') is not null
         and to_regprocedure('public.delete_my_account()') is not null
         and to_regprocedure('public.my_file_count()') is not null
         and has_function_privilege('authenticated', 'public.bump_ai_usage()', 'execute')
         and not has_function_privilege('anon', 'public.bump_ai_usage()', 'execute')
         and not has_table_privilege('authenticated', 'public.app_settings', 'select')
         and not has_function_privilege('anon', 'public.delete_my_account()', 'execute')
  union all
  select 7, 'ai_usage는 화면에서 읽기만 (쓰기 권한 없음)',
         has_table_privilege('authenticated', 'public.ai_usage', 'select')
         and not has_table_privilege('authenticated', 'public.ai_usage', 'insert')
         and not has_table_privilege('authenticated', 'public.ai_usage', 'update')
  union all
  select 8, '버킷 art-photos 있음 + 비공개 + 녹음 허용',
         exists (select 1 from storage.buckets
                 where id = 'art-photos' and public = false
                   and 'audio/mp4' = any(allowed_mime_types)
                   and 'audio/webm' = any(allowed_mime_types))
  union all
  select 9, '버킷 정책 4개(select/insert/update/delete)',
         (select count(*) from pg_policies
          where schemaname = 'storage' and tablename = 'objects'
            and policyname like 'art_photos_%') = 4
  union all
  select 10, 'anon(비로그인)은 표 접근 불가',
         not has_table_privilege('anon', 'public.exhibitions', 'select')
         and not has_table_privilege('anon', 'public.artworks', 'select')
         and not has_table_privilege('anon', 'public.ai_usage', 'select')
)
select no,
       item,
       case when ok then '✅ OK' else '❌ 확인 필요' end as result
from checks
order by no;
