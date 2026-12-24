# PLAN newAX: 정산서 없이 영수증 저장과 미생성 표시
플랜 ID: P0195
플랜 버전: v0.1.3
상태: 진행중
지시: ins_0640
목표 버전: v0.11.123
푸시: 즉시
작성: 2026-12-24
시작 커밋: 7f6dd9f0

## 목표
- 올리기 검토 단계에서 정산서를 만들지 않고 영수증만 저장할 수 있음
- 저장한 영수증은 영수증 목록에 「정산서 미생성」으로 보이고 거를 수 있음
- 목록에서 미생성 영수증을 골라 나중에 정산서를 만들 수 있음
- 웹과 같은 일을 CLI 로도 함

## 범위 밖
- 정산서 지우기 창구 (지금 없음), cascade 를 set null 로 바꾸는 일
- 대시보드 화면 재배치 (미생성 수는 통계 응답과 기존 카드 자리에만)

## 완료 정의
- pnpm typecheck, pnpm lint, pnpm test, pnpm build 통과
- 마이그레이션 337 이 운영에 적용되고 기존 행 수 그대로 (정산 4, 영수증 125, 판독 캐시 162)
- 보안 다섯 줄 0
- 실브라우저: 올리기에서 저장, 목록에 미생성 표시와 거르기, 골라서 정산서 만들기, 만든 뒤 받기까지, 시험 행은 지우고 수치 원복
- teamda work expense receipt-save 와 settlement-create receiptIds 가 CLI 표와 대응표에 있음

## 참조
- 설계 조사 결과 (2026-12-24, 위험 10건): deleteReceipt 의 eq null, findSameSettlement 의 null 키, buildAdHocFiles 와 toReceiptRow 의 이름, 이름 번호 다시 매기기, 동시에 붙이기
- supabase/migrations/336_expense_rls_hardening.sql

## 항목

### I01 settlement_id 를 비울 수 있게 하는 마이그레이션
상태: 통과
모드: 중량
범위: supabase/migrations/337_expense_receipts_unsettled.sql (신규)
감사 기준:
- 보안: insert update 정책의 with check 가 user_id = auth.uid() 이고 settlement_id 가 null 이거나 본인 정산서일 때만, TO authenticated, select delete 정책 그대로
- 운영 적용 뒤 settlement_id is_nullable = YES, settlement_id is null 행 0, 기존 수치 4/125/162 그대로
- lib/policy/rls-baseline.test.ts 통과, 보안 다섯 줄 0
의존: 없음

### I02 서버: 정산서 없이 저장, 저장한 영수증으로 정산서 만들기, null 처리
상태: 통과
모드: 중량
범위: apps/web/lib/expense/service.ts, apps/web/lib/expense/service-shape.ts, apps/web/lib/expense/types.ts, apps/web/app/api/expense/receipts/route.ts, apps/web/app/api/expense/settlements/route.ts, apps/web/lib/expense/service-shape.test.ts (신규), apps/web/components/expense/receipts/receipts-access.test.ts, apps/web/package.json, apps/web/lib/actions/defs/work.ts, apps/web/lib/actions/generated/, docs/cli/02-기능대응표.md, scripts/expense/migrate-dara.mjs
감사 기준:
- 보안: 새 POST /api/expense/receipts 가 getUser 401, canOpen 403, canWrite 403 순서, receipts-access 시험의 쓰기 창구 목록에 들어가고 그 줄을 빼면 실패 (S6)
- receiptIds 와 receipts 를 함께 주면 400, uuid 아니면 400, 이미 정산서에 든 영수증이면 409, 붙이기는 settlement_id is null 조건으로 하고 모자라면 되돌림
- deleteReceipt, findSameSettlement, buildAdHocFiles, toReceiptRow 가 settlement_id null 을 다룸 (시험 또는 실측)
- pnpm typecheck 0, service-shape 시험 통과
의존: I01

