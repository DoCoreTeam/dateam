# PLAN newAX: 알려 드리기만 한 문제를 고쳐 없애기
플랜 ID: P0196
플랜 버전: v0.1.2
상태: 진행중
지시: ins_0650
목표 버전: v0.11.126
푸시: 즉시
작성: 2026-12-24
시작 커밋: 0d62fbbe

## 목표
- 지난 보고에서 「알아 두실 것」 「범위 밖」으로 넘긴 결함을 고쳐 없앰
- AI 사용 기록이 실제로 답한 모델을 적고, 죽은 예비 모델을 판독마다 다시 거치지 않음
- 동시에 많이 보내도 AI 분당 한도를 넘지 않음, 영수증 정산 서버의 남은 약점 4건 제거, 화면 문구 중복과 대비 미달 제거

## 범위 밖
- 다른 세션 파일(.loop/PLAN.P0183.md, newplan/, docs/cli/teamda-CLI 리포트)
- heic-to 사용권(LGPL-3.0) 판단은 코드 결함이 아님

## 완료 정의
- pnpm typecheck, pnpm lint, pnpm test, pnpm build 통과
- 화면 문구는 lib/terms
- 실브라우저로 모델 카드, classic 테마 대비, 영수증 올리기 판독 확인

## 참조
- LOOP.md 7절 9절, docs/policy/security.md

## 항목

### I01 AI 호출 기록에 실제로 답한 모델, 죽은 예비 모델 잠시 건너뛰기
상태: 대기
모드: 중량
범위: apps/web/lib/ai/gemini-call.ts, apps/web/lib/ai/ (기록과 관문 모듈), apps/web/lib/ai/*.test.ts
감사 기준:
- 보안: 외부 API 응답(상태코드)만 읽고 키와 본문을 기록하지 않음, 건너뛰기 기억은 서버 메모리이고 사용자 입력으로 바뀌지 않음
- 시험: 사슬 첫 모델이 404/503 이고 둘째가 답하면 기록 model 칸이 둘째 모델
- 시험: 404/503 을 낸 모델은 정해진 시간 동안 다음 호출의 사슬에서 빠지고, 사슬이 모두 빠지면 원래 사슬로 부름
- pnpm typecheck 0, lib/ai 시험 통과
의존: 없음

### I02 동시 호출이 AI 분당 한도를 넘지 않게
상태: 대기
모드: 중량
범위: apps/web/lib/ai/budget.ts, apps/web/lib/ai/budget-gate.ts, apps/web/lib/ai/guarded-call.ts, apps/web/lib/ai/*.test.ts, apps/web/lib/rfp/ai/gateway.ts, apps/web/lib/trading/gate/measure.ts, supabase/migrations/338_ai_budget_reservations.sql (신규)
감사 기준:
- 보안: 한도 판정은 서버에서만, 사용자가 우회할 입력 없음
- 시험: 분당 한도 5 에서 동시에 8번 부르면 5번만 통과하고 3번은 분당 거절
- 예약은 DB 함수가 잠금 안에서 세고 적어 인스턴스가 여럿이어도 넘지 않음, 표는 같은 판에서 RLS 켬, 함수는 search_path 고정, anon authenticated public 실행 권한 없음
- RFP 게이트웨이도 같은 예약 경로
- pnpm typecheck 0, budget 시험 통과
의존: I01

### I03 영수증 정산 서버의 남은 약점 4건
상태: 통과
모드: 중량
범위: apps/web/lib/expense/service.ts, apps/web/lib/expense/service-shape.ts, apps/web/lib/expense/service-shape.test.ts, apps/web/lib/terms/expense.ts, apps/web/app/api/expense/receipts/ (route.ts, [id]/route.ts, export/route.ts), apps/web/lib/expense/rules.ts, apps/web/lib/expense/rules.test.ts, apps/web/components/expense/receipts/receipt-filter.ts, receipt-filter.test.ts, ReceiptEditForm.tsx, apps/web/components/expense/upload/ScanRowEditor.tsx
감사 기준:
- 보안: 권한 판정 바뀌지 않음, 붙이는 도중 지운 영수증은 정확한 문구로 거절
- 이름 다시 매기기 실패를 남기지 않고 다시 시도하거나 정산서 만들기를 실패로 돌려줌 (조용히 넘어가지 않음)
- 법인 판정은 같음 비교 (「법인카드」 「법인」 만 법인), 시험
- 한 요청에서 로그인 사용자 조회 한 번
- service-shape 시험 통과, typecheck 0
의존: 없음

### I04 모델 선택 문구 중복과 classic 테마 회색 글자 대비
상태: 대기
모드: 경량
범위: apps/web/app/admin/settings/ModelSelectField.tsx, apps/web/lib/terms/ai-key.ts, apps/web/app/globals.css, apps/web/lib/ui/expense-contrast.test.ts
감사 기준:
- 카드에 「모델 선택」이 한 번만 보임
- classic 테마 text-faint text-muted 가 배경 위 4.5:1 이상 (대비 시험)
- product-copy, 대비 시험 통과, typecheck 0
의존: 없음

### I05 실브라우저 확인과 마무리
상태: 대기
모드: 경량
범위: .loop/PLAN.expense6.md
감사 기준:
- 로컬 운영 판: 설정 카드 문구 한 번, classic 테마 글자 대비 실측, 영수증 판독 한 장 기록 model 칸이 실제 모델, 콘솔 오류 0
- 운영 수치 원복 (정산 영수증 캐시 미생성)
의존: I01, I02, I03, I04

## 종합 감사
- (전 항목 통과 후 기록)

## 변경 이력
- v0.1.0 (2026-12-24) 최초 작성 (ins_0650)
- v0.1.1 (2026-12-24) I02 예약이 인스턴스 메모리라 운영 다중 인스턴스에서 새고 RFP 게이트웨이가 예약을 안 거침, DB 원자 예약과 마이그레이션 338 추가 (audit:I02)
- v0.1.2 (2026-12-24) I03 범위에 user.id 를 넘기는 라우트 셋과 법인 판정을 쓰는 화면 모듈 넷 추가, I04 범위를 실제 파일로 (audit:I03)
