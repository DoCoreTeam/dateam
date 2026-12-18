# PLAN newAX: 계약 당사자 칸을 회사 정보로 채우고 개발 용역과 제휴 기본 틀을 갖춘다
플랜 ID: P0190
플랜 버전: v0.2.0
상태: 진행중
지시: ins_0583
목표 버전: v0.11.116
푸시: 모음
작성: 2026-12-19
시작 커밋: 67fe16f9

## 목표
- 계약을 만들면 우리 회사 당사자는 회사 설정의 상호 사업자번호 대표자 주소 전화 담당자로, 거래처 당사자는 거래처 기록의 사업자번호 주소로 채워짐
- 개발 용역과 제휴 기본 틀이 필요한 조항을 갖추고, 두 모듈(perf.dev-service, perf.partnership)로도 조립됨
- 조립 뒤에도 당사자 소개가 남고, 대괄호 칸은 manual 이름 그대로 채워지며, 서두와 맺음 문장이 제자리에 있음

## 범위 밖
- 회사 설정 값 자체를 바꾸는 일
- 새 모듈 조항의 법무 승인 (초안으로 넣고 관리자가 승인, 330 과 같은 길)
- 장과장의 참고 스크립트 문안 대조 (받지 못함, 조항은 요청 목록대로 씀)

## 완료 정의
- pnpm typecheck, pnpm lint, pnpm test, pnpm build 통과
- 사용자 노출 문자열은 전부 lib/terms 키 사용
- 웹과 CLI 가 같은 정의로 동작 (openapi 와 spec.json 재생성)

## 참조
- LOOP.md 7절, 9절
- docs/cli/02-기능대응표.md

## 항목

### I01 거래처 기록에 사업자번호와 주소 칸을 더한다
상태: 통과
모드: 경량
범위: supabase/migrations/333_company_biz_fields.sql(신규), apps/web/prisma/schema.prisma, apps/web/lib/crm/services/company.ts, apps/web/lib/actions/defs/crm.ts, apps/web/app/(crm)/crm/companies/
감사 기준:
- 보안: 새 칼럼은 RLS 가 켜진 crm_company 에 더하고 새 창구는 없음, security-count 다섯 줄 0
- crm company get-v1 응답에 bizNo address 가 있고 create update 가 두 값을 저장 (company 시험 통과)
- 회사 만들기 고치기 창과 상세에 두 칸이 보임 (실브라우저)
의존: 없음

### I02 계약 당사자 칸을 회사 설정과 거래처 기록으로 채운다
상태: 통과
모드: 경량
범위: apps/web/lib/crm/services/contract-party.ts, apps/web/lib/crm/services/contract-create.ts, apps/web/lib/crm/services/contract-meta.ts, apps/web/lib/crm/services/setting.ts, apps/web/lib/crm/domain/contract-fields.ts, apps/web/lib/terms/contract-doc.ts
감사 기준:
- 보안: 거래처는 워크스페이스 거름망이 걸린 db 로만 읽음, 회사 설정은 읽기만 함
- 스냅샷에 상호만 넣고 isSelf 당사자를 만들면 사업자번호 대표자 주소 전화 담당자가 회사 설정 값으로 들어감 (contract-party 시험)
- 넘긴 값이 있으면 넘긴 값이 이김, 빈 칸은 저장되고 내보내기에서 400 으로 이름이 나옴
- 회사 설정에 quote.supplier.contact(담당자) 칸이 생김
의존: I01

### I03 대괄호 칸을 manual 이름 그대로 채운다
상태: 통과
모드: 경량
범위: apps/web/lib/crm/services/contract.ts, apps/web/lib/crm/services/contract.test.ts
감사 기준:
- 보안: 칸 이름 꼴과 길이 검사는 그대로, 본문에 없는 이름은 거절
- manual {"용역명":"시험"} 이 blank.용역명 으로 저장되고 내보내기 빈칸 목록에서 빠짐 (시험)
의존: 없음

### I04 조립해도 당사자 소개가 남고 모를 모듈 오류가 목록 명령을 알려 준다
상태: 통과
모드: 경량
범위: apps/web/lib/crm/services/contract-assembly.ts, apps/web/lib/terms/contract-doc.ts, apps/web/lib/crm/services/contract-assembly.test.ts
감사 기준:
- 보안: 해당 없음, 저장 길과 권한은 그대로
- 제목 없는 앞머리 조항(c0)이 조립 결과 맨 앞에 남음 (시험)
- 없는 모듈 400 문구에 crm contract-module list 가 들어감 (시험)
의존: 없음

