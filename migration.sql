-- ═══════════════════════════════════════════════════════════════
--  UroLink 연차관리 — Supabase 스키마
--  Supabase 대시보드 → SQL Editor 에 전체 붙여넣고 1회 실행.
--  여러 번 실행해도 안전합니다(idempotent).
--  ⚠ CRM(urolink-crm)과는 "별도의 새 Supabase 프로젝트"에 실행하세요.
-- ═══════════════════════════════════════════════════════════════

-- ───────────────────────────────────────────────────────────────
-- 1. 프로필 (역할 + 연차 계산에 필요한 정보)
--    auth.users 1건 = ul_profiles 1건.
--    계정은 Supabase 대시보드 → Authentication → Users → Add user 에서
--    관리자가 직접 만듭니다(초대/가입 화면 없음). CRM 계정과 같은
--    이메일/비밀번호로 만들면 로그인 정보를 그대로 재사용할 수 있습니다.
-- ───────────────────────────────────────────────────────────────
create table if not exists ul_profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  email        text,
  display_name text,
  department   text,                        -- 부서
  job_title    text,                        -- 직급 (예: 사원/대리/과장/부장) — role(로그인 권한)과는 다른 개념
  phone        text,                        -- 연락처 (휴가신청서 양식에 자동 기입)
  role         text not null default 'user' check (role in ('admin','user')),
  hire_date    date,                        -- 입사일 (연차 자동계산 기준)
  adjust_days  numeric not null default 0,  -- 관리자 수동 조정(이월·차감 등)
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);
-- 이미 만들어진 프로젝트(테이블이 먼저 생성된 경우)에도 부서·직급·연락처 컬럼을 추가한다
alter table ul_profiles add column if not exists department text;
alter table ul_profiles add column if not exists job_title text;
alter table ul_profiles add column if not exists phone text;

create or replace function ul_on_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into ul_profiles (id, email, display_name)
  values (new.id, new.email, split_part(coalesce(new.email, ''), '@', 1))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists ul_auth_user_created on auth.users;
create trigger ul_auth_user_created
  after insert on auth.users
  for each row execute function ul_on_auth_user_created();

create or replace function ul_is_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce((select role = 'admin' from ul_profiles where id = auth.uid()), false);
$$;

create or replace function ul_is_active()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce((select active from ul_profiles where id = auth.uid()), false);
$$;

-- 일반 사용자가 스스로 role/active/adjust_days 를 바꾸는 것을 차단
create or replace function ul_guard_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (new.role is distinct from old.role
      or new.active is distinct from old.active
      or new.adjust_days is distinct from old.adjust_days
      or new.hire_date is distinct from old.hire_date
      or new.department is distinct from old.department
      or new.job_title is distinct from old.job_title)
     and auth.uid() is not null
     and not ul_is_admin() then
    raise exception '권한이 없습니다(관리자만 변경 가능)';
  end if;
  return new;
end $$;

drop trigger if exists ul_profiles_guard on ul_profiles;
create trigger ul_profiles_guard
  before update on ul_profiles
  for each row execute function ul_guard_profile();

alter table ul_profiles enable row level security;

drop policy if exists ul_prof_read   on ul_profiles;
drop policy if exists ul_prof_update on ul_profiles;
drop policy if exists ul_prof_delete on ul_profiles;

create policy ul_prof_read on ul_profiles
  for select to authenticated using (true);
create policy ul_prof_update on ul_profiles
  for update to authenticated
  using (id = auth.uid() or ul_is_admin())
  with check (id = auth.uid() or ul_is_admin());
create policy ul_prof_delete on ul_profiles
  for delete to authenticated using (ul_is_admin());

