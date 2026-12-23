# PLAN newAX: 영수증 정산 운영 결함 수정과 전수 재검수
플랜 ID: P0192
플랜 버전: v0.1.2
상태: 진행중
지시: ins_0608
목표 버전: v0.11.118
푸시: 즉시
작성: 2026-12-23
시작 커밋: 03d3c0aa

## 목표
- 영수증 정산 화면의 모든 글자와 상태가 밝은 테마와 어두운 테마에서 읽히고, 메뉴와 단추마다 무엇을 하는지 설명이 보인다
- 원본 DARA 가 받던 파일(확장자와 내용이 다른 이미지 포함)을 그대로 받고 AI 판독이 실제로 돈다
- 원본 DARA 대비 빠진 기능과 나빠진 사용성을 전수 대조해 고치고, 접근권한을 다시 실측한다

## 범위 밖
- 영수증 정산 밖의 화면 수정 (공용 부품을 고쳐야 할 때만 예외로 하고 사유를 적음)

## 완료 정의
- pnpm typecheck, pnpm lint, pnpm test, pnpm build 통과
- 사용자 노출 문자열은 전부 lib/terms 키 사용
- 실브라우저로 세 화면 전부와 업로드 전 과정, 오류 상태를 보고 스크린샷으로 확인
- 권한 없는 계정과 권한을 받은 계정을 실측

## 참조
- LOOP.md 9절 U-N F-N
- apps/web/app/globals.css 상태 색 토큰 (--danger 글자, --danger-bg 배경, --danger-fg 는 진한 배경 위 글자)
- 원본 /private/tmp/claude-501/s/887388111984/scratchpad/dara/dara-tool

## 항목

### I01 상태 색 대비 수정과 가드
상태: 통과
모드: 경량
범위: apps/web/components/expense/upload/upload.module.css, apps/web/lib/ui/expense-contrast.test.ts (신규), apps/web/package.json
감사 기준:
- rg -n -- "-fg\)" apps/web/components/expense 결과에서 연한 *-bg 와 같은 규칙에 쓰인 *-fg 0건
- 신규 가드 pnpm test 통과, 일부러 .bannerDanger 를 --danger-fg 로 되돌리면 실패 (S6)
- 보안: 해당 없음 근거 기록 (CSS 만 바뀜, 새 데이터 창구 외부 값 없음)
의존: 없음

### I02 업로드 파일 형식을 내용으로 판정
상태: 통과
모드: 중량
범위: apps/web/app/api/expense/scan/route.ts, apps/web/lib/expense/sniff.ts (신규), apps/web/lib/expense/sniff.test.ts (신규), apps/web/package.json
감사 기준:
- .png 이름의 JPEG 바이트가 image/jpeg 로 판정되어 통과, 이미지가 아닌 바이트(텍스트, exe 머리)는 422
- 보안: 허용 형식 여섯 밖의 내용은 여전히 거절, 확장자가 아니라 내용이 AI 와 드라이브로 가는 형식을 정함, 일부러 판정을 확장자 기준으로 되돌리면 시험 실패 (S6)
- pnpm test sniff 통과
의존: 없음

### I03 메뉴 탭 단추 설명과 툴팁
상태: 통과
모드: 경량
범위: apps/web/components/expense, apps/web/app/(member)/expense, apps/web/lib/terms/expense*.ts
감사 기준:
- 세 화면 PageHeader 에 description 이 있고 탭 셋에 한 줄 설명(sub)이 보임
- 아이콘만 있거나 뜻이 짧은 단추 전부에 title 또는 aria-label 이 있음 (rg 로 0건 확인)
- 보안: 해당 없음 근거 기록 (문구만)
의존: 없음

### I04 원본 대조 감사에서 나온 결함 수정
상태: 취소 (I03a I04a I04b I04c I04d I04e 로 나눔, 감사 보고 셋의 결함 51건이 한 항목으로 감사 불가)
모드: 경량
범위: apps/web/components/expense, apps/web/lib/expense, apps/web/lib/terms/expense*.ts, apps/web/app/api/expense
감사 기준:
- 감사 에이전트 세 보고(원본 대조, UI, AI 경로)의 HIGH 이상 결함이 전부 고쳐졌거나 의도로 갈라 사유를 적음
- 보안: app/api 를 건드리면 인증 장치 호출과 소유자 확인을 그대로 둠, api-auth-surface 가드 통과
- pnpm test 관련 시험 통과
의존: I01, I02, I03

### I03a 안내 글자와 경고 성공 글자 대비
상태: 통과
모드: 경량
범위: apps/web/app/globals.css, apps/web/components/expense (CSS 모듈), apps/web/lib/ui/expense-contrast.test.ts
감사 기준:
- 안내와 경고 문장에 --text-faint 를 쓰는 규칙 0건, 경고 성공 글자는 4.5:1 이상 토큰(--warning-text, --success-text)
- 가드가 --text-faint 안내문과 --warning 글자를 잡고 S6 확인
- 보안: 해당 없음 근거 기록
의존: I01