### I05 서두는 「갑과 을은 ○○에 관하여」, 맺음 문장은 붙임 앞에
상태: 통과
모드: 경량
범위: apps/web/lib/crm/domain/contract-layout.ts, apps/web/lib/crm/domain/contract-paper.ts, apps/web/lib/crm/domain/contract-docx.ts, apps/web/lib/terms/contract-doc.ts, apps/web/lib/crm/domain/contract-layout.test.ts
감사 기준:
- 보안: 해당 없음, escape 길 그대로
- 서두가 「갑과 을은 개발 용역에 관하여 다음과 같이 계약을 체결합니다.」 꼴이고 당사자 이름과 제목 중복이 없음 (시험)
- 끝 조항이 붙임이면 맺음 문장과 서명란이 붙임 앞에 옴, PDF 와 docx 같은 차례 (시험)
의존: 없음

### I05a 항과 호에 들여쓰기를 준다
상태: 통과
모드: 경량
범위: apps/web/lib/crm/domain/contract-layout.ts, apps/web/lib/crm/domain/contract-paper.ts, apps/web/lib/crm/domain/contract-docx.ts, apps/web/lib/crm/domain/contract-layout.test.ts
감사 기준:
- 보안: 해당 없음, 저장 거름망은 그대로이고 내보낼 때 문단 첫 글자로만 판정
- 동그라미 숫자로 시작하는 문단은 왼쪽 34pt 첫 줄 -17pt, 「1. 」 꼴 문단은 왼쪽 56pt 첫 줄 -16pt (PDF CSS 와 docx 문단 속성 시험)
- CT-20261219-04 를 내보내 제5조 항이 조 제목보다 오른쪽, 호가 항보다 오른쪽 (PDF 눈 확인)
의존: I05

### I06 개발 용역과 제휴 모듈, 계약 칸을 더한다
상태: 통과
모드: 경량
범위: supabase/migrations/334_contract_dev_partnership_modules.sql(신규), apps/web/lib/crm/domain/contract-fields.ts, apps/web/lib/terms/contract-doc.ts
감사 기준:
- 보안: 새 표 없음, RLS 켜진 crm_contract_clause crm_contract_module 에 행만 넣음
- crm contract-module list 에 perf.dev-service perf.partnership 이 보임 (DB 조회)
- 새 계약 칸(검수기간 하자보수기간 지체상금률 대금지급일 투입인력 수익배분 정산주기 정산통보일)이 칸 목록에 있음 (시험)
의존: I05

### I07 두 기본 틀을 새 조항으로 발행한다
상태: 통과
모드: 경량
범위: 운영 데이터 crm_contract_template_version (코드 변경 없음)
감사 기준:
- 보안: 해당 없음, 서비스 함수(publishContractTemplate)로만 씀
- 개발 용역 틀에 과업 범위 투입 인력 납품 검수 대금 지급일 하자 보수 지체상금 비밀유지 붙임 조항이 있음 (DB 조회)
- 제휴 틀에 역할 분담 수익 배분 정산 주기 통보일 장부 열람 상표 비독점 조항이 있음, 대괄호 칸 0개
의존: I06

### I08 같은 입력으로 계약을 다시 만들어 확인하고 업데이트 내역을 쓴다
상태: 대기
모드: 경량
범위: apps/web/lib/changelog/entries.ts
감사 기준:
- 보안: 해당 없음
- 개발 용역과 제휴 계약을 snapshot 상호만으로 만들면 갑 을 칸이 채워짐 (실브라우저 또는 서비스 호출)
- 내보낸 PDF 서두와 맺음 문장 자리 확인
의존: I01, I02, I03, I04, I05, I06, I07

## 종합 감사
- (전 항목 통과 후 기록)

## 변경 이력
- v0.1.0 (2026-12-19) 최초 작성 (ins_0583)
- v0.2.0 (2026-12-19) 항과 호 들여쓰기 항목 I05a 추가 (iv_0485)
- v0.2.0 (2026-12-18) 항과 호 들여쓰기 요청을 I05a 로 더함 (iv_0485)