-- ───────────────────────────────────────────────────────────────
-- 2. 연차 신청 (id + data jsonb 구조 — 필드 추가에 SQL 변경 불필요)
-- ───────────────────────────────────────────────────────────────
create table if not exists ul_leaves (
  id         text primary key,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create or replace function ul_touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists ul_leaves_touch on ul_leaves;
create trigger ul_leaves_touch
  before update on ul_leaves
  for each row execute function ul_touch_updated_at();

alter table ul_leaves enable row level security;

drop policy if exists ul_leaves_read   on ul_leaves;
drop policy if exists ul_leaves_insert on ul_leaves;
drop policy if exists ul_leaves_update on ul_leaves;
drop policy if exists ul_leaves_delete on ul_leaves;

-- 활성 계정만 읽고 쓸 수 있음 (차단된 계정은 접근 불가)
create policy ul_leaves_read on ul_leaves
  for select to authenticated using (ul_is_active());
create policy ul_leaves_insert on ul_leaves
  for insert to authenticated with check (ul_is_active());
-- 수정: 본인 신청 또는 관리자(승인/반려 처리 포함)
create policy ul_leaves_update on ul_leaves
  for update to authenticated
  using (ul_is_active() and (ul_is_admin() or data->>'requesterId' = auth.uid()::text))
  with check (ul_is_active() and (ul_is_admin() or data->>'requesterId' = auth.uid()::text));
-- 삭제: 본인의 대기중 신청 취소, 또는 관리자
create policy ul_leaves_delete on ul_leaves
  for delete to authenticated using (
    ul_is_active() and (
      ul_is_admin() or
      (data->>'requesterId' = auth.uid()::text and data->>'status' = '대기')
    )
  );

-- ───────────────────────────────────────────────────────────────
-- 3. 회사 자체 휴무일 (관리자가 등록, 전 직원이 캘린더에서 조회)
--    창립기념일·여름휴가 등. 팀 캘린더에 표시되고 연차 일수에서 제외된다.
--    조회: 활성 계정 전부 / 추가·수정·삭제: 관리자만
--    (이 3번 부분만 따로 실행해도 됩니다 — 여러 번 실행해도 안전)
-- ───────────────────────────────────────────────────────────────
create table if not exists ul_company_holidays (
  id         text primary key,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

drop trigger if exists ul_company_holidays_touch on ul_company_holidays;
create trigger ul_company_holidays_touch
  before update on ul_company_holidays
  for each row execute function ul_touch_updated_at();

alter table ul_company_holidays enable row level security;

-- 2026-10-30 부터 Supabase 가 새 테이블에 Data API 권한을 자동으로 주지 않는다 → 직접 부여(접근 제한은 아래 RLS 정책이 한다)
grant select, insert, update, delete on public.ul_company_holidays to authenticated;
grant select, insert, update, delete on public.ul_company_holidays to service_role;

drop policy if exists ul_ch_read   on ul_company_holidays;
drop policy if exists ul_ch_insert on ul_company_holidays;
drop policy if exists ul_ch_update on ul_company_holidays;
drop policy if exists ul_ch_delete on ul_company_holidays;

create policy ul_ch_read on ul_company_holidays
  for select to authenticated using (ul_is_active());
create policy ul_ch_insert on ul_company_holidays
  for insert to authenticated with check (ul_is_active() and ul_is_admin());
create policy ul_ch_update on ul_company_holidays
  for update to authenticated
  using (ul_is_active() and ul_is_admin())
  with check (ul_is_active() and ul_is_admin());
create policy ul_ch_delete on ul_company_holidays
  for delete to authenticated using (ul_is_active() and ul_is_admin());

-- ───────────────────────────────────────────────────────────────
-- 4. 보안 보강 (2026-11 점검) — 연차 신청 데이터 검증 + 본인 신청만 + 승인/반려는 관리자만
--    ⚠ 이 부분을 실행하기 전까지는 화면에서만 막혀 있을 뿐, 직접 서버 API 를 호출하면
--      · 일반 직원이 자기 신청을 스스로 '승인'으로 바꾸거나
--      · 남의 이름(requesterId)으로 신청을 만들 수 있다.
--      · 신청 id/일수 칸에 스크립트를 넣어 관리자 화면을 공격하는 것도 가능하다.
--    관리자(SQL Editor/service_role, auth.uid() 가 NULL)는 그대로 통과한다. 여러 번 실행해도 안전.
-- ───────────────────────────────────────────────────────────────
drop policy if exists ul_leaves_insert on ul_leaves;
create policy ul_leaves_insert on ul_leaves
  for insert to authenticated
  with check (ul_is_active() and (ul_is_admin() or data->>'requesterId' = auth.uid()::text));

create or replace function ul_guard_leave()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare adm boolean := (auth.uid() is null) or ul_is_admin();
begin
  -- 형식 검증: 화면 코드가 그대로 HTML/onclick 에 끼워 넣는 값이라 모양이 정해져 있어야 한다
  if new.id !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception '잘못된 신청 번호입니다';
  end if;
  if coalesce(new.data->>'status', '') not in ('대기', '승인', '반려') then
    raise exception '잘못된 상태값입니다';
  end if;
  if coalesce(new.data->>'startDate', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or coalesce(new.data->>'endDate', '') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception '날짜 형식이 올바르지 않습니다';
  end if;
  if jsonb_typeof(new.data->'days') is distinct from 'number' then
    raise exception '일수 형식이 올바르지 않습니다';
  end if;

  if not adm then
    if tg_op = 'INSERT' then
      if new.data->>'requesterId' is distinct from auth.uid()::text then
        raise exception '본인 이름으로만 신청할 수 있습니다';
      end if;
      if new.data->>'status' <> '대기' then
        raise exception '신청은 대기 상태로만 만들 수 있습니다';
      end if;
    else
      if old.data->>'requesterId' is distinct from new.data->>'requesterId' then
        raise exception '신청자를 바꿀 수 없습니다';
      end if;
      -- 이미 처리된(승인/반려) 신청은 문서번호 소급 부여 외에는 건드릴 수 없다
      if old.data->>'status' <> '대기' then
        if (old.data - 'docNo') is distinct from (new.data - 'docNo') then
          raise exception '이미 처리된 신청은 수정할 수 없습니다';
        end if;
      elsif new.data->>'status' <> '대기' then
        raise exception '승인/반려는 관리자만 할 수 있습니다';
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists ul_leaves_guard on ul_leaves;
create trigger ul_leaves_guard
  before insert or update on ul_leaves
  for each row execute function ul_guard_leave();
