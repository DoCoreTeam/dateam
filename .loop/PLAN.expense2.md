# PLAN newAX: 영수증 정산 운영 결함 수정과 전수 재검수
플랜 ID: P0192
플랜 버전: v0.1.0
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
상태: 대기
모드: 경량
범위: apps/web/components/expense, apps/web/app/(member)/expense, apps/web/lib/terms/expense*.ts
감사 기준:
- 세 화면 PageHeader 에 description 이 있고 탭 셋에 title 설명이 있음
- 아이콘만 있거나 뜻이 짧은 단추 전부에 title 또는 aria-label 이 있음 (rg 로 0건 확인)
- 보안: 해당 없음 근거 기록 (문구만)
의존: 없음

### I04 원본 대조 감사에서 나온 결함 수정
상태: 대기
모드: 경량
범위: apps/web/components/expense, apps/web/lib/expense, apps/web/lib/terms/expense*.ts, apps/web/app/api/expense
감사 기준:
- 감사 에이전트 세 보고(원본 대조, UI, AI 경로)의 HIGH 이상 결함이 전부 고쳐졌거나 의도로 갈라 사유를 적음
- 보안: app/api 를 건드리면 인증 장치 호출과 소유자 확인을 그대로 둠, api-auth-surface 가드 통과
- pnpm test 관련 시험 통과
의존: I01, I02, I03

### I05 AI 판독 실측
상태: 대기
모드: 중량
범위: 코드 변경 없음 (실측 기록만 PLAN 에)
감사 기준:
- 운영 키로 PNG, JPEG, .png 이름의 JPEG, PDF, WEBP 를 판독해 업체명과 금액이 나옴, 결과 기록
- 키가 없거나 판독 실패 때 사용자에게 읽히는 오류 문구가 나옴
- 보안: 시험 데이터(캐시 줄, 드라이브 파일)를 지우고 운영 수치가 4/125/162 그대로
의존: I02, I04

### I06 접근권한 재실측
상태: 대기
모드: 중량
범위: 코드 변경 없음 (실측 기록만 PLAN 에)
감사 기준:
- 권한 없는 member 는 화면 막힘, 메뉴 숨김, API 403
- 관리자가 그 사람에게 부여하면 메뉴가 보이고 화면이 열리고 자기 영수증만 보임, 부여를 지우면 다시 막힘
- 보안: 시험 부여와 시험 계정 상태를 원래대로 되돌림
의존: I04

### I07 실브라우저 전 화면 확인
상태: 대기
모드: 경량
범위: 코드 변경 없음
감사 기준:
- 로컬 운영 판에서 세 화면, 업로드 전 과정, 실패 배너, 중복 배너, 알림, 검토 모드, 편집, 삭제를 밝은 테마와 어두운 테마로 보고 스크린샷 확인
- 콘솔 오류 0
- 보안: 해당 없음 근거 기록
의존: I05, I06

## 종합 감사
- (전 항목 통과 후 기록)

## 변경 이력
- v0.1.0 (2026-12-23) 최초 작성 (ins_0608)
