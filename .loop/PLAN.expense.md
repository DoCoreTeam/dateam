# PLAN newAX: 영수증 정산(DARA)을 teamda 기능으로 붙이고 기존 기록을 김도현 계정으로 옮긴다
플랜 ID: P0191
플랜 버전: v0.1.2
상태: 진행중
지시: ins_0587
목표 버전: v0.11.117
푸시: 모음
작성: 2026-12-21
시작 커밋: 1205eccb

## 목표
- teamda 안에서 영수증 사진·PDF 를 올리면 AI 가 날짜 업체 금액 부가세 카드를 읽고, 검토 뒤 정산서 엑셀과 영수증 ZIP 을 받는다 (DARA 기능 그대로)
- 데이터는 사용자별로 나뉜다, 남의 영수증은 목록 이미지 다운로드 어디서도 안 보인다
- 관리자가 접근 권한 화면에서 영수증 정산을 사람·조직별로 열고 닫는다
- DARA 의 기존 기록(정산 4건 영수증 125건 이미지 162장)이 김도현 계정으로 옮겨져 그대로 보인다
- 웹의 모든 동작이 teamda CLI 로도 된다

## 범위 밖
- DARA 의 사용자별 AI 키와 모델 설정 화면, OpenAI gpt-4o 경로 (teamda 공용 AI 설정을 씀)
- DARA 에서 화면에 안 쓰이던 코드: 칸반 보드, 추천 API, 누락 대조(checker)
- DARA 생성 파일 602개 이전, 정산서는 DB 와 이미지로 다시 만들 수 있어 옮기지 않음

## 완료 정의
- pnpm typecheck, pnpm test, pnpm build 통과
- cli-parity 검사 통과, docs/cli/02-기능대응표.md 와 openapi.json 과 CLI spec 갱신
- 새 표 전부 RLS 켜짐, user_id = auth.uid() 정책
- 사용자 노출 문자열은 lib/terms 경유, 브라우저 기본 대화상자 없음
- AI 키는 env 추가 없이 teamda 공용 키(resolveProviderKey) 사용
- 운영 DB 에서 김도현 계정 영수증 125건과 정산 4건 확인, 실브라우저로 업로드 검토 생성 다운로드 확인

## 참조
- 기능 명세 scratchpad dara-spec.md (DARA 원본 분석, 프롬프트 원문 포함)
- teamda 관례 scratchpad teamda-conv.md
- apps/web/lib/crm/services/card-read.ts (이미지 AI 호출 예), apps/web/lib/gpu/evidence-store.ts (드라이브 저장 예)
- apps/web/lib/access/surfaces.ts, apps/web/lib/actions/defs, scripts/cli/gen.mjs

## 항목

### I01 영수증 정산 표와 RLS
상태: 통과
모드: 경량
범위: supabase/migrations/335_expense_receipts.sql (신규)
감사 기준:
- 보안: 표 셋(expense_settlements expense_receipts expense_ocr_cache) 모두 ENABLE ROW LEVEL SECURITY, 정책은 authenticated 대상 user_id = (select auth.uid())
- pnpm --filter web exec node --test --experimental-strip-types lib/policy/rls-baseline.test.ts 통과
- 운영 DB 에 적용 후 pg_tables 에서 세 표 rowsecurity = true
의존: 없음

### I02 영수증 정산 규칙 함수
상태: 통과
모드: 경량
범위: apps/web/lib/expense/rules.ts (신규), apps/web/lib/expense/rules.test.ts (신규), apps/web/package.json
감사 기준:
- content_key 날짜 정규화 BIN 카드 판정 분류 파일명 변환이 명세 예시와 같은 값을 냄 (시험 통과)
- 시험이 apps/web/package.json test 줄에 등재됨
- 보안: 해당 없음 근거 기록 (순수 함수, 저장 창구 외부값 없음)
의존: 없음

