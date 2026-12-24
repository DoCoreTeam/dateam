# PLAN newAX: 영수증 정산 받기 단추가 내보내기 권한을 따르게
플랜 ID: P0193
플랜 버전: v0.1.1
상태: 진행중
지시: ins_0633
목표 버전: v0.11.119
푸시: 즉시
작성: 2026-12-24
시작 커밋: 3a536b13

## 목표
- 내보내기가 막힌 사람에게 엑셀 ZIP 받기 단추가 꺼진 채 이유와 함께 보임, 누른 뒤에야 막혔음을 아는 일이 없음

## 범위 밖
- 창구 판정 변경 없음 (이미 canExport 로 403, 실측 2026-12-24)
- 다른 메뉴의 받기 단추

## 완료 정의
- pnpm typecheck, pnpm test, pnpm build 통과
- 사용자 노출 문자열은 전부 lib/terms 키
- 실브라우저에서 보기만 부여(쓰기 내보내기 차단) 계정으로 목록 선택 받기, 줄 받기, 정산 현황 다시 받기 단추가 꺼지고 이유가 보임, 내보내기 허용이면 켜짐

## 참조
- LOOP.md 9절 F-N (단추를 감추는 것으로 권한 검증을 대신하지 않음, 창구는 그대로 막음)
- apps/web/lib/access/guard.ts canExport

## 항목

### I01 받기 단추를 canExport 로 끄고 이유 보이기
상태: 통과
모드: 경량
범위: apps/web/app/(member)/expense/page.tsx, apps/web/app/(member)/expense/receipts/page.tsx, apps/web/components/expense/receipts/ReceiptsClient.tsx, apps/web/components/expense/receipts/receipt-columns.tsx, apps/web/components/expense/dashboard/RecentSettlements.tsx, apps/web/lib/terms/expense-list.ts, apps/web/components/expense/receipts/receipts-access.test.ts
감사 기준:
- 보안: 창구 쪽 canExport 403 은 그대로 (receipts-access 시험이 export 창구의 canExport 줄을 봄), 화면은 단추만 끔
- node --test receipts-access.test.ts 통과, 받기 단추를 canExport 없이 되돌리면 실패 (S6)
- pnpm typecheck 0
- 실브라우저: 보기만 부여 계정에서 선택 엑셀 ZIP, 줄 엑셀 ZIP, 정산 현황 다시 받기가 disabled 이고 title 에 내보내기 이유, 내보내기 허용이면 켜짐
- 정산 현황 빈 상태의 올리기 링크는 쓰기 권한이 있을 때만 (영수증 목록 빈 상태와 같은 규칙, 실측에서 함께 찾음)
의존: 없음

## 종합 감사
- (전 항목 통과 후 기록)

## 변경 이력
- v0.1.0 (2026-12-24) 최초 작성 (ins_0633), 실측에서 찾은 결함 (보기만 계정의 받기 단추가 켜진 채 403)
- v0.1.1 (2026-12-24) I01 에 정산 현황 빈 상태 올리기 링크의 쓰기 권한 기준 추가 (실측에서 함께 찾음, 범위 파일 그대로) (audit:I01)