### I03 올리기 화면의 정산서 없이 저장
상태: 통과
모드: 경량
범위: apps/web/components/expense/upload/ReviewStep.tsx, apps/web/components/expense/upload/useUploadFlow.ts, apps/web/components/expense/upload/api-client.ts, apps/web/components/expense/upload/upload-logic.ts, apps/web/components/expense/upload/UploadDoneStep.tsx, apps/web/components/expense/upload/upload-logic.test.ts, apps/web/components/expense/upload/UploadClient.tsx, apps/web/components/expense/upload/DuplicateConflictModal.tsx, apps/web/lib/terms/expense-upload.ts
감사 기준:
- 검토 단계에 「정산서 없이 저장 (n건)」 단추, 쓰기 권한 없으면 꺼짐, 중복이면 기존 중복 안내 창, 저장 뒤 초안을 지우고 목록으로 가는 길
- 저장된 중복 판정이 정산서 있는 것과 없는 것 둘 다 잡음 (upload-logic 시험)
- 문구는 lib/terms, product-copy 와 native-dialog 시험 통과
의존: I02

### I04 영수증 목록의 미생성 표시, 거르기, 골라서 정산서 만들기
상태: 통과
모드: 경량
범위: apps/web/components/expense/receipts/receipt-filter.ts, apps/web/components/expense/receipts/receipt-filter.test.ts, apps/web/components/expense/receipts/ReceiptsClient.tsx, apps/web/components/expense/receipts/receipt-columns.tsx, apps/web/components/expense/receipts/api.ts, apps/web/components/expense/receipts/receipts.module.css, apps/web/components/expense/receipts/receipts-access.test.ts, apps/web/lib/terms/expense-list.ts
감사 기준:
- 「정산서 미생성」 알약, 정산서 전체 생성됨 미생성 거르기와 개수 (receipt-filter 시험)
- 「골라서 정산서 만들기」는 쓰기 권한이 있고 고른 줄이 전부 미생성이며 지출내역이 다 있을 때만 켜짐, 아니면 이유, 확인창은 건수와 합계, receipts-access 시험에 단정
- 만든 뒤 목록을 다시 읽고 받기 단추가 켜짐
의존: I02

### I05 CLI, 통계, 실브라우저 확인
상태: 통과
모드: 경량
범위: apps/web/lib/actions/defs/work.ts, apps/web/lib/actions/generated/, docs/cli/02-기능대응표.md, apps/web/lib/expense/service.ts, apps/web/lib/expense/types.ts, apps/web/components/expense/dashboard/StatCards.tsx, apps/web/components/expense/dashboard/dashboard.module.css, apps/web/lib/terms/expense-list.ts, apps/web/components/expense/upload/upload-logic.ts, apps/web/components/expense/upload/upload-logic.test.ts, packages/teamda-cli/src/generated/spec.json
감사 기준:
- work expense receipt-save 가 생성 표와 대응표에 CLI됨, cli gen --check 와 cli-parity 통과
- 통계 응답에 미생성 건수와 금액
- 실브라우저: 저장, 미생성 표시, 거르기, 골라서 만들기, 받기, 시험 행 지우고 4/125/162 원복
의존: I03, I04

## 종합 감사
- (미작성)

## 변경 이력
- v0.1.0 (2026-12-24) 최초 작성 (ins_0640)
- v0.1.1 (2026-12-24) I02 범위에 CLI 정의와 생성물(새 창구가 정의 없이 밀리면 cli-parity 가 깨짐), settlements 창구, 이관 스크립트의 짝 없는 영수증 멈춤(리뷰 MEDIUM) 추가 (audit:I02)
- v0.1.2 (2026-12-24) I03 범위에 UploadClient(중복 창의 그대로 진행 배선), DuplicateConflictModal(주석), I04 범위에 receipts.module.css, receipts-access.test.ts 추가 (audit:I03)
- v0.1.3 (2026-12-24) I05 범위에 정산 현황 미생성 카드(StatCards, css, terms), 실측에서 찾은 다시 읽기 중복 꼬임 수정(upload-logic), CLI 내장 명세 갱신(spec.json) 추가 (audit:I05)
