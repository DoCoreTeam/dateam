-- 333: 거래처 기록에 사업자등록번호와 주소 칸 (P0190 I01)
--
-- 계약 당사자로 거래처를 고르면 상호만 따라오고 사업자번호와 주소는 비어 나왔다.
-- 거래처 기록에 두 칸이 없었기 때문이다. 두 칸을 더하고 계약 당사자 스냅샷이 이 값을 읽는다.
--
-- 보안 (LOOP.md 7절 세 질문)
--   ① 새 데이터를 저장하나 — 글자 두 칸. 새 표 없음, crm_company 의 RLS 는 켜져 있고 그대로
--   ② 새 창구를 여나 — 아니다. 기존 회사 만들기 고치기 창구가 두 값을 받는다
--   ③ 밖에서 온 값을 다루나 — 사람 입력, 서버 normalizeText 로 정리하고 길이를 자른다
--
-- 되돌리기: ALTER TABLE crm_company DROP COLUMN IF EXISTS "bizNo", DROP COLUMN IF EXISTS address;

ALTER TABLE crm_company ADD COLUMN IF NOT EXISTS "bizNo" text;
ALTER TABLE crm_company ADD COLUMN IF NOT EXISTS address text;
