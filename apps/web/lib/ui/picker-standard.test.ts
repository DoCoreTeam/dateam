/**
 * 「많은 것 중에서 하나 고르기」 — **자라는 목록은 드롭다운으로 두지 않는다**
 *
 * **왜** (`components/ui/RecordPicker.tsx` 머리말의 실측): 회사·딜처럼 **개수가 자라는**
 *   목록을 native `<select>` 로 두면 항목이 는 만큼 목록도 그대로 길어져 화면 밖으로
 *   넘친다. 검색이 없으니 눈으로 훑는 것 말고는 찾을 방법이 없다
 *   (사용자 지적 「이걸 어떻게 쓰니?」). 더 나쁜 것은 호출부가 전부 `?limit=100` 이라
 *   101번째는 화면에 **아예 없었고** 없다는 사실조차 어디에도 안 적혀 있던 것이다.
 *
 * 그 부품(`RecordPickerField`)은 그때 만들어졌고, 머리말에 「그 판정은
 * `lib/ui/picker-standard.test.ts` 가 지킨다」라고 적혀 있었다. **그 파일이 없었다.**
 * 규칙을 글로만 두면 안 지켜진다 — 새 화면은 그 뒤로도 계속 `<select>` 로 되돌아갔다.
 *
 * ## 경계 — 고정 목록에는 쓰지 않는다
 *
 * 통화(4개)·허용/차단(2개)·프리셋(3개)처럼 **선택지가 코드에 박혀 있으면** 드롭다운이
 * 더 빠르고 정확하다. 그래서 이 가드는 「전부 모달로 바꿔라」가 아니라
 * **「왜 드롭다운인지 적어라」** 다. 적지 않은 자리만 잡는다.
 *
 * ## 왜 한 번에 다 안 막나
 *
 * 지금 자리가 113곳이다. 즉시 차단으로 걸면 `pnpm test` 가 통째로 빨개져 아무 일도
 * 못 한다(용어집 가드가 21곳에서 겪은 것과 같은 상황이다). 그래서 **「지금보다 늘면 차단」**
 * 으로 건다. 다만 접근권한 화면은 이 판에서 실제로 옮겼으므로 그 화면만 **0 으로** 건다 —
 * 옮긴 자리가 되돌아가는 것은 막아야 한다.
 *
 * 기준값은 파일 밖에 안 둔다. 용어집 가드는 baseline 을 파일로 두고 자동 하향했는데,
 * cwd 가 다른 데서 한 번 돌자 **0 을 기준으로 저장해 통째로 비웠다**(실측 2026-08-31).
 * 여기서는 사람이 줄인 만큼 이 숫자를 내린다.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const WEB = join(import.meta.dirname, '..', '..')

/**
 * 지금 남아 있는 「사유 없는 드롭다운」 자리 수. **늘면 실패한다.**
 * 줄이면 이 숫자를 그만큼 내린다 — 내리지 않으면 되돌아가도 안 걸린다.
 */
const BASELINE = 103

/**
 * 옮긴 화면. **여기만 0 으로 건다** — 옮긴 자리가 되돌아가는 것은 기준값으로 못 막는다.
 *
 * 리포트 지표 탭은 v0.10.893 에서 옮겼다. 거기 남은 두 자리(행축·열축)는 값이 자라는
 * 목록이라 드롭다운이 맞고, 아래 `WHY_SELECT` 에 사유를 적었다.
 */
const CONVERTED = ['app/admin/access/AccessClient.tsx']

/**
 * 드롭다운으로 두는 것이 맞는 자리와 **왜**.
 *
 * 「나중에 옮긴다」는 사유가 아니다 — 그건 위의 기준값이 세는 쪽이다.
 * 여기 적는 것은 **앞으로도 드롭다운일 자리**다.
 */
