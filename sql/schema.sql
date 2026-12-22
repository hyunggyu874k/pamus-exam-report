-- 파머스영어 내신 리포트 — 학원 초대 코드 · AI 사용량 DB 스키마
-- 대상: 기존 openbuild Supabase 프로젝트 (irircpzwbysecxegjjbj)
-- 주의: openbuild-gallery의 기존 테이블(apps, feedback, members)과 완전히 분리된 새 테이블 2개만 만듭니다.
--       기존 테이블은 읽지도, 건드리지도 않습니다.
--
-- 실행 방법: Supabase 대시보드 → SQL Editor에 이 파일 전체를 붙여 넣고 Run
-- 여러 번 실행해도 안전하도록 idempotent 하게 작성했습니다.

-- 1) 학원(초대 코드) 테이블 ---------------------------------------------------
create table if not exists public.pamus_academies (
  code          text primary key,
  name          text not null,
  memo          text,
  active        boolean not null default true,
  monthly_limit integer,                       -- 월 최대 AI 분석(성공) 횟수, null = 무제한
  created_at    timestamptz not null default now(),
  constraint pamus_academies_code_format check (code ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  constraint pamus_academies_name_len check (char_length(name) between 1 and 80),
  constraint pamus_academies_memo_len check (memo is null or char_length(memo) <= 300),
  constraint pamus_academies_limit_range check (monthly_limit is null or monthly_limit between 0 and 100000)
);

-- 2) AI 분석 사용량 로그 테이블 ------------------------------------------------
create table if not exists public.pamus_usage_logs (
  id           bigserial primary key,
  code         text not null references public.pamus_academies(code) on delete cascade,
  academy_name text,
  image_count  integer,
  model        text,
  ok           boolean not null default false,
  status_code  integer,
  elapsed_ms   integer,
  created_at   timestamptz not null default now()
);

create index if not exists pamus_usage_logs_code_created_idx
  on public.pamus_usage_logs (code, created_at desc);
create index if not exists pamus_usage_logs_created_idx
  on public.pamus_usage_logs (created_at desc);
create index if not exists pamus_usage_logs_code_ok_created_idx
  on public.pamus_usage_logs (code, ok, created_at desc);

-- 3) RLS: anon/authenticated 직접 접근 차단, 서버(서비스 롤/secret key)만 접근 ----
--    정책을 하나도 만들지 않으므로 anon·authenticated 키로는 SELECT/INSERT 모두 0건/거부됩니다.
alter table public.pamus_academies  enable row level security;
alter table public.pamus_usage_logs enable row level security;

revoke all on table public.pamus_academies  from anon, authenticated;
revoke all on table public.pamus_usage_logs from anon, authenticated;
revoke all on sequence public.pamus_usage_logs_id_seq from anon, authenticated;

grant select, insert, update, delete on table public.pamus_academies  to service_role;
grant select, insert, update, delete on table public.pamus_usage_logs to service_role;
grant usage, select on sequence public.pamus_usage_logs_id_seq to service_role;

-- 4) 초기 시드: 파머스영어 길음캠퍼스 ---------------------------------------------
insert into public.pamus_academies (code, name, memo, active, monthly_limit)
values ('pamus-gileum', '파머스영어 길음캠퍼스', null, true, null)
on conflict (code) do nothing;