### I03 영수증 OCR 과 이미지 저장
상태: 통과
모드: 중량
범위: apps/web/lib/expense/ocr.ts (신규), apps/web/lib/expense/storage.ts (신규), apps/web/lib/ai/actor.ts, apps/web/types/database.ts
감사 기준:
- 보안: AI 키는 resolveProviderKey('gemini') 만 씀, ai-actor ai-key-source vendor-call-baseline 시험 통과
- 같은 이미지 해시는 캐시에서 돌려주고 AI 를 다시 부르지 않음 (시험 또는 코드 근거)
- 이미지는 드라이브 AX사업본부/영수증정산 에 올라가고 DB 에는 파일 id 만 남음
의존: I01, I02

### I04 정산서 엑셀과 ZIP 생성
상태: 통과
모드: 경량
범위: apps/web/lib/expense/excel.ts (신규), apps/web/lib/expense/excel.test.ts (신규), apps/web/package.json
감사 기준:
- 시트 전체와 월별(YYYYMM), 헤더 12칸과 열 너비, 수식 주입 방지 작은따옴표가 명세와 같음 (시험 통과)
- ZIP 에 정산서 엑셀과 YYYY-MM 폴더별 변환 파일명 이미지가 들어감 (시험 통과)
- 보안: 수식 주입 방지 확인
의존: I02

### I05 영수증 정산 창구와 CLI
상태: 통과
모드: 중량
범위: apps/web/app/api/expense/ (신규), apps/web/lib/expense/service.ts (신규), apps/web/lib/actions/defs/work.ts, apps/web/lib/actions/generated/, packages/teamda-cli/src/generated/spec.json, docs/cli/02-기능대응표.md
감사 기준:
- 보안: 모든 라우트가 로그인 사용자를 확인하고 canOpen 또는 canWrite('/expense') 를 거침, api-auth-surface export-gate 시험 통과
- 보안: 이미지와 다운로드는 본인 소유 행일 때만 줌 (RLS 클라이언트로 조회)
- node --experimental-strip-types scripts/cli-parity-check.mjs 통과, gen --check 최신
- 업로드는 multipart 와 JSON(dataBase64) 둘 다 받아 CLI 로 영수증을 올릴 수 있음
의존: I03, I04

### I06 메뉴와 접근 권한
상태: 통과
모드: 중량
범위: apps/web/lib/access/surfaces.ts, apps/web/lib/nav/menu.ts, apps/web/app/(member)/expense/layout.tsx (신규), apps/web/lib/terms/expense.ts (신규)
감사 기준:
- 보안: 권한 없는 사용자는 /expense 에서 AccessDenied, 관리자 접근 권한 화면 목록에 영수증 정산이 뜸
- access-surface menu-placement decide 시험 통과
의존: I05

### I07 영수증 정산 화면
상태: 통과
모드: 경량
범위: apps/web/app/(member)/expense/ (신규), apps/web/components/expense/ (신규)
감사 기준:
- 대시보드 OCR 업로드 검토 정산서 생성 완료 다운로드 영수증 목록 수정 삭제 리뷰 모드가 화면에서 이어짐
- product-copy native-dialog route-census 시험 통과
- 빈 상태 로딩 오류 권한 없음을 구분해 보임
- 보안: 클라이언트에서 supabase 쓰기 없음 (cli-parity 검사)
의존: I06

### I08 DARA 기존 기록을 김도현 계정으로 옮김
상태: 통과
모드: 중량
범위: scripts/expense/migrate-dara.mjs (신규)
감사 기준:
- 보안: 운영 데이터 쓰기는 새 표에만, 기존 표는 건드리지 않음, 다시 돌려도 중복이 안 생김(image_hash 기준)
- 운영 DB 에서 김도현 user_id 로 정산 4건 영수증 125건 OCR 캐시 162건
- 이미지 162장이 드라이브에 올라가고 각 행에 파일 id 가 있음
의존: I05

