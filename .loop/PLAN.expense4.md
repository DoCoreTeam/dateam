# PLAN newAX: 영수증 판독 모델을 따로 고르기
플랜 ID: P0194
플랜 버전: v0.1.1
상태: 진행중
지시: ins_0639
목표 버전: v0.11.122
푸시: 즉시
작성: 2026-12-24
시작 커밋: 522a1b8b

## 목표
- 관리자 설정 AI 탭에서 영수증 판독에 쓸 모델을 따로 고르고, 영수증 판독이 그 모델로 돎
- 비워 두면 지금처럼 공통 Gemini 모델을 따름, 다른 AI 기능의 모델은 그대로
- CLI 에서도 같은 설정을 읽고 바꿈

## 범위 밖
- Gemini 밖의 공급자로 판독 (이미지 입력과 JSON 모드가 Gemini 호출기에만 있음)
- 판독 프롬프트와 캐시 구조 변경

## 완료 정의
- pnpm typecheck, pnpm lint, pnpm test, pnpm build 통과
- 사용자 노출 문자열은 전부 lib/terms 키
- teamda admin settings save-expense-ocr-model 이 생성된 CLI 표에 있고 대응표에 CLI됨
- 실브라우저에서 관리자가 모델을 골라 저장하고, 새로 판독한 영수증이 그 모델로 돈 것을 로그나 기록으로 확인
- 후보 모델별 판독 시간을 실측해 보고에 표로 적음

## 참조
- apps/web/app/admin/settings/actions.ts saveTranscriptionModel (같은 모양의 META 한 칸 저장)
- apps/web/lib/ai/gemini-model.ts resolveGeminiModelChain (못 쓰는 모델이면 사슬로 대체)
- apps/web/lib/expense/ocr.ts configuredModel

## 항목

### I01 판독 모델 저장 창구와 판독 경로
상태: 통과
모드: 경량
범위: apps/web/lib/expense/ocr-model.ts (신규), apps/web/lib/expense/ocr-model.test.ts (신규), apps/web/lib/expense/ocr.ts, apps/web/app/admin/settings/actions.ts, apps/web/lib/actions/defs/admin.ts, apps/web/lib/actions/generated/, docs/cli/02-기능대응표.md, apps/web/package.json
감사 기준:
- 보안: saveExpenseOcrModel 은 requireAdmin 을 지나야 저장, 비관리자는 오류, 값은 모델 이름 형식만 받음 (길이와 문자 제한), 키는 읽지도 싣지도 않음
- node --test ocr-model.test.ts 통과: expense_ocr_model 이 있으면 그것, 없거나 빈 값이면 gemini_model, 둘 다 없으면 DEFAULT_GEMINI_MODEL
- 생성된 table.ts 에 admin.settings.save-expense-ocr-model, 대응표 줄이 CLI됨, cli-parity 관련 시험 통과
- pnpm typecheck 0
의존: 없음

### I02 관리자 설정 AI 탭의 영수증 판독 모델 카드
상태: 통과
모드: 경량
범위: apps/web/app/admin/settings/ExpenseOcrModelSettings.tsx (신규), apps/web/app/admin/settings/page.tsx, apps/web/lib/admin/settings-tab.ts, apps/web/lib/admin/settings-tab.test.ts, apps/web/lib/terms/expense.ts, apps/web/app/admin/settings/ModelSelectField.tsx, apps/web/components/ui/ModelPickerModal.tsx, apps/web/lib/terms/ai-key.ts, apps/web/lib/expense/ocr-model.ts, apps/web/lib/expense/ocr-model.test.ts, apps/web/app/admin/settings/actions.ts
감사 기준:
- 카드가 AI 탭에 서고 검색어 「영수증」 「OCR」 「판독」으로 찾힘 (settings-tab 시험 통과)
- 고를 목록은 저장된 Gemini 키로 받은 모델 목록, 맨 앞에 「공통 모델 따름」, 지금 실제로 쓰이는 모델을 함께 보임
- 문구는 lib/terms, pnpm typecheck 0, product-copy 와 native-dialog 시험 통과
- 실브라우저: 관리자로 모델을 골라 저장, 새로고침 뒤 유지, 비우면 공통 모델로 돌아감
의존: I01

### I03 모델별 판독 시간 실측과 실제 판독 확인
상태: 통과
모드: 경량
범위: .loop/PLAN.expense4.md
감사 기준:
- 같은 영수증 이미지 3장 이상으로 후보 Gemini 모델 각각의 판독 시간과 결과 칸 채움 수를 잼, 저장 없이 (운영 수치 4/125/162 그대로)
- 실브라우저나 CLI 로 설정한 모델이 실제 판독 호출에 쓰인 것을 ai 사용 기록의 model 칸으로 확인
- 설정은 실측 전 값으로 되돌림
의존: I02
실측 결과 (2026-12-24):
- 원인: 공통 모델 gemini-3-flash-preview 가 할당량 초과(429)일 때 판독마다 503 을 내는 사슬 모델 넷을 거친 뒤 lite 가 받음
- 같은 영수증 4장 직접 호출 평균: gemini-3.1-flash-lite 1378ms, gemini-3.5-flash-lite 1614ms, gemini-flash-lite-latest 2026ms, gemini-3.1-flash-lite-preview 2017ms, 채운 칸 수 네 모델 같음 (8/6/5/6), flash 계열 다섯은 그 시각 429 또는 503
- 화면 실측: gemini-3.1-flash-lite 로 저장 뒤 판독 기록(ai_llm_calls, expense/receipt-ocr) model 칸 gemini-3.1-flash-lite, 지연 1487ms 1754ms, 공통 모델 따름 때 gemini-3-flash-preview 2391ms
- 설정은 실측 뒤 칸 없음으로 원복, 수치 4/125/163 (163 은 실측 전부터)

## 종합 감사
- (미작성)

## 변경 이력
- v0.1.0 (2026-12-24) 최초 작성 (ins_0639)
- v0.1.1 (2026-12-24) 실측에서 기본 select 가 picker-standard 가드와 판독에 못 쓰는 모델 노출로 걸림, 공급자 카드와 같은 ModelSelectField 모달로 바꾸고 acceptModel 거르기와 서버 거절 추가, 공용 모달의 이모지와 하드코딩 문구도 옮김 (I02 범위 확장) (audit:I02)