### I04a 리뷰 모드 결함 (닫기, PDF, 단축키, 안내)
상태: 통과
모드: 경량
범위: apps/web/components/expense/receipts/ReviewModal.tsx, apps/web/components/expense/receipts/review.module.css, apps/web/lib/terms/expense-list.ts
감사 기준:
- X 와 바깥 클릭은 창을 닫고 Esc 는 이미지를 먼저 닫음, 이미지 닫기 단추가 따로 있음
- PDF 영수증이 리뷰 모드에서 보임, Esc 안내가 상태에 맞음, Ctrl 또는 Cmd+Enter 가 창 어디서나 됨
- 보안: PDF 는 blob 주소로만 띄우고 images 창구의 sandbox 머리는 그대로
의존: I03

### I04b 올리기 검토 화면 결함 (칸, 안내, 문구, 원본 자동 보기)
상태: 통과
모드: 경량
범위: apps/web/components/expense/upload (ScanReviewTable ScanRowEditor ReviewStep ReceiptLightbox StepIndicator ScanProgress UploadDoneStep), apps/web/components/expense/receipts/ReceiptEditForm.tsx, apps/web/lib/terms/expense-upload.ts
감사 기준:
- 검토 표에 파일명이 보이고 카드 구분이 CardPill, 행을 펼치거나 저장 후 다음이면 원본이 뜸
- 안내 문구가 placeholder 가 아니라 칸 아래 글로 늘 보이고 두 편집 칸의 이름이 EXPENSE_FIELD 로 같음
- 화면에 HTTP 상태 번호, 느낌표, 「클릭 시」 같은 메모 말 0건, product-copy 가드 통과
- 보안: 해당 없음 근거 기록 (화면 문구와 표시만)
의존: I03

### I04c HEIC 와 큰 PDF 변환, 한 번에 올린 파일 안 중복
상태: 통과
모드: 경량
범위: apps/web/components/expense/upload/api-client.ts, apps/web/components/expense/upload/upload-logic.ts, apps/web/components/expense/upload/upload-logic.test.ts, apps/web/components/expense/upload/useUploadFlow.ts, apps/web/package.json, pnpm-lock.yaml
감사 기준:
- HEIC 는 브라우저에서 JPEG 로 바꿔 올려 썸네일과 원본 보기가 Chrome 에서 보임
- 4MB 넘는 PDF 는 쪽을 JPEG 로 이어 붙여 올리고, 크기 안내가 실제 상한과 같음
- 같은 사용일시와 금액 둘은 한 번에 올린 파일 안에서도 중복으로 잡힘, 시험 통과
- 보안: 변환은 브라우저 안에서만, 서버 형식 판정(I02)은 그대로
의존: I02

### I04d AI 판독 경로 결함
상태: 통과
모드: 중량
범위: apps/web/lib/ai/gemini-call.ts, apps/web/lib/expense/ocr.ts, apps/web/lib/expense/ocr-parse.ts, apps/web/lib/expense/ocr.test.ts, apps/web/lib/expense/service.ts, apps/web/lib/actions/defs/work.ts, apps/web/lib/actions/generated, docs/cli/02-기능대응표.md
감사 기준:
- 이미지 자체 오류(400 입력 문구)는 모델을 돌리지 않고 「파일을 읽을 수 없습니다」로 끝남, 차단 응답은 차단 사유로 끝남, 응답 조각을 전부 이음
- 분당 한도 429 는 한 번 기다렸다 다시 부름, 생각 모드 전용 모델은 생각을 켜고 다시 부름
- 빈 판독 결과는 실패로 보고 캐시에 안 넣음, 다시 읽기(캐시 건너뛰기)가 웹과 CLI 둘 다 됨
- 보안: 다시 읽기도 canWrite 와 본인 user_id 로만 캐시를 덮음, 회의노트 CI 의 기존 시험 통과
의존: I02

### I04e 목록 전체 선택과 쓰기 권한 화면 반영
상태: 통과
모드: 중량
범위: apps/web/components/expense/receipts/ReceiptsClient.tsx, apps/web/app/(member)/expense, apps/web/components/expense/upload/UploadClient.tsx, apps/web/lib/terms/expense-list.ts
감사 기준:
- 거른 목록 전체 선택 후 엑셀 ZIP 받기가 50건 넘어서 됨
- 읽기 권한만 있으면 올리기 고치기 지우기 단추가 꺼지고 이유가 보임
- 보안: 화면에서 끄는 것과 별개로 창구는 canWrite 로 그대로 막힘 (403 실측)
의존: I03, I04a