const WHY_SELECT: Readonly<Record<string, string>> = {
  // 영수증 카드 구분(P0191) — 법인카드 개인카드 둘, lib/terms/expense.ts EXPENSE_CARD_TYPES 가 정한 닫힌 목록이다
  'components/expense/receipts/ReceiptEditForm.tsx#EXPENSE_CARD_TYPES':
    '카드 구분 둘(법인카드 개인카드)은 EXPENSE_CARD_TYPES 가 정한 닫힌 목록이다',
  'components/expense/upload/ScanRowEditor.tsx#EXPENSE_CARD_TYPES':
    '카드 구분 둘(법인카드 개인카드)은 EXPENSE_CARD_TYPES 가 정한 닫힌 목록이다',
  // 지급 일정(P0184 I12a) — 값은 서버 스키마(contract-payment.ts)가 정한 닫힌 목록이다
  // 칸 정의의 고를 값(P0189 I05) — 지금은 부가세 포함 별도 둘, contract-fields.ts options 가 정한다
  // 템플릿 종류(P0189 I08) — 용역 제휴 비밀유지 셋, lib/terms CONTRACT_TEMPLATE_KIND_KEYS 가 정한다
  'app/(crm)/crm/settings/ContractTemplateFromFile.tsx#CONTRACT_TEMPLATE_KIND_KEYS':
    '템플릿 종류 셋은 마이그 332 CHECK 와 서버 checkTemplateKind 가 정한 닫힌 목록이다',
  'app/(crm)/crm/settings/ContractTemplatesCard.tsx#CONTRACT_TEMPLATE_KIND_KEYS':
    '템플릿 종류 셋은 마이그 332 CHECK 와 서버 checkTemplateKind 가 정한 닫힌 목록이다',
  'app/(crm)/crm/contracts/[id]/ContractEditModal.tsx#f.options':
    '칸 정의 options 는 코드가 정한 닫힌 목록이다(부가세 포함 별도). 자라는 목록이 아니다',
  'app/(crm)/crm/contracts/[id]/ContractPaymentEditor.tsx#KINDS':
    '대가 종류 아홉은 contract-payment.ts PAYMENT_KINDS 가 정한다. 자라는 목록이 아니다',
  'app/(crm)/crm/contracts/[id]/ContractPaymentEditor.tsx#PERIODS':
    '주기 셋(매월 분기 매년)은 contract-payment.ts PAYMENT_PERIODS 가 정한다',
  'app/(crm)/crm/contracts/[id]/ContractPaymentEditor.tsx#CURRENCIES':
    '통화 둘(원화 달러)은 견적 통화와 같은 고정 목록이다',
  // 계약 성격(P0184 I10) — 값은 DB CHECK 가 정한 닫힌 목록이다 (마이그 325)
  'app/(crm)/crm/contracts/ContractCreateModal.tsx#DOC_LAYERS':
    '계약서 종류 다섯(단독 기본 개별 업무협약 비밀유지)은 crm_contract.docLayer CHECK 가 정한다. 자라는 목록이 아니다',
  'app/(crm)/crm/contracts/ContractCreateModal.tsx#FORM_OWNERS':
    '양식 주인 셋(우리 상대 발주처)은 crm_contract.formOwner CHECK 가 정한다. 자라는 목록이 아니다',
  'app/(crm)/crm/contracts/[id]/ContractMetaModal.tsx#FORM_OWNERS':
    '같은 이유 — 양식 주인 셋은 DB CHECK 가 정한다',
  'app/(crm)/crm/contracts/ContractPartiesField.tsx#ROLES':
    '당사자 역할 일곱은 crm_contract_party.role CHECK 가 정한다. 자라는 목록이 아니다',
  // GPU 정해진 칸 입력(P0177) — 칸 값은 코드가 정한 닫힌 목록이다
  'app/(member)/pricing/gpu/board/EntryPanel.tsx#ENTRY_KINDS':
    '입력 종류 둘(견적 시세)은 lib/gpu/entry.ts 가 정한다. 자라는 목록이 아니다',
  'app/(member)/pricing/gpu/board/EntryPanel.tsx#ENTRY_CURRENCIES':
    '받는 통화 둘(원 달러)은 환율 표가 아는 것만이다(lib/gpu/entry.ts). 자라는 목록이 아니다',
  'app/(member)/pricing/gpu/board/EntryPanel.tsx#ENTRY_BASES':
    '금액 기준 둘(1장 구성 전체)은 lib/gpu/entry.ts 가 정한다. 자라는 목록이 아니다',
  'app/(member)/pricing/gpu/board/EntryPanel.tsx#ENTRY_PERIODS':
    '기간 셋(시간 월 분)은 lib/gpu/entry.ts 가 정한다. 자라는 목록이 아니다',
  'app/(member)/pricing/gpu/board/EntryPanel.tsx#ENTRY_TERMS':
    '약정 여덟은 lib/gpu/entry.ts 가 정한 표준값이다. 자라는 목록이 아니다',
  // 가격 기준(P0135) — 코드가 정한 닫힌 목록이거나 한 제품 안에서 다 펼쳐진 목록이다
  'app/(crm)/crm/products/PriceProductCreateModal.tsx#BUSINESS_TYPE_ORDER':
    '기본 사업 유형 여덟은 코드가 정한다(lib/terms/ledger.ts). 자라는 목록이 아니다',
  'app/(crm)/crm/products/[id]/InfoTab.tsx#BUSINESS_TYPE_ORDER':
    '기본 사업 유형 여덟은 코드가 정한다(lib/terms/ledger.ts). 자라는 목록이 아니다',
  'app/(crm)/crm/products/[id]/InfoTab.tsx#ROUNDING_UNITS':
    '절사 단위 여섯은 DB CHECK 와 같은 목록이다(quote-math.ts ROUNDING_UNITS)',
  'app/(crm)/crm/products/[id]/InfoTab.tsx#STACK_MODES':
    '할인 겹침 방식 셋(큰 것 하나 곱해서 더해서)은 DB CHECK 와 같은 닫힌 목록이다(마이그 317)',
  'app/(crm)/crm/products/[id]/InfoTab.tsx#SUPPLY_ROUNDING_UNITS':
    '공급가 절사 단위 다섯은 DB CHECK 와 같은 목록이다(quote-compose.ts SUPPLY_ROUNDING_UNITS, 마이그 317)',
  'app/(crm)/crm/products/[id]/ItemEditModal.tsx#ITEM_BASES':
    '가격 기준 넷(1식 단위당 비율 실사 후 견적)은 DB CHECK 와 같은 닫힌 목록이다',
  'app/(crm)/crm/products/[id]/RuleAddModal.tsx#kinds':
    '규칙 종류 여덟은 DB CHECK 로 닫혀 있다. 늘리려면 코드를 더한다(types.ts)',
  'app/(crm)/crm/products/[id]/RuleAddModal.tsx#VAR_KEYS':
    '조건 여섯은 엔진이 아는 수뿐이다(types.ts VAR_KEYS). 자라지 않는다',
  'app/(crm)/crm/products/[id]/RuleAddModal.tsx#items':
    '한 제품 안의 품목만 고른다. 바로 옆 품목 탭에 같은 목록이 다 펼쳐져 있고 검색할 기록이 아니다',
  'components/ui/crm/quote-fill/QuoteProductFill.tsx#products':
    '가격 기준 제품은 관리자가 만드는 몇 개뿐이다(gcube edge 같은 제품 단위). 품목이 아니라 제품을 고르는 자리라 자라는 기록이 아니다',
  'app/(crm)/crm/products/[id]/ItemsBoard.tsx#sections':
    '한 제품의 묶음 이름만 고른다(품목을 다른 묶음으로 옮기는 키보드 길). 서넛이고 바로 위에 묶음 칸이 다 펼쳐져 있다',
  'app/(crm)/crm/products/[id]/ItemsTab.tsx#sections':
    '고른 품목을 옮길 묶음 — 같은 제품의 묶음 서넛이다. 자라는 기록이 아니다',
  'app/(crm)/crm/products/[id]/RuleAddModal.tsx#sections':
    '한 제품의 묶음 이름만 고른다. 서넛이고 그 제품 품목에서 나온다',
  'app/(crm)/crm/contracts/[id]/ContractVersions.tsx#state.items':
    '한 계약서의 버전 번호만 고른다. 바로 위에 같은 목록이 다 펼쳐져 있고 검색할 기록이 아니라 비교할 두 판을 고르는 자리다',
  'components/ui/crm/contract/ClauseEditor.tsx#CONTRACT_FIELDS':
    '계약서 칸 목록은 코드가 정한다(lib/crm/domain/contract-fields.ts). 모르는 칸은 저장이 거절되므로 사람이 늘리는 목록이 아니다',
  'app/admin/access/AccessClient.tsx#ACCESS_SUBJECT_ORDER':
    '사람이냐 조직이냐 둘뿐이고 코드에 박혀 있다. 자라지 않는다',
  'app/admin/access/AccessClient.tsx#ACCESS_EFFECT_ORDER':
    '허용과 차단 둘뿐이고 코드에 박혀 있다. 자라지 않는다',
  'app/admin/access/AccessClient.tsx#ACCESS_PRESET_ORDER':
    '보기만·쓰기·내보내기까지 셋뿐이고 코드에 박혀 있다. 자라지 않는다',
  'app/admin/access/AccessClient.tsx#zones':
    '표면 하나에 달린 자리 목록이고 등재부(lib/access/surfaces.ts)가 코드로 정한다. 표면당 많아야 네댓이라 자라지 않는다',

  /*
    통화는 이 가드 머리말이 적은 「고정 목록」의 그 예다 — 네 개이고 코드에 박혀 있다
    (`lib/crm/domain/currency.ts` 의 `CURRENCY_CHOICES`). 세 자리가 **같은 배열**을 쓴다:
    딜을 만들 때·딜을 성사로 넘길 때·원가 항목을 넣을 때. 자리마다 적어 두는 이유는
    가드가 자리 단위로 세기 때문이고, 셋이 한 배열을 쓴다는 사실이 사유의 핵심이다.
  */
  'app/(crm)/crm/deals/DealFormModal.tsx#CURRENCY_CHOICES':
    '통화 넷이고 코드에 박혀 있다(CURRENCY_CHOICES). 자라지 않는다',
  'app/(crm)/crm/deals/DealCloseModal.tsx#CURRENCY_CHOICES':
    '통화 넷이고 코드에 박혀 있다(CURRENCY_CHOICES). 자라지 않는다',
  'components/ui/crm/CostPanel.tsx#CURRENCY_CHOICES':
    '통화 넷이고 코드에 박혀 있다(CURRENCY_CHOICES). 자라지 않는다',
  /*
    기간 단위는 **넷뿐이고 코드에 박혀 있다**(`lib/terms/quote.ts` 의 DURATION_UNIT_ORDER).
    「주」를 안 넣은 것도 코드가 정한 일이다 — 월 환산이 안 떨어져 「약」이 늘 붙기 때문이고,
    그래서 이 목록은 사람이 늘릴 수 있는 종류가 아니다.
  */
  'components/ui/crm/QuoteLineQuantityFields.tsx#DURATION_UNIT_ORDER':
    '기간 단위 넷이고 코드에 박혀 있다(DURATION_UNIT_ORDER). 자라지 않는다',

  'components/ui/crm/CostToQuoteModal.tsx#CURRENCY_CHOICES':
    '통화 넷이고 코드에 박혀 있다(CURRENCY_CHOICES). 자라지 않는다',

  /*
    리포트 지표 탭의 축 둘. **기간 고르기는 칩으로 옮겼지만 축은 드롭다운으로 남긴다** —
    쪼개는 기준은 설정에서 늘어나는 목록이고(사업 유형·단계·회사…) 칩으로 늘어놓으면
    조건 줄이 화면 밖으로 넘친다. 자라는 목록이지만 **고르는 값이 코드가 아는 등재부**
    (`lib/crm/domain/dimensions.ts`)라 검색이 필요할 만큼 길어지지 않는다.
  */
  'app/(crm)/crm/reports/MetricsClient.tsx#TIME_AXES':
    '시간 축 넷(월·분기·반기·연)이고 코드에 박혀 있다(metric-agg 의 TIME_AXIS_LABEL). 자라지 않는다',
  'app/(crm)/crm/reports/MetricsClient.tsx#axisOptions':
    '쪼개는 기준 등재부가 코드로 정한다(domain/dimensions.ts · services/activity-metrics.ts). 열 개 안쪽이고 설정으로 늘어도 한 줄 목록을 넘지 않는다',

  /*
    목표 모달의 기간 종류. 지표 탭의 같은 목록은 칩으로 옮겼는데 여기는 안 옮긴 이유:
    모달은 **값을 적는 양식**이고 그 안의 칸들은 서로 같은 생김새여야 한다. 한 칸만
    칩으로 바꾸면 양식 안에서 생김새가 둘이 된다. 리포트 조건 줄과는 다른 자리다.
  */
  'app/(crm)/crm/reports/TargetModal.tsx#PERIOD_KIND_ORDER':
    '기간 종류 넷이고 코드에 박혀 있다(PERIOD_KIND_ORDER). 자라지 않는다',
}

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) tsxFiles(full, out)
    else if (full.endsWith('.tsx')) out.push(full)
  }
  return out
}