### I09 업데이트 내역과 문서
상태: 통과
모드: 경량
범위: apps/web/lib/changelog/entries.ts, docs/cli/02-기능대응표.md
감사 기준:
- version-rule changelog-grouping 시험 통과
- 보안: 해당 없음 근거 기록
의존: I07, I08

### I09a 보안 보강 (리뷰 H1 H3 M1 M2 M6 M7)
상태: 통과
모드: 중량
범위: supabase/migrations/336_expense_rls_hardening.sql (신규), apps/web/lib/expense/storage.ts, apps/web/lib/expense/ocr.ts, apps/web/app/api/expense/scan/route.ts, apps/web/app/api/expense/images/[hash]/route.ts
감사 기준:
- 보안: authenticated 가 expense_ocr_cache 에 쓰지 못함(insert update delete 회수), 캐시 쓰기는 서버만, 사용자 토큰으로 drive_file_id PATCH 가 거부됨을 실측(S6 일부러 깨 보기)
- 보안: 남의 settlement_id 로 영수증 insert 가 정책에서 거부됨
- 보안: readReceiptImage 는 영수증정산 폴더 아래 파일만 읽음, 이미지 응답에 sandbox CSP 와 no-store
- 업로드는 Content-Length 를 먼저 보고 끊음, 매직 바이트 검사, 한도 상수 하나
의존: I09

### I09b 리뷰 결함 수정 (카드번호 덮어쓰기 HEIC 거절 ZIP 이름 충돌 등)
상태: 통과
모드: 경량
범위: apps/web/lib/expense/service.ts, apps/web/lib/expense/excel.ts, apps/web/components/expense/receipts/ReceiptEditForm.tsx, apps/web/components/expense/upload/ (useUploadFlow upload-logic ScanReviewTable)
감사 기준:
- 영수증 하나를 고치면 그 영수증의 카드번호만 바뀜
- HEIC WEBP 가 서버까지 받아지고, 4MB 넘는 사진은 올리기 전에 줄여 Vercel 본문 한도에 안 걸림
- 여러 정산을 고른 ZIP 에서 같은 이름 이미지가 덮이지 않음 (시험)
- 이미지 읽기 실패 건수를 사용자에게 알리고 동시 읽기 상한이 있음
의존: I09

### I09c 전체 시험 회귀 (사이드바 기준과 드롭다운 기준)
상태: 통과
모드: 경량
범위: apps/web/lib/nav/menu.ts, apps/web/lib/nav/menu.test.ts, apps/web/lib/access/load.test.ts, apps/web/lib/ui/picker-standard.test.ts
감사 기준:
- 메뉴 표(canSeeNav)가 /expense 를 관리자 전용으로 보아 접근 판정과 갈리지 않음
- load menu picker-standard 시험 통과
- 보안: 메뉴에 그릴지만 정함, 실제 차단은 expense layout 의 canOpen (해당 줄 확인)
의존: I09b

### I10 실브라우저 확인
상태: 통과
모드: 경량
범위: 없음 (확인만)
감사 기준:
- 김도현 계정으로 영수증 목록 125건, 이미지 보기, 정산서 엑셀 ZIP 다운로드가 실브라우저에서 됨
- 영수증 한 장 업로드부터 검토 저장 정산서 생성까지 실브라우저에서 됨
- 권한 없는 계정이 /expense 에서 막힘
의존: I09a, I09b, I09c

## 종합 감사
- (전 항목 통과 후 기록)

## 변경 이력
- v0.1.0 (2026-12-21) 최초 작성 (ins_0587)
- v0.1.1 (2026-12-22) 독립 보안 리뷰 HIGH 3(드라이브 파일 id 위조로 회사 드라이브 임의 읽기 등)과 코드 리뷰 HIGH 2(카드번호 덮어쓰기, HEIC 거절)를 고칠 항목 둘 추가 (audit:I09)
- v0.1.2 (2026-12-22) 종합 감사 pnpm test 에서 4건 실패(사이드바 기준 3, 드롭다운 기준 1), 메뉴 추가에 따른 기준 갱신 항목 추가 (audit:I10)