### I04f AI 분당 한도에 걸린 판독 줄 자동 재시도와 한도 문구
상태: 통과
모드: 경량
범위: apps/web/lib/ai/budget.ts, apps/web/lib/ai/budget.test.ts, apps/web/lib/expense/ocr.ts, apps/web/lib/expense/service.ts, apps/web/components/expense/upload (api-client.ts upload-logic.ts upload-logic.test.ts useUploadFlow.ts ScanProgress.tsx), apps/web/lib/terms/expense-upload.ts
감사 기준:
- 분당 한도 거절은 429 와 reason retryAt, 화면은 그 줄을 실패로 두지 않고 남은 초를 보이며 흐름 전체가 기다렸다 자동으로 다시 보냄, 하루 한도는 기다리지 않음, 시험 통과
- 한도 문구에 「—」와 기능 이름 * 0건, budget.test 통과
- 보안: 한도 판정 값 불변, 새 창구 없음, 응답에 사유와 시각만
의존: I04d

### I04g HEIC 변환이 운영 CSP 에 막혀 멈추는 결함
상태: 대기
모드: 중량
범위: apps/web/components/expense/upload (api-client.ts upload-logic.ts upload-logic.test.ts), apps/web/package.json, pnpm-lock.yaml, apps/web/middleware.ts (필요할 때만), apps/web/lib/policy/security-headers.test.ts
감사 기준:
- 운영 판에서 HEIC 를 올리면 판독까지 가고 썸네일과 원본 보기가 Chrome 에서 보임, 콘솔 CSP 오류 0
- 변환에 제한 시간이 있어 실패하면 그 줄이 읽히는 문구로 실패로 끝남, 다른 줄이 막히지 않음
- 보안: script-src 에 unsafe-eval 을 넣지 않음, 바꾸면 wasm-unsafe-eval 까지만이고 security-headers 가드 통과
의존: I04c

### I04h 실브라우저에서 찾은 화면 결함 (고정 바, 알약 대비, 선택 삭제 알림, hydration)
상태: 대기
모드: 경량
범위: apps/web/components/expense/upload/upload.module.css, apps/web/components/expense/upload/ScanReviewTable.tsx, apps/web/components/expense/receipts/ReceiptsClient.tsx, apps/web/lib/ui/expense-contrast.test.ts, apps/web/lib/terms/expense-list.ts, apps/web/app/globals.css (영수증 정산에 국한한 수정만)
감사 기준:
- 검토 화면 아래 고정 바가 화면 바닥에 붙음 (실측 bottom 이 화면 높이와 같음)
- 검토 표의 경고 성공 알약 글자 4.5:1 이상, 가드가 알약을 보고 S6
- 선택 삭제가 성공하면 건수 알림이 뜸, React 418 원인을 찾아 고치거나 영수증 정산 밖이면 근거를 적음
- 보안: 해당 없음 근거 기록
의존: I04b, I04e

### I05 AI 판독 실측
상태: 통과
모드: 중량
범위: 코드 변경 없음 (실측 기록만 PLAN 에)
감사 기준:
- 운영 키로 PNG, JPEG, .png 이름의 JPEG, PDF, WEBP 를 판독해 업체명과 금액이 나옴, 결과 기록
- 키가 없거나 판독 실패 때 사용자에게 읽히는 오류 문구가 나옴 (깨진 이미지는 400, 형식이 아닌 파일은 422)
- 보안: 시험 데이터(캐시 줄, 드라이브 파일)를 지우고 운영 수치가 4/125/162 그대로
의존: I04c, I04d

### I06 접근권한 재실측
상태: 통과
모드: 중량
범위: 코드 변경 없음 (실측 기록만 PLAN 에)
감사 기준:
- 권한 없는 member 는 화면 막힘, 메뉴 숨김, API 403
- 관리자가 그 사람에게 부여하면 메뉴가 보이고 화면이 열리고 자기 영수증만 보임, 부여를 지우면 다시 막힘
- 보안: 시험 부여와 시험 계정 상태를 원래대로 되돌림
의존: I04e

### I07 실브라우저 전 화면 확인
상태: 대기
모드: 경량
범위: 코드 변경 없음
감사 기준:
- 로컬 운영 판에서 세 화면, 업로드 전 과정, 실패 배너, 중복 배너, 알림, 검토 모드, 편집, 삭제를 기본 테마와 classic 테마로 보고 스크린샷 확인
- 콘솔 오류 0
- 보안: 해당 없음 근거 기록
의존: I05, I06, I04f, I04g, I04h

## 종합 감사
- (전 항목 통과 후 기록)

## 변경 이력
- v0.1.0 (2026-12-23) 최초 작성 (ins_0608)
- v0.1.1 (2026-12-23) 감사 셋(원본 대조 22, 화면 18, AI 경로 11)을 받아 I04 를 여섯 항목으로 나눔, 앱에 어두운 테마가 없어 I07 을 nb classic 두 테마로 고침
- v0.1.1 (2026-12-23) 감사 결과로 I04 를 여섯 항목으로 분할 (audit:I03)
- v0.1.2 (2026-12-23) 실측 I05 I07 에서 찾은 결함으로 I04f I04g I04h 추가, I07 을 그 셋 뒤로 (audit:I07)