/**
 * `<select>` 안에서 목록을 펴는 자리를 모은다.
 *
 * **여는 태그만 보지 않는다** — `<select>` 는 있는데 옵션을 손으로 적은 자리는
 * 자라는 목록이 아니다. 목록을 `.map` 으로 펴는 자리만 이 규칙의 대상이다.
 */
function selectSites(): { site: string; file: string; id: string }[] {
  const found: { site: string; file: string; id: string }[] = []
  for (const f of [...tsxFiles(join(WEB, 'app')), ...tsxFiles(join(WEB, 'components'))]) {
    const src = readFileSync(f, 'utf8')
    const rel = relative(WEB, f)
    let i = 0
    while ((i = src.indexOf('<select', i)) > -1) {
      const end = src.indexOf('</select>', i)
      if (end < 0) break
      for (const m of src.slice(i, end).matchAll(/([A-Za-z_$][\w$.]*)\s*\.map\s*\(/g)) {
        const id = m[1]
        found.push({ site: `${rel}#${id}`, file: rel, id })
      }
      i = end
    }
  }
  return found
}

test('드롭다운으로 그리는 목록이 지금보다 늘지 않는다', () => {
  const open = [...new Set(selectSites().map((s) => s.site))].filter((s) => !(s in WHY_SELECT))
  assert.ok(
    open.length <= BASELINE,
    `사유 없는 드롭다운이 ${open.length}곳으로 늘었다(기준 ${BASELINE}). `
      + `자라는 목록이면 RecordPickerField 를 쓰고, 고정 목록이면 WHY_SELECT 에 사유와 함께 적는다:\n  `
      + open.slice(0, 12).join('\n  '),
  )
})

test('옮긴 화면은 되돌아가지 않는다 — 접근권한 화면에 사유 없는 드롭다운이 0곳이다', () => {
  const left = selectSites()
    .filter((s) => CONVERTED.includes(s.file))
    .map((s) => s.site)
    .filter((s) => !(s in WHY_SELECT))
  assert.deepEqual(left, [], `옮긴 화면에 드롭다운이 다시 생겼다:\n  ${left.join('\n  ')}`)
})

test('사람과 조직은 모달로 고른다', () => {
  const src = readFileSync(join(WEB, 'app/admin/access/AccessClient.tsx'), 'utf8')
  assert.match(src, /import RecordPickerField/, '고르기 SSOT 부품을 안 쓴다')

  /**
   * **자리를 짚는다.** 파일 어딘가에 부품이 import 돼 있는 것으로는
   * 그 칸이 실제로 그 부품인지 알 수 없다(소유자 칸만 바꾸고 주체 칸은 그대로일 수 있다).
   */
  assert.match(src, /id=\{`who-\$\{s\.key\}`\}[\s\S]{0,400}?search=\{searchSubjects\}/,
    '주체 칸이 아직 모달 피커가 아니다')
  assert.match(src, /searchSubjects: RecordSearch|const searchSubjects/, '주체 후보를 찾는 자리가 없다')

  /** 그리고 그 칸에 select 가 남아 있으면 안 된다 */
  const whoAt = src.indexOf('id={`who-${s.key}`}')
  const around = src.slice(Math.max(0, whoAt - 400), whoAt + 400)
  assert.doesNotMatch(around, /<select/, '주체 칸에 드롭다운이 남아 있다')
})

test('고른 뒤 사람 수는 예전과 같은 값을 그린다', () => {
  const src = readFileSync(join(WEB, 'app/admin/access/AccessClient.tsx'), 'utf8')
  /**
   * 미리보기 숫자의 출처는 `orgOptions`(actions.ts)가 센 `directCount`·`subtreeCount` 다.
   * 피커로 바꾸면서 화면이 자기 방식으로 다시 세면 관리자가 보는 숫자와
   * 실제로 걸리는 사람 수가 갈린다.
   */
  assert.match(src, /draft\.includeDescendants \? org\.subtreeCount : org\.directCount/,
    '미리보기 숫자를 서버가 센 값으로 안 그린다')
  assert.match(src, /accessPeopleCount\(previewCount\)/, '미리보기 숫자를 안 그린다')
})

test('사유 목록이 죽지 않았다 — 없어진 자리가 남아 있지 않다', () => {
  const sites = new Set(selectSites().map((s) => s.site))
  const stale = Object.keys(WHY_SELECT).filter((s) => !sites.has(s))
  assert.deepEqual(stale, [], `이제 없는 자리가 사유 목록에 남아 있다: ${stale.join(', ')}`)

  for (const [site, why] of Object.entries(WHY_SELECT)) {
    assert.ok(why.length > 15, `${site} 의 사유가 너무 짧다`)
    assert.doesNotMatch(why, /나중에|추후|TODO|예정/, `${site} 의 사유가 「나중에」다 — 그건 기준값이 세는 쪽이다`)
  }
})
