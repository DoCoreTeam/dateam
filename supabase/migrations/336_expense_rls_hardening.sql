-- 336: 영수증 정산 표 잠금 보강 (P0191 I09a)
--
-- 독립 보안 검토 2026-12-22 의 지적 둘을 막는다.
--   H1 expense_ocr_cache 를 사용자가 PostgREST 로 직접 고칠 수 있었다. drive_file_id 를 남의 회사 드라이브 파일 id 로 바꾸면
--      GET /api/expense/images/{hash} 가 그 파일을 읽어 돌려줬다. 캐시 쓰기는 서버(서비스롤, lib/expense/ocr.ts)만 하게 하고
--      authenticated 에게는 본인 행 읽기만 남긴다. mime_type 도 받는 형식 여섯 가지로 묶는다 (응답 Content-Type 이 된다)
--   H3 expense_receipts 를 넣거나 고칠 때 settlement_id 가 남의 정산서여도 통과했다. 본인 정산서일 때만 받는다
--
-- 보안 (LOOP.md 7절 세 질문)
--   ① 새 데이터를 저장하나: 아니다, 있는 표의 권한과 정책만 좁힌다. RLS 는 335 에서 켰고 그대로 둔다
--   ② 새 창구를 여나: 아니다, 오히려 PostgREST 쓰기 창구 하나를 닫는다
--   ③ 밖에서 온 값을 다루나: 예, mime_type 과 settlement_id 를 표가 직접 검사한다
--
-- 되돌리기: 335 의 do 블록을 다시 돌리고(정책 복구) grant insert, update, delete on public.expense_ocr_cache to authenticated;
--           alter table public.expense_ocr_cache drop constraint expense_ocr_cache_mime_type_check;

-- H1 캐시: 본인 행 읽기만, 쓰기는 서비스롤만
drop policy if exists expense_ocr_cache_own_insert on public.expense_ocr_cache;
drop policy if exists expense_ocr_cache_own_update on public.expense_ocr_cache;
drop policy if exists expense_ocr_cache_own_delete on public.expense_ocr_cache;
revoke insert, update, delete, truncate on public.expense_ocr_cache from authenticated;

-- 지금 행은 png jpeg 뿐이라 바로 걸어도 된다 (적용 전 실측). 그래도 틀린 행이 있으면 여기서 멈춘다
alter table public.expense_ocr_cache drop constraint if exists expense_ocr_cache_mime_type_check;
alter table public.expense_ocr_cache add constraint expense_ocr_cache_mime_type_check
  check (mime_type in ('image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'));

-- H3 영수증: 본인 정산서에만 붙인다
drop policy if exists expense_receipts_own_insert on public.expense_receipts;
create policy expense_receipts_own_insert on public.expense_receipts for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.expense_settlements s where s.id = settlement_id and s.user_id = (select auth.uid()))
  );

drop policy if exists expense_receipts_own_update on public.expense_receipts;
create policy expense_receipts_own_update on public.expense_receipts for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.expense_settlements s where s.id = settlement_id and s.user_id = (select auth.uid()))
  );

comment on table public.expense_ocr_cache is '이미지 해시별 OCR 결과와 드라이브 파일 id. 본인 행 읽기만, 쓰기는 서버(서비스롤)만';
