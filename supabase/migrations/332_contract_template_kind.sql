-- 332: 계약서 템플릿 종류 칸 (P0189 I07)
--
-- 회사가 쓰던 계약서를 올려 템플릿으로 들일 때 용역 제휴 비밀유지 가운데 무엇인지 고른다.
-- 계약서 만들기에서 종류로 템플릿을 고를 수 있게 한다. 비우면 종류 없음.
--
-- 보안 (LOOP.md 7절 세 질문)
--   ① 새 데이터를 저장하나 — 글자 한 칸. 새 표 없음, crm_contract_template 의 RLS 는 308 에서 켜져 있고 그대로
--   ② 새 창구를 여나 — 아니다. 기존 템플릿 창구(관리자)가 이 값을 받는다
--   ③ 밖에서 온 값을 다루나 — 세 값만 받는다(서버 checkTemplateKind 와 아래 CHECK)
--
-- 되돌리기: ALTER TABLE crm_contract_template DROP COLUMN IF EXISTS kind;

ALTER TABLE crm_contract_template ADD COLUMN IF NOT EXISTS kind text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'crm_contract_template_kind_check') THEN
    ALTER TABLE crm_contract_template
      ADD CONSTRAINT crm_contract_template_kind_check CHECK (kind IS NULL OR kind IN ('SERVICE', 'PARTNERSHIP', 'NDA'));
  END IF;
END $$;
