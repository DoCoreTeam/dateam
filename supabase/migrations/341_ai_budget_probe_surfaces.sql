-- 341: 모델 확인 호출(탐침)에 제 상한 줄을 둔다
--
-- 왜: 실브라우저 2026-12-24, 관리자가 「모델 새로고침」을 누르자 확인 호출 대부분이
-- 받아 주는 줄('*' 분당 5회)에 막혀 실제로 확인되지 않았다. 새로고침은 모델마다 짧은 호출을
-- 하나씩 보내므로(Gemini 모델 36개 x 키 최대 4개, OpenAI 는 모델 86개) 사람이 누르는 창구의 분당 5회로는
-- 한 번도 끝까지 못 돈다. 막힌 모델은 예전 값을 지키므로 새로고침이 사실상 아무것도 안 바꿨다.
--
-- 두 창구 모두 maxOutputTokens 16~32 의 짧은 확인 호출이고 관리자만 누른다
--   admin/model-probe          모델 선택 창의 모델 새로고침 (lib/ai-chat/model-catalog-refresh.ts)
--   expense/receipt-ocr-check  영수증 판독 모델 저장과 설정 카드 확인 (lib/expense/ocr-model-health.ts)
--
-- 값의 근거
--   admin/model-probe 분당 150: 가장 큰 목록(모델 86개)을 한 번에 다 확인하고, Gemini 36개 x 키 4개(144)도 1분 안에 끝난다.
--     게이트의 분당 집계는 200 줄까지 읽으므로 그 아래로 둔다. 하루 1500 은 큰 목록 새로고침 열 번 남짓이다
--   expense/receipt-ocr-check 분당 30: 한 번 확인이 키 4개 x (설정 모델 + lite 예비 3개) 최대 16 호출이다. 하루 300
--
-- 다른 창구의 줄은 건드리지 않는다. 이미 사람이 조여 둔 값이면 씨앗이 되돌리지 않는다 (do nothing, 268 과 같은 관례)
-- RLS: 표는 263 에서 켰다 (읽기는 authenticated, 쓰기 정책 없음). 줄만 더하므로 바뀌지 않는다

insert into ai_call_budget (feature, daily_limit, per_minute_limit, enabled, note) values
  ('admin/model-probe',         1500, 150, true, '모델 새로고침의 확인 호출. 모델 수 x 키 수만큼 짧게 부른다'),
  ('expense/receipt-ocr-check',  300,  30, true, '영수증 판독 모델 확인. 한 번에 키 4개 x 모델 4개까지')
on conflict (feature) do nothing;
