-- 337: 정산서 없이 영수증만 저장 (P0195 I01)
--
-- 사용자 지시 2026-12-24 ins_0640. 올리기 검토 단계에서 정산서를 만들지 않고 영수증만 저장하고,
-- 목록에서 「정산서 미생성」으로 보이다가 나중에 골라서 정산서를 만든다.
-- 그래서 expense_receipts.settlement_id 를 비울 수 있게 하고, 넣기 고치기 정책이 빈 값을 받게 한다.
-- 336 의 H3(남의 정산서에 붙이기 금지)는 그대로 둔다. 비어 있거나 본인 정산서일 때만 통과한다
-- 정산서 지우기 cascade 는 바꾸지 않는다 (지우기 창구가 없고 범위 밖)
--
-- 보안 (LOOP.md 7절 세 질문)
--   ① 새 데이터를 저장하나: 예, 정산서 없는 영수증 행. 새 표나 칼럼은 없고 RLS 는 335 에서 켠 그대로다
--      select delete 정책은 손대지 않는다 (user_id = auth.uid() 만)
--   ② 새 창구를 여나: 이 파일은 아니다, POST /api/expense/receipts 는 I02 에서 연다
--   ③ 밖에서 온 값을 다루나: 예, settlement_id 를 표가 직접 검사한다 (null 이거나 본인 정산서)
--
-- 적용 전후로 볼 것: settlement_id is_nullable = YES, settlement_id is null 행 0, 정산 4 영수증 125 판독 캐시 162 그대로
--
-- 되돌리기: 정산서 없는 행이 있으면 먼저 정산서에 붙이거나 지운다 (지우면 되돌릴 수 없으니 사용자 확인 뒤)
--           alter table public.expense_receipts alter column settlement_id set not null;
--           336 의 H3 두 정책을 다시 돌린다 (exists 조건만 있는 판)

alter table public.expense_receipts alter column settlement_id drop not null;

drop policy if exists expense_receipts_own_insert on public.expense_receipts;
create policy expense_receipts_own_insert on public.expense_receipts for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (
      settlement_id is null
      or exists (select 1 from public.expense_settlements s where s.id = settlement_id and s.user_id = (select auth.uid()))
    )
  );

drop policy if exists expense_receipts_own_update on public.expense_receipts;
create policy expense_receipts_own_update on public.expense_receipts for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and (
      settlement_id is null
      or exists (select 1 from public.expense_settlements s where s.id = settlement_id and s.user_id = (select auth.uid()))
    )
  );

-- 목록의 미생성 거르기와 통계가 본인 행 중 빈 칸만 고른다
create index if not exists idx_expense_receipts_unsettled on public.expense_receipts (user_id) where settlement_id is null;

comment on column public.expense_receipts.settlement_id is '든 정산서. 비어 있으면 정산서 미생성 (영수증만 저장)';
