-- 파머스영어 내신 리포트 — AI 사진 인식 오류 익명 제보 테이블
-- 대상: 기존 openbuild Supabase 프로젝트 (irircpzwbysecxegjjbj)
--
-- 실행 방법: Supabase 대시보드 → SQL Editor에 이 파일 전체를 붙여 넣고 Run
-- 여러 번 실행해도 안전하도록 idempotent 하게 작성했습니다.
-- 이 파일은 기존 pamus_academies · pamus_usage_logs 테이블을 건드리지 않습니다.
--
-- 저장 원칙(개인정보 최소화):
--   - 학생 이름·학교·전화번호·시험지 사진·base64·리포트 본문은 저장하지 않습니다.
--   - academy_code(학원 초대 코드), 오류 유형(types), 짧은 표기 메모(memo),
--     AI 원본 대비 숫자 차이(diff)만 저장합니다.
--   - API(/api/recognition-feedback)가 화이트리스트 필드만 넣습니다.

create table if not exists public.pamus_recognition_feedback (
  id               bigserial primary key,
  academy_code     text references public.pamus_academies(code) on delete set null,
  types            text[] not null default '{}',       -- 선택한 오류 유형 칩(최대 8개)
  memo             text,                               -- 짧은 표기 메모(선택, 최대 100자, 개인정보 금지)
  had_baseline     boolean not null default false,     -- AI 원본 스냅샷과의 비교 가능 여부
  score_diff       numeric(6,1),                       -- 점수 차이 (teacher - AI)
  wrong_count_diff integer,                            -- 오답 문항 수 차이 (teacher - AI)
  wrong_added      text[] not null default '{}',       -- 교사가 추가한 오답 번호 (예: 9번, 서술형 3)
  wrong_removed    text[] not null default '{}',       -- 교사가 제거한 오답 번호
  created_at       timestamptz not null default now(),
  constraint pamus_recognition_feedback_memo_len
    check (memo is null or char_length(memo) <= 100),
  constraint pamus_recognition_feedback_types_len
    check (coalesce(array_length(types, 1), 0) <= 8),
  constraint pamus_recognition_feedback_types_known
    check (types <@ array[
      '채점 기호 혼동(V/빗금/세모)',
      '붉은펜 흐림·번짐',
      '기울기·그림자',
      '손글씨 오독',
      '문항 번호 밀림',
      '서술형 부분점수',
      '페이지 누락/중복',
      '기타 표기'
    ]::text[])
);

create index if not exists pamus_recognition_feedback_created_idx
  on public.pamus_recognition_feedback (created_at desc);
create index if not exists pamus_recognition_feedback_types_gin_idx
  on public.pamus_recognition_feedback using gin (types);
create index if not exists pamus_recognition_feedback_academy_created_idx
  on public.pamus_recognition_feedback (academy_code, created_at desc);

-- RLS: anon/authenticated 직접 접근 차단, 서버(서비스 롤/secret key)만 접근
-- 정책을 만들지 않으므로 anon·authenticated 키로는 SELECT/INSERT 모두 0건/거부됩니다.
alter table public.pamus_recognition_feedback enable row level security;

revoke all on table public.pamus_recognition_feedback from anon, authenticated;
revoke all on sequence public.pamus_recognition_feedback_id_seq from anon, authenticated;

grant select, insert, update, delete on table public.pamus_recognition_feedback to service_role;
grant usage, select on sequence public.pamus_recognition_feedback_id_seq to service_role;
