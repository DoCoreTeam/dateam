-- 335: 영수증 정산 표 (P0191 I01)
--
-- 사용자 지시 2026-12-21 ins_0587. DARA(영수증 OCR 과 정산서 생성 도구)를 teamda 기능으로 붙인다.
-- DARA 는 SQLite 한 파일에 사용자 구분 없이 모든 기록을 두었다. 여기서는 행마다 user_id 를 두고
-- 본인 행만 읽고 쓰게 잠근다. 표 셋:
--   expense_settlements  정산서 한 건 (DARA sessions)
--   expense_receipts     영수증 한 장 (DARA receipts), 교통 출발지 목적지를 함께 둔다(DARA 는 버렸음)
--   expense_ocr_cache    이미지 해시별 OCR 결과와 원본 이미지의 드라이브 파일 id (DARA ocr_cache)
-- 이미지 원본은 우리 서버에 쌓지 않고 회사 드라이브 AX사업본부/영수증정산 에 둔다, 여기에는 파일 id 만 남긴다
--
-- 보안 (LOOP.md 7절 세 질문)
--   ① 새 데이터를 저장하나 — 예. 표 셋 모두 같은 판에서 RLS 를 켜고 authenticated 대상 user_id = auth.uid() 만 허용
--   ② 새 창구를 여나 — 이 파일은 아니다, 창구는 I05 에서 연다
--   ③ 밖에서 온 값을 다루나 — 이 파일은 아니다. 비밀 없음
--
-- 되돌리기: DROP TABLE public.expense_receipts, public.expense_settlements, public.expense_ocr_cache;

create table if not exists public.expense_settlements (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users(id) on delete cascade,
  user_name        text not null,
  card_type        text not null default '개인카드',
  card_number      text not null default '',
  national_project text not null default '해당사안없음',
  expense_detail   text not null default '',
  attendees        text not null default '',
  total_receipts   integer not null default 0,
  file_id          text not null,
  excel_filename   text not null,
  zip_filename     text not null,
  legacy_id        integer,
  created_at       timestamptz not null default now(),
  unique (user_id, file_id)
);
create index if not exists idx_expense_settlements_user on public.expense_settlements (user_id, created_at desc);

create table if not exists public.expense_receipts (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users(id) on delete cascade,
  settlement_id     uuid not null references public.expense_settlements(id) on delete cascade,
  original_filename text not null default '',
  renamed_filename  text not null default '',
  use_date          text not null default '',
  vendor_name       text not null default '',
  business_number   text not null default '',
  total_amount      numeric not null default 0,
  vat               numeric not null default 0,
  service_charge    numeric not null default 0,
  vat_calculated    boolean not null default false,
  card_type         text not null default '개인카드',
  card_number       text not null default '',
  transport_from    text,
  transport_to      text,
  image_hash        text,
  content_key       text,
  expense_detail    text not null default '',
  attendees         text not null default '',
  national_project  text not null default '해당사안없음',
  legacy_id         integer,
  created_at        timestamptz not null default now()
);
create index if not exists idx_expense_receipts_user on public.expense_receipts (user_id, use_date desc);
create index if not exists idx_expense_receipts_settlement on public.expense_receipts (settlement_id);
create index if not exists idx_expense_receipts_hash on public.expense_receipts (user_id, image_hash);
create index if not exists idx_expense_receipts_content on public.expense_receipts (user_id, content_key);

create table if not exists public.expense_ocr_cache (
  user_id           uuid not null references auth.users(id) on delete cascade,
  image_hash        text not null check (image_hash ~ '^[0-9a-f]{64}$'),
  original_filename text not null default '',
  mime_type         text not null default 'image/png',
  ocr_json          jsonb not null default '{}'::jsonb,
  drive_file_id     text,
  created_at        timestamptz not null default now(),
  primary key (user_id, image_hash)
);

alter table public.expense_settlements enable row level security;
alter table public.expense_receipts    enable row level security;
alter table public.expense_ocr_cache   enable row level security;

-- 본인 행만. 관리자도 남의 영수증을 이 길로는 못 본다
do $$
declare t text;
begin
  foreach t in array array['expense_settlements','expense_receipts','expense_ocr_cache'] loop
    execute format('drop policy if exists %I on public.%I', t || '_own_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (user_id = (select auth.uid()))', t || '_own_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_own_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (user_id = (select auth.uid()))', t || '_own_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_own_update', t);
    execute format('create policy %I on public.%I for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t || '_own_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_own_delete', t);
    execute format('create policy %I on public.%I for delete to authenticated using (user_id = (select auth.uid()))', t || '_own_delete', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

comment on table public.expense_settlements is '영수증 정산서 한 건(DARA sessions). 본인 행만';
comment on table public.expense_receipts is '정산 영수증 한 장(DARA receipts). 본인 행만';
comment on table public.expense_ocr_cache is '이미지 해시별 OCR 결과와 드라이브 파일 id. 본인 행만';
