/**
 * 견적 서비스
 *
 * **왜 만들었나**: 딜에 금액 칸은 있는데 그 금액이 어디서 나왔는지 적을 곳이 없었다.
 * 영업은 "얼마"를 항목으로 쪼개 제시하고(무엇을 몇 개, 단가 얼마, 할인 얼마),
 * 그 문서가 협상의 기준이 된다. 자리가 없으면 금액은 사람 머릿속에만 남는다.
 *
 * 이 파일이 지키는 것 셋:
 *
 *   1) **금액은 서버만 계산한다.** 화면이 보낸 합계는 받지도 않는다.
 *      계산은 domain/quote-math.ts 한 곳에 있고 화면은 미리보기 용도로만 같은 함수를 부른다.
 *      화면이 계산한 값을 저장하면, 브라우저를 조작한 만큼 총액이 바뀐다.
 *
 *   2) **보낸 견적은 변하지 않는다.** 항목의 이름·단가는 카탈로그를 참조하지 않고 **복사**한다.
 *      카탈로그 가격을 올렸더니 지난달 고객에게 보낸 견적서 금액이 따라 오르는 일이 없어야 한다.
 *      상태가 DRAFT 가 아니면 항목·금액을 고칠 수 없다(고치려면 EXPIRED→DRAFT 이거나 새 견적).
 *
 *   3) **할인은 임계를 넘으면 승인을 받아야 보낼 수 있다.** 판정은 quote-math.needsApproval,
 *      전이 판정은 state-machines.canTransitQuote — 화면이 같은 판정을 다시 구현하지 않는다.
 */

import type { CrmDb } from '../db/client.ts'
import { withCrmTx } from '../db/tx.ts'
import { writeAudit } from '../db/audit.ts'
import { CrmError } from '../domain/errors.ts'
import { normalizeText, normalizeMultiline, requireText, pageNoOrNull } from '../domain/normalize.ts'
import { normalizeNoteInput } from '../domain/quote-note-sanitize.ts'
import { latestFxRate, needsFx } from './fx.ts'
import { assertTransit, type QuoteStatus } from '../domain/state-machines.ts'
import { assertUpdated, lockWhere, BUMP_VERSION } from '../db/optimistic.ts'
import { planDelete, type DeleteMode } from '../domain/soft-delete.ts'
import {
  clampLimit, decodeCursor, cursorWhere, CURSOR_ORDER, toPage, countIfFirstPage,
  type CursorInput, type CursorPage,
} from '../db/cursor.ts'
import {
  computeLine, computeTotals, needsApproval, discountRateOf, effectiveDiscountRateOf,
  ROUNDING_UNITS, type RoundingMode, type RoundingUnit,
  isExpired,
  DEFAULT_DISCOUNT_APPROVAL_PCT,
  type QuoteLineInput,
} from '../domain/quote-math.ts'
import { renderQuoteNo, seqPrefix, seqOf } from '../domain/quote-number.ts'
import { duplicateIdentity, type DuplicateMode } from '../domain/quote-duplicate-identity.ts'
import { priceQuote } from './quote-pricing.ts'
import { isSupplyRoundingUnit } from '../domain/quote-compose.ts'
import { syncDealQuoted } from './deal-quoted.ts'
import { assertBaselineForSend, autoRegisterLines } from './quote-pricebook-hooks.ts'
import { learnAliases } from './quote-alias-learn.ts'
import {
  LINE_PRICING_KEYS, QUOTE_PRICING_KEYS, linePricingData, quotePricingData, sectionPricingData,
  type LinePricingInput, type QuotePricingInput,
} from './quote-pricing-fields.ts'
import { LINE_KIND_ORDER, LINE_KIND_PRICE_BASIS, type QuoteLineKind } from '../../terms/cost.ts'
import {
  roundingUnitName,
  RATE_AXIS_ORDER, LINE_NOTE_ORDER, TOTAL_CONV_ORDER,
  DURATION_UNIT_ORDER, type DurationUnit,
  QUOTE_TERMS_EDIT,
} from '../../terms/quote.ts'
import { kstDeadlineIso, kstTodayKey } from '../../datetime/kst.ts'
import { readQuoteNoPattern, readQuoteSupplier, readQuoteImages } from './setting.ts'
import { checkSupplierOverride, withSupplierOverride, type SupplierOverride } from './quote-supplier.ts'
import { freezeAsset } from './quote-asset.ts'

// ------------------------------------------------------------
// 모양
// ------------------------------------------------------------

export interface QuoteLineRow {
  id: string
  productId: string | null
  /** 라인 종류 여섯. 종류마다 «수량·단가»가 뜻하는 것이 다르다 */
  kind: string
  /** 공수 라인: 역할·등급 */
  roleLabel: string | null
  laborGradeId: string | null
  name: string
  descriptionMd: string | null
  /** 어느 묶음인지. null 이면 묶이지 않은 항목 */
  sectionId: string | null
  quantity: string
  unit: string | null
  unitPriceMinor: bigint
  discountPercent: string
  /** 특별 할인율(%) — null 이면 없음(기본 할인만 적용) */
  specialDiscountPercent: string | null
  specialDiscountReason: string | null
  taxRate: string
  lineTotalMinor: bigint
  position: number
  /** 비고 — 그 줄이 이 견적에서 무슨 구실인가(「서버 새시」「64코어」「Raid5」) */
  remark: string | null
  /** 「얼마 동안」 — 수량과 함께 단가에 곱해진다. 둘은 한 벌이라 하나만 오면 둘 다 null */
  durationValue: string | null
  durationUnit: string | null
  /** 공급 기간 — 여기서 개월과 총 시간을 센다 */
  startDate: Date | null
  endDate: Date | null
  /** ── 가격 기준(마이그 310). 비면 지난 견적이고 예전 계산 그대로다 ── */
  listPriceMinor?: bigint | null
  priceSource?: string | null
  provenance?: unknown
  billing?: string | null
  ratioOfSectionName?: string | null
  sourceLineId?: string | null
  lockedFields?: string[]
}

/** 견적 안의 묶음 하나(읽기) */
export interface QuoteSectionRow {
  id: string
  name: string
  position: number
  subtotalMinor: bigint
  /** 묶음 절사(마이그 310) */
  roundingUnit?: number
  roundingMinor?: bigint
  businessTypeKey?: string | null
}

export interface QuoteRow {
  id: string
  dealId: string
  quoteNo: string
  title: string
  status: string
  currency: string
  validUntil: Date | null
  subtotalMinor: bigint
  discountMinor: bigint
  /** 외화 견적의 환율 — KRW 면 null */
  fxRate: string | null
  fxDate: Date | null
  fxSource: string | null
  /** 금액 표시 — 무엇을 함께 인쇄할지. 합계는 이 선택으로 안 바뀐다 */
  rateHoursPerMonth: number | null
  rateAxisKeys: string[]
  lineNoteKeys: string[]
  totalConvKeys: string[]
  /** 어디서 복제됐나 */
  sourceQuoteId: string | null
  /** 개정 차수. 1 이면 첫 판 */
  revision: number
  /** 다른 안의 이름 — 「1안」. null 이면 안 구분 없음 */
  variantLabel: string | null
  /** 절사 지시 — 0 이면 안 함 */
  roundingUnit: number
  roundingMode: string
  /** 절사로 깎인 금액 */
  roundingMinor: bigint
  taxMinor: bigint
  totalMinor: bigint
  approvalRequired: boolean
  approvedById: string | null
  approvedAt: Date | null
  notesMd: string | null
  /** 이 견적이 고른 거래 조건. 순서가 곧 인쇄 순서다 */
  termIds: string[]
  /** 그 조건의 **본문을 만든 날 그대로 굳힌 것**. 설정이 바뀌어도 이 견적서는 안 바뀐다 */
  termsSnapshot: string[]
  /** 그날의 공급자 값(상호·대표이사·주소…). 회사 정보가 바뀌어도 이 견적서는 안 바뀐다 */
  supplierSnapshot: unknown
  /** 그날의 로고. CrmQuoteAsset.hash */
  logoAssetHash: string | null
  /** 그날의 직인. CrmQuoteAsset.hash — null 이면 그날 직인이 없었다(「(직인생략)」) */
  sealAssetHash: string | null
  ownerId: string | null
  /**
   * 파일에서 만들어진 시각. null = 파일 출처가 아니거나 사람이 한 번 고쳐 저장함.
   * **표시 전용** — 상태 전이도 승인도 이 값을 보지 않는다.
   */
  fromFileAt: Date | null
  /** 어느 파일에서 왔나. fromFileAt 이 풀려도 남는다 */
  sourceFileName: string | null
  /**
   * 원본의 **몇 쪽**에서 왔나. null = 쪽을 못 읽었음.
   *
   * 한 파일에 견적이 둘이면 이 값이 없을 때 사람이 원본을 열어 자기 건을 찾아야 한다.
   * **넘겨짚어 1 을 넣지 않는다** — 틀린 쪽을 가리키는 것이 아무 말도 안 하는 것보다 나쁘다.
   */
  sourcePageStart: number | null
  sourcePageEnd: number | null
  /** 그 쪽을 오려 둔 첨부 id. 첨부가 지워지면 화면이 파일 전체로 물러선다 */
  sourceSnapshotId: string | null
  sentAt: Date | null
  decidedAt: Date | null
  version: number
  createdAt: Date
  updatedAt: Date
  /** 유효기간이 지났는가 — 읽는 시점에 판정한다(배치가 아니다) */
  expired?: boolean
  lines?: QuoteLineRow[]
  /** 묶음. 없으면 예전처럼 한 표로 그린다 */
  sections?: QuoteSectionRow[]
}

const LINE_SELECT = {
  id: true, productId: true, name: true, descriptionMd: true, quantity: true, unit: true,
  unitPriceMinor: true, discountPercent: true, taxRate: true, lineTotalMinor: true, position: true,
  specialDiscountPercent: true, specialDiscountReason: true, sectionId: true,
  kind: true, roleLabel: true, laborGradeId: true,
  // 비율 줄이 가리키는 줄과 비율 — 복제가 옛 id 를 새 id 로 바꿔 이어 준다
  ratioOfLineId: true, ratioPct: true,
  // 비고 — 여기 없으면 타입은 맞는데 값이 안 와서 표 열만 서고 칸이 빈다
  remark: true,
  // 공급 기간 — 여기서 개월과 총 시간을 센다. 안 읽으면 축이 설 근거가 화면에 안 닿는다
  startDate: true, endDate: true,
  // 「얼마 동안」 — **금액을 바꾸는 값**이다. 안 읽으면 화면이 기간 없는 금액을 다시 계산한다
  durationValue: true, durationUnit: true,
  // 가격 기준 — 출처와 그날 정상가. 안 읽으면 다시 저장할 때 승인 판정이 옛 길로 떨어진다
  listPriceMinor: true, priceSource: true, provenance: true, billing: true,
  // 어느 가격 기준 버전에서 왔나(마이그 317) — 안 읽으면 복제와 기준 대조가 버전을 잃는다
  priceProductId: true, priceProductRevision: true,
  ratioOfSectionName: true, sourceLineId: true, lockedFields: true,
} as const

const SELECT = {
  id: true, dealId: true, quoteNo: true, title: true, status: true, currency: true,
  validUntil: true, subtotalMinor: true, discountMinor: true, taxMinor: true, totalMinor: true,
  roundingUnit: true, roundingMode: true, roundingMinor: true,
  // 할인 후 공급가 합계 절사(마이그 317) — 안 읽으면 다시 저장할 때 절사가 사라진다
  supplyRoundingUnit: true,
  sourceQuoteId: true, revision: true, variantLabel: true,
  fxRate: true, fxDate: true, fxSource: true,
  // 금액 표시 — 안 읽으면 고른 축이 문서에 안 닿아 늘 지금과 같은 한 줄만 나온다
  rateHoursPerMonth: true, rateAxisKeys: true, lineNoteKeys: true, totalConvKeys: true,
  approvalRequired: true, approvedById: true, approvedAt: true, notesMd: true,
  // createdById 는 **담당자(영업대표)**를 정하는 데 쓴다 — ownerId 가 비면 만든 사람이 담당이다
  termIds: true, termsSnapshot: true, ownerId: true, createdById: true, recipientPersonId: true,
  // 굳은 공급자·로고·직인 — 안 읽으면 굳혀도 문서에 안 닿는다
  supplierSnapshot: true, logoAssetHash: true, sealAssetHash: true,
  // 파일에서 왔는지 — **표시 전용**. 읽지 않으면 배지를 달 근거가 화면에 닿지 않는다
  fromFileAt: true, sourceFileName: true,
  sourcePageStart: true, sourcePageEnd: true, sourceSnapshotId: true,
  sentAt: true, decidedAt: true, version: true, createdAt: true, updatedAt: true,
  // 가격 기준 — 1회와 매년, 묶음 절사, 예산, 자동으로 채운 값
  annualMinor: true, sectionRoundingMinor: true, budgetMinor: true, budgetIncludesTax: true,
  autoFilled: true, fillConditions: true, priceBasisDate: true,
  // 말로 채우기에 쓴 글 — 다시 열면 그대로 있다
  fillText: true,
} as const

/** 섹션을 함께 읽는 select — 상세·문서가 쓴다 */
const SECTION_SELECT = {
  id: true, name: true, position: true, subtotalMinor: true,
  roundingUnit: true, roundingMinor: true, businessTypeKey: true,
} as const

// ------------------------------------------------------------
// 입력 정규화
// ------------------------------------------------------------

/** 견적 안의 묶음 하나 */
export interface QuoteSectionData {
  /** 기존 묶음이면 id. 없으면 새로 만든다 */
  id?: string | null
  name: string
  /** 묶음 절사 단위(원). 0 이면 안 함 */
  roundingUnit?: number | string | null
  businessTypeKey?: string | null
}

export interface QuoteLineData extends LinePricingInput {
  /** 기존 항목이면 id. 없으면 새로 만든다 */
  id?: string | null
  /**
   * 몇 번째 묶음에 들어가나 — **보낸 sections 배열의 인덱스**다.
   * null·undefined 면 묶이지 않은 항목(섹션 표 아래에 그대로 선다).
   */
  sectionIndex?: number | null
  productId?: string | null
  /** 라인 종류. 안 주면 수량 라인으로 본다(지금까지의 유일한 종류) */
  kind?: string | null
  roleLabel?: string | null
  laborGradeId?: string | null
  name: string
  descriptionMd?: string | null
  quantity: number | string
  unit?: string | null
  unitPriceMinor: number | string
  discountPercent?: number | string | null
  /** 특별 할인율(%). **null·빈 문자열이면 «없음»** 이다 — 0 은 「0% 할인」이라 뜻이 다르다 */
  specialDiscountPercent?: number | string | null
  specialDiscountReason?: string | null
  taxRate?: number | string | null
  /** 비고 — 그 줄이 이 견적에서 무슨 구실인가(「서버 새시」「64코어」「Raid5」) */
  remark?: string | null
  /** 공급 시작일·종료일(YYYY-MM-DD). 하나만 적어도 된다 — 끝이 협의 중인 견적이 있다 */
  startDate?: string | null
  endDate?: string | null
  /** 「얼마 동안」. 값과 단위는 **한 벌**이라 하나만 오면 거절한다 */
  durationValue?: number | string | null
  durationUnit?: string | null
}

/**
 * 이 요청에 써도 되는 이름들.
 *
 * **왜 화이트리스트인가**: 예전엔 모르는 필드를 조용히 버렸다. 그래서 `unitPrice` 처럼
 * 이름을 한 글자 틀리면 단가가 **0 으로 들어가고 200 이 떨어졌다** — 0원짜리 견적이
 * 아무 말 없이 생긴다(G3 실측: 본인 입력 오류로 겪음).
 * 0원 항목 자체는 정당하다(무상 제공). 그러니 **0을 막는 게 아니라 오타를 막는다.**
 */
const LINE_KEYS = new Set([
  'id', 'productId', 'name', 'descriptionMd', 'quantity', 'unit',
  'unitPriceMinor', 'discountPercent', 'taxRate',
  'specialDiscountPercent', 'specialDiscountReason', 'sectionIndex',
  'kind', 'roleLabel', 'laborGradeId',
  // 여기 없으면 적어도 조용히 버려진다 — 화이트리스트가 모르는 이름을 지우기 때문이다
  'remark',
  // 공급 기간 — 견적 유효기간과 다르다
  'startDate', 'endDate',
  // 「얼마 동안」 — 여기 없으면 화면이 적은 기간이 **조용히 버려지고** 금액이 절반이 된다
  'durationValue', 'durationUnit',
  // 가격 기준(마이그 310) — 출처, 그날 정상가, 청구, 비율, 사람이 잠근 칸
  ...LINE_PRICING_KEYS,
])
const QUOTE_KEYS = new Set([
  'dealId', 'title', 'currency', 'validUntil', 'notesMd', 'ownerId', 'lines', 'termIds',
  'recipientPersonId', 'roundingUnit', 'roundingMode', 'supplyRoundingUnit', 'sections',
  // 파일에서 만들 때만 온다. 시각은 서버가 찍는다 — 보낸 쪽이 정하게 두면 「수정 전」을 위조할 수 있다
  'sourceFileName', 'sourcePageStart', 'sourcePageEnd', 'sourceSnapshotId',
  // 수정 경로가 함께 보내는 것들
  'version', 'status',
  // 금액 표시 — 무엇을 함께 인쇄할지. 합계는 이 선택으로 안 바뀐다
  'rateHoursPerMonth', 'rateAxisKeys', 'lineNoteKeys', 'totalConvKeys',
  // 파일로 읽었을 때의 대조 결과 — 지표로만 쓰고 견적의 어떤 값도 안 바꾼다
  'importCheck',
  // 가격 기준 — 예산, 자동으로 채운 값, 제품으로 채우기 조건
  ...QUOTE_PRICING_KEYS,
  // 받아들인 AI 읽기 — 칼럼이 아니라 품목 별칭으로 간다(quote-alias-learn)
  'learnedAliases',
  // 이 견적만의 공급자 주소 전화 팩스 (P0189 I08c) — 회사 설정은 그대로다
  'supplier',
])
/** 고치기는 만들기 칸에 사람이 고친 거래 조건 문구를 더 받는다 */
const UPDATE_QUOTE_KEYS = new Set([...QUOTE_KEYS, 'termsSnapshot'])

/** 모르는 이름이 섞여 있으면 **거절한다** — 조용히 버리면 보낸 쪽은 반영된 줄 안다 */
function rejectUnknownKeys(obj: unknown, allowed: Set<string>, where: string): void {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return
  const unknown = Object.keys(obj as Record<string, unknown>).filter((k) => !allowed.has(k))
  if (unknown.length === 0) return
  throw new CrmError(
    'VALIDATION_FAILED',
    `${where}에 모르는 항목이 있습니다: ${unknown.join(', ')}. 이름을 확인해 주세요.`,
    { field: unknown[0] },
  )
}

/** 금액은 문자열로 받는다 — number 로 받으면 2^53 을 넘는 원 단위 금액이 조용히 틀어진다 */
function toMinor(v: number | string | null | undefined, field: string): bigint {
  if (v === null || v === undefined || v === '') return BigInt(0)
  try {
    const b = BigInt(typeof v === 'number' ? Math.round(v) : String(v).trim())
    if (b < BigInt(0)) throw new Error('negative')
    return b
  } catch {
    throw new CrmError('VALIDATION_FAILED', '금액은 0 이상의 정수여야 합니다.', { field })
  }
}

function toRate(v: number | string | null | undefined, field: string, fallback: number): number {
  if (v === null || v === undefined || v === '') return fallback
  const n = Number(v)
  if (!Number.isFinite(n)) {
    throw new CrmError('VALIDATION_FAILED', '비율은 숫자여야 합니다.', { field })
  }
  if (n < 0 || n > 100) {
    throw new CrmError('VALIDATION_FAILED', '비율은 0에서 100 사이여야 합니다.', { field })
  }
  return n
}

function toQuantity(v: number | string | null | undefined): number {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) {
    throw new CrmError('VALIDATION_FAILED', '수량은 0보다 커야 합니다.', { field: 'quantity' })
  }
  // Decimal(12,3) — 소수 넷째 자리부터는 DB 가 잘라 버리므로 여기서 맞춰 둔다
  return Math.round(n * 1000) / 1000
}

/** 항목 하나를 DB 에 넣을 모양으로. 합계는 여기서 **서버가** 계산한다 */
/**
 * 날짜 문자열 하나 — 빈 값은 null, **못 읽는 값은 거절한다.**
 *
 * 조용히 null 로 눕히면 기간을 적었는데 안 적힌 견적이 생기고, 그 견적은
 * 시간당·월 금액을 못 세운 채 합계만 찍힌다. 보낸 쪽은 반영된 줄 안다.
 */
export function toDateOrNull(v: string | null | undefined, field: string): Date | null {
  if (v === undefined || v === null || v === '') return null
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) {
    throw new CrmError('VALIDATION_FAILED', `날짜를 읽지 못했습니다: ${v}`, { field })
  }
  return d
}

/** 월 기준 시간의 바깥 울 — DB CHECK 와 같은 값이다(마이그 303) */
const RATE_HOURS_MIN = 1
const RATE_HOURS_MAX = 8784

/**
 * 금액 표시 선택을 추린다.
 *
 * **모르는 키는 버리고 범위 밖 시간은 거절한다.** 버리는 것과 거절하는 것이 다른 이유:
 * 키는 화면이 보내는 목록이라 판이 갈리면 새 키가 섞일 수 있고 그때 저장이 통째로 막히면
 * 견적을 못 쓴다. 시간은 **금액을 나누는 수**라 틀리면 견적서에 틀린 단가가 찍힌다.
 */
export function toRateDisplay(input: {
  rateHoursPerMonth?: number | string | null
  rateAxisKeys?: string[] | null
  lineNoteKeys?: string[] | null
  totalConvKeys?: string[] | null
}): {
  rateHoursPerMonth: number | null
  rateAxisKeys: string[]
  lineNoteKeys: string[]
  totalConvKeys: string[]
} {
  const pick = (got: string[] | null | undefined, allowed: readonly string[]): string[] => {
    if (!Array.isArray(got)) return []
    // 순서는 용어집이 정한다 — 화면이 보낸 순서대로 두면 같은 선택이 견적마다 다르게 인쇄된다
    return allowed.filter((k) => got.includes(k))
  }

  const raw = input.rateHoursPerMonth
  let hours: number | null = null
  if (raw !== undefined && raw !== null && raw !== '') {
    const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[^\d]/g, ''))
    if (!Number.isInteger(n) || n < RATE_HOURS_MIN || n > RATE_HOURS_MAX) {
      throw new CrmError(
        'VALIDATION_FAILED',
        `월 기준 시간은 ${RATE_HOURS_MIN}부터 ${RATE_HOURS_MAX}까지 넣을 수 있습니다.`,
        { field: 'rateHoursPerMonth' },
      )
    }
    hours = n
  }

  return {
    rateHoursPerMonth: hours,
    rateAxisKeys: pick(input.rateAxisKeys, RATE_AXIS_ORDER),
    lineNoteKeys: pick(input.lineNoteKeys, LINE_NOTE_ORDER),
    totalConvKeys: pick(input.totalConvKeys, TOTAL_CONV_ORDER),
  }
}

/**
 * 「얼마 동안」을 받는다. **값과 단위는 한 벌이다.**
 *
 * 하나만 오면 거절한다 — 값만 저장되면 2 가 2개월인지 2시간인지 알 수 없고,
 * 단위만 저장되면 곱할 것이 없다. 반쪽을 받아 두면 읽는 쪽이 저마다 다른
 * 기본값으로 메우고, 그때부터 같은 줄이 화면마다 다른 금액을 말한다.
 * DB CHECK 도 같은 것을 막지만(마이그 305), 거기까지 가면 사람은
 * 「저장에 실패했습니다」만 보고 무엇을 고쳐야 하는지 모른다.
 */
function toDuration(line: QuoteLineData, position: number): { value: string | null; unit: string | null } {
  const rawV = line.durationValue
  const rawU = line.durationUnit
  const hasV = rawV !== undefined && rawV !== null && String(rawV).trim() !== ''
  const hasU = rawU !== undefined && rawU !== null && String(rawU).trim() !== ''
  if (!hasV && !hasU) return { value: null, unit: null }
  const where = `${position + 1}번째 항목`
  if (hasV !== hasU) {
    throw new CrmError('VALIDATION_FAILED',
      `${where}의 기간은 숫자와 단위를 함께 넣어 주세요.`,
      { field: hasV ? 'durationUnit' : 'durationValue' })
  }
  const unit = String(rawU).trim()
  if (!DURATION_UNIT_ORDER.includes(unit as DurationUnit)) {
    throw new CrmError('VALIDATION_FAILED',
      `${where}의 기간 단위를 알 수 없습니다: ${unit}`,
      { field: 'durationUnit' })
  }
  const n = Number(String(rawV).replace(/,/g, '').trim())
  if (!Number.isFinite(n) || n <= 0) {
    throw new CrmError('VALIDATION_FAILED',
      `${where}의 기간은 0보다 큰 수여야 합니다.`,
      { field: 'durationValue' })
  }
  return { value: String(n), unit }
}

function toLineData(
  line: QuoteLineData,
  position: number,
  /** 시간 환산에 쓰는 월 기준 시간 — 시간당 단가 줄에 「2개월」을 적으면 여기서 1,460 이 나온다 */
  hoursPerMonth?: number | null,
): Record<string, unknown> {
  rejectUnknownKeys(line, LINE_KEYS, `${position + 1}번째 항목`)
  const name = requireText(line.name)
  if (!name) {
    throw new CrmError('VALIDATION_FAILED', '항목 이름을 입력해 주세요.', { field: 'name' })
  }
  const pricing = linePricingData(line)
  // 비율 줄은 단가와 수량을 쓰지 않는다 — 금액은 대상 묶음의 몇 % 로 저장 직전에 정해진다
  const quantity = pricing.isRatio ? 1 : toQuantity(line.quantity)
  const unitPriceMinor = pricing.isRatio ? BigInt(0) : toMinor(line.unitPriceMinor, 'unitPriceMinor')
  const discountPercent = toRate(line.discountPercent, 'discountPercent', 0)
  const taxRate = toRate(line.taxRate, 'taxRate', 10)

  /*
    **특별 할인은 «있음/없음»이 먼저다.** null·빈 문자열이면 없는 것이고,
    있으면 그 값이 적용 할인율이 된다(기본 할인은 근거로만 남는다).
    0 을 «없음»으로 접으면 「이번엔 할인 없이 정가로」를 표현할 수 없다.
  */
  const sdRaw = line.specialDiscountPercent
  const hasSpecial = sdRaw !== undefined && sdRaw !== null && String(sdRaw).trim() !== ''
  const specialDiscountPercent = hasSpecial
    ? toRate(sdRaw, 'specialDiscountPercent', 0)
    : null

  /*
    **줄의 종류.** 「수량 × 단가」가 뜻하는 것을 정한다 — 「M/M」인지 「대」인지 「개월」인지.
    모르는 값이 오면 거절한다: 조용히 QUANTITY 로 눕히면 M/M 줄이 「수량」으로 저장되고,
    그때부터 화면 라벨이 실제와 다른 말을 한다.

    **금액보다 먼저 푼다** — 종류가 단가의 기준 단위를 정하고, 그 기준이 기간 배수를 정한다.
  */
  const kind = pricing.isRatio
    ? 'RATIO'
    : line.kind === undefined || line.kind === null || line.kind === ''
      ? 'QUANTITY'
      : line.kind
  if (!LINE_KIND_ORDER.includes(kind as QuoteLineKind)) {
    throw new CrmError('VALIDATION_FAILED', `모르는 항목 종류입니다: ${kind}`, { field: 'kind' })
  }

  const duration = toDuration(line, position)

  const amounts = computeLine({
    quantity, unitPriceMinor, discountPercent, specialDiscountPercent, taxRate,
    durationValue: duration.value,
    durationUnit: duration.unit,
    priceBasis: LINE_KIND_PRICE_BASIS[kind as QuoteLineKind],
    hoursPerMonth: hoursPerMonth ?? undefined,
  })

  return {
    productId: line.productId || null,
    name,
    kind,
    roleLabel: normalizeText(line.roleLabel),
    laborGradeId: line.laborGradeId || null,
    // **여러 줄을 담는 칸이다.** normalizeText 를 쓰면 구성 열세 줄이 저장되며 한 줄로 뭉친다
    descriptionMd: normalizeMultiline(line.descriptionMd),
    quantity,
    unit: normalizeText(line.unit),
    unitPriceMinor,
    discountPercent,
    specialDiscountPercent,
    specialDiscountReason: normalizeText(line.specialDiscountReason),
    // 비고는 표 한 칸에 서는 한마디다 — 여러 줄이 아니므로 normalizeText 로 한 줄로 만든다
    remark: normalizeText(line.remark),
    // 「얼마 동안」 — 금액을 바꾸는 값이라 여기 없으면 저장된 합계가 화면과 갈린다
    durationValue: duration.value,
    durationUnit: duration.unit,
    // 공급 기간. 하나만 적어도 된다 — 끝이 협의 중인 견적이 실제로 있다
    startDate: toDateOrNull(line.startDate, 'startDate'),
    endDate: toDateOrNull(line.endDate, 'endDate'),
    taxRate,
    lineTotalMinor: amounts.lineTotalMinor,
    position,
    ...pricing.data,
    /*
      **인덱스는 여기서 id 로 바뀌지 않는다.** 섹션이 아직 안 만들어졌기 때문이다.
      저장 직전에 «인덱스 → id» 표로 바꾼다(withSectionIds).
    */
    sectionIndex: typeof line.sectionIndex === 'number' && line.sectionIndex >= 0
      ? line.sectionIndex : null,
  }
}

// ------------------------------------------------------------
// 조회
// ------------------------------------------------------------

/**
 * 딜 하나의 견적 목록.
 *
 * 커서를 쓰지 않는다: 딜 하나에 견적이 수백 건 붙는 일은 없다.
 * 여기에 페이지네이션을 넣으면 화면만 복잡해지고 얻는 것이 없다.
 */
export async function listQuotesByDeal(
  db: CrmDb,
  dealId: string,
  opts: { trash?: boolean } = {},
): Promise<QuoteRow[]> {
  // 휴지통은 별도 화면이 아니라 필터다 — 가드의 기본 필터를 일부러 뒤집는다
  const where = opts.trash ? { dealId, deletedAt: { not: null } } : { dealId }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = await (db as any).crmQuote.findMany({
    where,
    select: SELECT,
    orderBy: { createdAt: 'desc' },
    take: 100,
  })
  const now = new Date()
  return (rows as QuoteRow[]).map((r) => ({ ...r, expired: markExpired(r, now) }))
}

/** SENT 인 견적만 기간을 따진다 — 초안은 만료라는 말이 성립하지 않는다 */
function markExpired(row: Pick<QuoteRow, 'status' | 'validUntil'>, now: Date): boolean {
  if (row.status !== 'SENT') return false
  return isExpired(row.validUntil, now)
}

/** 견적 목록 한 줄 — 딜·회사 이름을 함께 준다(번호만 보면 무슨 건인지 모른다) */
export interface QuoteListRow extends QuoteRow {
  dealName: string
  companyName: string | null
  /** 받는 분 — 직책이 있으면 함께(「전경선 연구교수」) */
  recipientName: string | null
  /**
   * 갈라져 나온 **앞 견적의 번호.** 원본이 지워졌거나 뿌리면 null.
   *
   * `sourceQuoteId` 만으로는 화면이 아무것도 못 보여 준다 — 사람에게 cuid 는 글자 더미다.
   * 그렇다고 화면이 목록 안에서 찾게 두면 **앞 견적이 다른 쪽에 있을 때 조용히 빈칸**이 된다.
   * 그래서 여기서 한 번에 읽어 번호로 바꿔 준다(행마다 읽으면 N+1 이다).
   */
  sourceQuoteNo: string | null
}

/**
 * 목록 필터로 받을 수 있는 상태 전부.
 *
 * 'EXPIRED' 는 DB enum 에 없다 — 저장된 상태는 SENT 인 채로 유효기간만 지난 것이다.
 * 그래도 **사용자는 그걸 상태로 부른다.** 그래서 필터에서는 받고, 아래에서 조건으로 번역한다.
 */
const ALL_QUOTE_STATUS = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED']

export interface ListQuoteInput extends CursorInput {
  /** 견적번호·제목·딜 이름 부분 일치 */
  q?: string | null
  /** 상태 하나로 좁히기. 'EXPIRED' 는 저장된 상태가 아니라 **읽는 시점 판정**이라 따로 다룬다 */
  status?: string | null
  trash?: boolean
}

/**
 * 워크스페이스 전체 견적 목록.
 *
 * **왜 열었나**: 예전엔 `dealId` 없이 부르면 거절했다("어느 딜의 견적인지 알려 주세요").
 * 그래서 견적은 딜 상세 안에서만 존재했고, 사이드바에서는 보이지 않았다 —
 * 사용자가 "견적도 아직 없고"라고 말한 게 이것이다. 물건은 있는데 갈 길이 없었다.
 *
 * `listQuotesByDeal` 은 그대로 둔다(딜 상세는 커서가 필요 없다). 여기만 추가한다.
 */
export async function listQuotes(
  db: CrmDb,
  input: ListQuoteInput = {},
): Promise<CursorPage<QuoteListRow>> {
  const limit = clampLimit(input.limit)
  const decoded = decodeCursor(input.cursor)
  const q = normalizeText(input.q)

  const status = normalizeText(input.status)
  /**
   * 모르는 상태는 **여기서 막는다.**
   * 그대로 넘기면 Prisma 가 enum 에서 던지고 화면은 500 에 "잠시 후 다시 시도해 주세요"를 받는다 —
   * 다시 시도해도 영원히 같다. 무엇이 잘못됐는지 사람이 읽을 수 있어야 고칠 수 있다.
   */
  if (status && !ALL_QUOTE_STATUS.includes(status)) {
    throw new CrmError(
      'VALIDATION_FAILED',
      `모르는 견적 상태입니다: ${status}. ${ALL_QUOTE_STATUS.join(' · ')} 중에서 골라 주세요.`,
      { field: 'status' },
    )
  }

  const where: Record<string, unknown> = {}
  if (input.trash) where.deletedAt = { not: null }
  if (status && status !== 'SENT' && status !== 'EXPIRED') where.status = status
  /**
   * '보냄' 과 '기한 지남' 은 **겹치지 않는다.**
   *
   * 만료는 컬럼이 아니다 — 저장된 status 는 SENT 인 채로 유효기간만 지난 것이다.
   * 예전엔 그래서 같은 견적이 두 필터에 다 나왔고, **목록의 배지는 '기한 지남'인데
   * 그걸 뽑아낸 필터는 '보냄'** 이었다. 화면이 자기 말을 뒤집는 셈이다(G3 관찰 ①).
   * 이제 '보냄'은 나가 있고 **아직 살아 있는 것**, '기한 지남'은 나갔는데 **끝난 것**이다.
   */
  const now = new Date()
  if (status === 'SENT') {
    where.status = 'SENT'
    where.NOT = { validUntil: { lt: now } }   // 기한이 지난 것만 뺀다(기한 없음은 남는다)
  }
  if (status === 'EXPIRED') {
    where.status = 'SENT'
    where.validUntil = { lt: now }
  }
  /**
   * 검색은 **AND 로 따로 묶는다.**
   * where.OR 에 그냥 넣으면 상태 조건이 쓰는 OR 를 덮어써서
   * "보냄 + 검색어"가 조용히 "검색어만"이 된다 — 필터를 걸었는데 안 걸린 결과가 나온다.
   */
  /*
    **회사와 받는 분으로도 찾는다.**
    목록에 그 두 칸이 보이는데 검색이 안 되면, 눈으로 본 것을 손으로 못 찾는다
    (사용자 지적: 「여기 목록에서 고객사랑 담당자가 안보이는게 이상하네 당연히 검색도 되야겠지?」).
  */
  const search = q
    ? {
      OR: [
        { quoteNo: { contains: q, mode: 'insensitive' } },
        { title: { contains: q, mode: 'insensitive' } },
        { deal: { is: { name: { contains: q, mode: 'insensitive' } } } },
        { deal: { is: { company: { is: { name: { contains: q, mode: 'insensitive' } } } } } },
        { recipientPerson: { is: { name: { contains: q, mode: 'insensitive' } } } },
      ],
    }
    : null
  const cur = cursorWhere(decoded)
  const parts = [where, search, cur].filter(Boolean) as Record<string, unknown>[]
  const finalWhere = parts.length > 1 ? { AND: parts } : where

  const [rows, total] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (db as any).crmQuote.findMany({
      where: finalWhere,
      // 딜·회사 이름은 조인으로 한 번에 가져온다 — 목록에서 견적마다 따로 읽으면 N+1 이다
      select: {
        ...SELECT,
        deal: { select: { name: true, company: { select: { name: true } } } },
        // 목록에 「받는 분」을 보여 주려면 함께 읽어야 한다 — 행마다 따로 읽으면 N+1 이다
        recipientPerson: { select: { name: true, title: true } },
      },
      orderBy: CURSOR_ORDER,
      take: limit + 1,
    }),
    // 총 건수는 커서만 빼고 **같은 조건**으로 센다 — 검색을 빼먹으면 화면이 "3건 중 1건"처럼 어긋난다
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    countIfFirstPage((db as any).crmQuote, search ? { AND: [where, search] } : where, decoded),
  ]) as [(QuoteRow & {
    deal: { name: string; company: { name: string } | null } | null
    recipientPerson: { name: string; title: string | null } | null
  })[], number | undefined]

  /*
    앞 견적의 번호를 **한 번에** 읽는다. 지워진 원본은 sourceQuoteId 가 SetNull 이라
    여기 안 걸리고, 못 찾은 것은 null 로 남아 화면이 그 줄을 안 그린다.
  */
  const sourceIds = [...new Set(rows.map((r) => r.sourceQuoteId).filter((v): v is string => Boolean(v)))]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sources: { id: string; quoteNo: string }[] = sourceIds.length === 0 ? [] : await (db as any).crmQuote.findMany({
    where: { id: { in: sourceIds } }, select: { id: true, quoteNo: true },
  })
  const sourceNo = new Map(sources.map((s) => [s.id, s.quoteNo]))

  const items = rows.map((r) => {
    const { deal, recipientPerson, ...rest } = r
    return {
      ...rest,
      expired: markExpired(r, now),
      sourceQuoteNo: r.sourceQuoteId ? sourceNo.get(r.sourceQuoteId) ?? null : null,
      dealName: deal?.name ?? '(딜 없음)',
      companyName: deal?.company?.name ?? null,
      // 직책이 있으면 함께 — 「전경선 연구교수」가 「전경선」보다 누구인지 분명하다
      recipientName: recipientPerson
        ? [recipientPerson.name, recipientPerson.title].filter(Boolean).join(' ')
        : null,
    }
  })
  return toPage(items, limit, total)
}

export async function getQuote(db: CrmDb, id: string): Promise<QuoteRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const row = await (db as any).crmQuote.findFirst({ where: { id }, select: SELECT })
  if (!row) throw new CrmError('NOT_FOUND', '견적을 찾을 수 없습니다.')

  // 항목은 부모(견적)를 확인한 뒤에만 읽는다 — 항목만 새어 나가면 안 된다(DI-01)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lines = await (db as any).crmQuoteLine.findMany({
    where: { quoteId: id }, select: LINE_SELECT, orderBy: { position: 'asc' },
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sections = await (db as any).crmQuoteSection.findMany({
    where: { quoteId: id }, select: SECTION_SELECT, orderBy: { position: 'asc' },
  })

  return {
    ...(row as QuoteRow),
    lines: lines as QuoteLineRow[],
    sections: sections as QuoteSectionRow[],
    expired: markExpired(row, new Date()),
  }
}

// ------------------------------------------------------------
// 번호
// ------------------------------------------------------------

/**
 * 다음 견적 번호.
 *
 * **왜 max+1 을 쓰나**: 시퀀스를 따로 두면 견적을 지웠을 때 번호가 비고,
 * 사람은 "3번은 어디 갔지"를 묻는다. 올해 최대 번호 +1 이면 설명이 필요 없다.
 * 동시에 두 사람이 만들면 같은 번호가 나올 수 있는데, 그건 유니크 제약이 잡고
 * 아래에서 한 번 더 시도한다.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function nextQuoteNo(tx: any, pattern: string, todayKey: string): Promise<string> {
  /*
    **형식이 채번 범위를 정한다.** `{MMDD}` 가 있으면 앞자리가 오늘까지 포함하므로
    어제 번호가 안 걸리고 오늘 1번부터 시작한다 — 범위를 따로 설정하지 않아도 맞는다.
  */
  const prefix = seqPrefix(pattern, todayKey)
  const last = await tx.crmQuote.findFirst({
    where: {
      // 앞자리가 없는 형식(`{SEQ}` 가 맨 앞)이면 전부 훑는다 — 그 형식은 «계속 이어서»다
      ...(prefix ? { quoteNo: { startsWith: prefix } } : {}),
      // 삭제된 것도 번호는 이미 쓴 것이다 — 재사용하면 감사 로그의 한 번호가 두 문서를 가리킨다.
      // 키를 명시하면 가드가 기본 필터(deletedAt: null)를 넣지 않는다(workspace-guard 참조).
      deletedAt: undefined,
    },
    orderBy: { quoteNo: 'desc' },
    select: { quoteNo: true },
  })
  return renderQuoteNo(pattern, todayKey, seqOf(last?.quoteNo, prefix) + 1)
}

// ------------------------------------------------------------
// 생성 · 수정
// ------------------------------------------------------------

/**
 * 파일로 읽은 견적의 대조 결과 — **세는 숫자만** 담는다.
 *
 * 품목 이름도 금액도 고객도 안 담는다. 지표 표가 견적서의 사본이 되면
 * 그 표를 지킬 이유가 하나 더 늘어난다.
 */
export interface QuoteImportCheckInput {
  linesRead?: number | string | null
  /** 그중 아무 위험 신호도 없던 줄 수 */
  linesClean?: number | string | null
  /** match · mismatch · no_reference */
  totalVerdict?: string | null
  totalDiffMinor?: number | string | null
  /** 기간을 못 읽은 것 같다고 짚은 줄 수 */
  durationMissing?: number | string | null
}

const TOTAL_VERDICTS = new Set(['match', 'mismatch', 'no_reference'])

export interface CreateQuoteInput extends QuotePricingInput {
  /** 이 견적만의 공급자 주소 전화 팩스. 빈 값은 회사 설정 값 (I08c) */
  supplier?: SupplierOverride
  /** 글로 채우기에서 AI 가 읽고 사람이 받아들인 낱말 — 품목 별칭이 된다 */
  learnedAliases?: unknown
  /** 고른 거래 조건. 순서가 곧 인쇄 순서다 */
  termIds?: string[]
  dealId: string
  title?: string | null
  currency?: string | null
  /** 유효기간, 날짜만(YYYY-MM-DD) 주면 그 날 KST 23:59, 시각을 주면 그대로 */
  validUntil?: string | null
  notesMd?: string | null
  ownerId?: string | null
  /** 공급받는 곳의 담당자. 안 고르면 null — 회사 앞으로만 나간다 */
  recipientPersonId?: string | null
  /** 절사 단위(원). 0 = 안 함 */
  roundingUnit?: number | string | null
  /** DOWN(버림) · NEAREST(반올림) · UP(올림) */
  roundingMode?: string | null
  /** 할인 후 공급가 절사 단위(원). 제품으로 채우면 제품의 값이 온다. 0 = 안 함 */
  supplyRoundingUnit?: number | string | null
  /** 묶음. 안 주면 묶음 없는 견적이다(지금 있는 견적 전부가 그렇다) */
  sections?: QuoteSectionData[]
  lines?: QuoteLineData[]
  /**
   * 견적서 파일에서 만들었으면 그 파일 이름.
   *
   * **시각은 받지 않는다** — 이 이름이 있으면 서버가 지금을 찍는다.
   * 보낸 쪽이 시각을 정하게 두면 「수정 전」 표시를 지운 채로 만들 수 있고,
   * 그러면 읽은 그대로인 견적이 사람이 쓴 것과 구분되지 않는다.
   */
  sourceFileName?: string | null
  /**
   * 파일로 읽었을 때의 **대조 결과.** 지표로만 남고 견적의 어떤 값도 안 바꾼다.
   *
   * **왜 보내게 하나**: 대조는 화면이 사람과 함께 한 일이라(체크를 풀고 고쳐 가며)
   * 서버가 다시 셀 수 없다. 서버가 세면 「사람이 손댄 뒤의 결과」가 되어
   * 「손 안 대고 맞았나」를 못 묻는다.
   */
  importCheck?: QuoteImportCheckInput | null
  /**
   * 원본의 몇 쪽에서 읽었나. **못 읽었으면 안 보낸다** — 0 이나 1 로 눕히면
   * 대조 화면이 엉뚱한 쪽을 가리킨다. DB 도 1 이상만 받는다(마이그 273).
   */
  sourcePageStart?: number | null
  sourcePageEnd?: number | null
  /** 그 쪽을 오려 둔 첨부 id. 조각을 나중에 붙이면 수정 경로로 채운다 */
  sourceSnapshotId?: string | null
  /**
   * 금액 표시 — 무엇을 함께 인쇄할지. **합계는 이 선택으로 안 바뀐다.**
   * 기간요금이면 월 단가가 진짜 값이고 시간당은 그것을 나눈 표시값이다.
   */
  rateHoursPerMonth?: number | string | null
  rateAxisKeys?: string[] | null
  lineNoteKeys?: string[] | null
  totalConvKeys?: string[] | null
}

/**
 * 조건 본문을 줄 단위로 나눈다 — **읽는 쪽과 같은 규칙**이다
 * (domain/quote-document 가 supplier.terms 를 이렇게 나눠 인쇄한다).
 * 두 곳이 다르게 나누면 굳힌 조건과 인쇄된 조건이 서로 다른 문서가 된다.
 */
export function termsTextToLines(text: string | null | undefined): string[] {
  return (text ?? '').split('\n').map((t) => t.trim()).filter((t) => t !== '')
}

/** 견적 하나에 적을 수 있는 거래 조건 줄 수와 한 줄 글자 수 */
export const QUOTE_TERMS_MAX_LINES = 30
export const QUOTE_TERMS_MAX_LINE_LENGTH = 500

/**
 * 사람이 고친 거래 조건 문구를 받는다.
 *
 * 밖에서 온 값이라 문자열 목록만 받는다. 줄 안의 줄바꿈은 줄로 나누고
 * 빈 줄은 버린다, 읽는 쪽(termsTextToLines)과 같은 규칙이어야 저장한 것과 찍힌 것이 같다.
 */
export function normalizeTermLines(value: unknown): string[] {
  const invalid = (message: string) => new CrmError('VALIDATION_FAILED', message, { field: 'termsSnapshot' })
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw invalid(QUOTE_TERMS_EDIT.notList)
  }
  const lines = (value as string[]).flatMap((v) => termsTextToLines(v))
  if (lines.length > QUOTE_TERMS_MAX_LINES) {
    throw invalid(QUOTE_TERMS_EDIT.tooMany(QUOTE_TERMS_MAX_LINES))
  }
  if (lines.some((l) => l.length > QUOTE_TERMS_MAX_LINE_LENGTH)) {
    throw invalid(QUOTE_TERMS_EDIT.tooLong(QUOTE_TERMS_MAX_LINE_LENGTH))
  }
  return lines
}

/**
 * 이 견적서에 인쇄될 조건을 **지금 값으로 굳힌다**.
 *
 * **왜 id 가 아니라 본문인가**: id 만 남기면 조건 항목을 고치거나 지웠을 때
 * 이미 보낸 견적서가 따라 바뀐다. 고객이 든 종이와 우리 화면이 다른 말을 하면
 * 그건 문서가 아니다(마이그 270).
 *
 * 아무것도 안 골랐으면 설정의 기본 거래 조건을 굳힌다 — 읽는 쪽이 오늘 하는 폴백과 같다.
 */
async function resolveTermsSnapshot(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tx: any,
  termIds: string[],
): Promise<string[]> {
  if (termIds.length > 0) {
    const rows = await tx.crmQuoteTerm.findMany({
      where: { id: { in: termIds } },
      select: { id: true, body: true },
    }) as { id: string; body: string }[]
    // **고른 순서 그대로** — DB 가 준 순서가 아니다
    return termIds
      .map((id) => rows.find((r) => r.id === id)?.body)
      .filter((b): b is string => Boolean(b))
  }
  const supplier = await readQuoteSupplier(tx)
  return termsTextToLines(supplier.terms)
}

export async function createQuote(
  workspaceId: string,
  actorId: string | null,
  input: CreateQuoteInput,
): Promise<QuoteRow> {
  rejectUnknownKeys(input, QUOTE_KEYS, '견적')
  const supplierOverride = checkSupplierOverride(input.supplier)
  if (!input.dealId) {
    throw new CrmError('VALIDATION_FAILED', '견적을 붙일 딜을 선택해 주세요.', { field: 'dealId' })
  }

  return withCrmTx(workspaceId, async (tx) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const deal = await (tx as any).crmDeal.findFirst({
      where: { id: input.dealId }, select: { id: true, name: true, currency: true },
    })
    if (!deal) throw new CrmError('NOT_FOUND', '딜을 찾을 수 없습니다.')

    // 통화는 딜을 따른다 — 견적과 딜의 통화가 다르면 파이프라인 합계가 섞인다
    const currency = (normalizeText(input.currency) ?? deal.currency ?? 'KRW').toUpperCase()
    const title = requireText(input.title) ?? `${deal.name} 견적`

    /*
      **금액 표시를 먼저 푼다.** 거기 있는 월 기준 시간이 기간 배수에 쓰인다 —
      시간당 단가 줄에 「2개월」을 적으면 730 이냐 720 이냐가 1,460 이냐 1,440 이냐를 가른다.
    */
    const rateDisplay = toRateDisplay(input)
    const lines = (input.lines ?? []).map((l, i) => toLineData(l, i, rateDisplay.rateHoursPerMonth))
    const rounding = toRounding(input)
    /*
      **환율은 만드는 시점에 박는다.** 나중에 조회하며 환산하면 매일 금액이 달라진다.
      못 찾으면 null 로 둔다 — 1.0 으로 눕히면 달러 견적이 원화로 1/1400 이 된다.
    */
    /*
      **파일에서 왔다는 사실은 만들 때만 적을 수 있다.** 나중에 되짚을 근거가 없다 —
      파일은 보관하지 않고(§5-3) 항목만 남기 때문이다.

      시각은 여기서 찍는다. 보낸 쪽이 주게 두면 「수정 전」 표시를 지운 채 만들 수 있다.
      **이 두 값은 어떤 판단에도 안 쓰인다** — 배지 하나의 근거일 뿐이고, 상태 전이는 그대로다.
    */
    const sourceFileName = normalizeText(input.sourceFileName)
    const fromFile = sourceFileName
      ? {
          fromFileAt: new Date(),
          sourceFileName,
          // 쪽은 **읽은 것만** 싣는다. 못 읽었으면 null 이고 화면은 파일 전체로 물러선다
          sourcePageStart: pageNoOrNull(input.sourcePageStart),
          sourcePageEnd: pageNoOrNull(input.sourcePageEnd) ?? pageNoOrNull(input.sourcePageStart),
        }
      : {}

    const fx = needsFx(currency) ? await latestFxRate(currency) : null
    const threshold = await approvalThreshold(tx)
    /*
      **금액 판정은 한 곳(priceQuote)이다.** 새 칸이 없으면 예전 computeTotals 그대로이고,
      있으면 묶음 절사 비율 1회와 매년을 센다. 비율 줄의 합계는 여기서 정해진다.
    */
    const totals = priceQuote(lines as never, sectionsForPricing(input.sections), rounding, threshold, rateDisplay.rateHoursPerMonth)
    if (totals.lineTotals) totals.lineTotals.forEach((t, i) => { lines[i].lineTotalMinor = t })
    const pricingData = {
      ...quotePricingData(input),
      annualMinor: totals.annualMinor,
      sectionRoundingMinor: totals.sectionRoundingMinor,
      // 기준 날짜 — 1년 뒤에 열어도 가격 이력에서 그날 값을 읽는다
      priceBasisDate: new Date(`${kstTodayKey()}T00:00:00Z`),
    }

    // 조건은 **만들 때 굳힌다.** 아래 두 경로(첫 시도·번호 충돌 재시도)가 같은 값을 쓴다 —
    // 한쪽에서만 굳히면 번호가 겹친 날의 견적만 조건이 빈 채로 남는다
    const termIds = Array.isArray(input.termIds) ? input.termIds.filter((v) => typeof v === 'string') : []
    const termsSnapshot = await resolveTermsSnapshot(tx, termIds)
    /*
      **공급자와 로고도 만들 때 굳는다**(사용자 지시 2026-09-20: 「그게 설령 로고나
      회사명 대표이사가 바뀐거더라도 그때 당시의 유지가 핵심」).
      고칠 때는 다시 굳히지 않는다 — 굳힌 뜻이 「만든 날」이라 저장할 때마다 바뀌면
      굳힌 것이 아니다.
    */
    const asDb = tx as unknown as Parameters<typeof readQuoteSupplier>[0]
    const supplierSnapshot = withSupplierOverride(await readQuoteSupplier(asDb), supplierOverride)
    /*
      로고와 직인을 **한 번에** 읽어 굳힌다. 둘을 따로 읽으면 그 사이에 설정이 바뀔 때
      한 견적서가 옛 로고와 새 직인을 함께 찍는 일이 생긴다.
      직인을 안 올렸으면 `freezeAsset` 이 null 을 주고, 문서에는 「(직인생략)」이 선다.
    */
    const quoteImages = await readQuoteImages(asDb)
    const logoAssetHash = await freezeAsset(tx, quoteImages.logo)
    const sealAssetHash = await freezeAsset(tx, quoteImages.seal)

    // 형식은 설정에서 온다 — 회사마다 다르고, 바꾸려고 배포를 기다릴 일이 아니다
    const pattern = await readQuoteNoPattern(tx)
    // 「오늘」은 KST 다. UTC 로 재면 한국 자정~아침 9시에 어제 번호가 나간다
    const todayKey = kstTodayKey()
    let quoteNo = await nextQuoteNo(tx, pattern, todayKey)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let created: any
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      created = await (tx as any).crmQuote.create({
        data: {
          dealId: input.dealId,
          quoteNo,
          title,
          currency,
          validUntil: input.validUntil ? new Date(kstDeadlineIso(input.validUntil)) : null,
          ...rateDisplay,
          notesMd: normalizeNoteInput(input.notesMd),
          // 고른 조건. 순서를 그대로 저장한다 — 그 순서가 인쇄 순서다
          termIds,
          termsSnapshot,
          supplierSnapshot,
          logoAssetHash,
          sealAssetHash,
          ownerId: input.ownerId || null,
          createdById: actorId,
          subtotalMinor: totals.subtotalMinor,
          discountMinor: totals.discountMinor,
          taxMinor: totals.taxMinor,
          totalMinor: totals.totalMinor,
          roundingUnit: rounding.unit,
          roundingMode: rounding.mode,
          supplyRoundingUnit: rounding.supplyUnit,
          roundingMinor: totals.roundingMinor,
          approvalRequired: totals.approvalRequired,
          fxRate: fx?.rate ?? null,
          fxDate: fx ? new Date(fx.date) : null,
          fxSource: fx?.source ?? null,
          ...fromFile,
          ...pricingData,
        },
        select: SELECT,
      })
    } catch (e) {
      // 같은 번호를 동시에 집었다 — 한 번만 다시 시도한다.
      // 무한 재시도는 하지 않는다(트랜잭션을 오래 잡으면 다른 요청이 줄을 선다)
      if (!isUniqueViolation(e)) throw e
      quoteNo = await nextQuoteNo(tx, pattern, todayKey)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      created = await (tx as any).crmQuote.create({
        data: {
          dealId: input.dealId, quoteNo, title, currency,
          validUntil: input.validUntil ? new Date(kstDeadlineIso(input.validUntil)) : null,
          ...rateDisplay,
          notesMd: normalizeNoteInput(input.notesMd), ownerId: input.ownerId || null,
          recipientPersonId: input.recipientPersonId || null,
          termIds,
          termsSnapshot,
          supplierSnapshot,
          logoAssetHash,
          sealAssetHash,
          createdById: actorId,
          subtotalMinor: totals.subtotalMinor, discountMinor: totals.discountMinor,
          taxMinor: totals.taxMinor, totalMinor: totals.totalMinor,
          roundingUnit: rounding.unit, roundingMode: rounding.mode, supplyRoundingUnit: rounding.supplyUnit,
          roundingMinor: totals.roundingMinor,
          approvalRequired: totals.approvalRequired,
          fxRate: fx?.rate ?? null,
          fxDate: fx ? new Date(fx.date) : null,
          fxSource: fx?.source ?? null,
          ...fromFile,
          ...pricingData,
        },
        select: SELECT,
      })
    }

    /*
      **항목은 견적을 만든 뒤에 넣는다.** 예전엔 `lines: { create }` 로 한 번에 만들었는데,
      묶음이 생기면서 순서가 바뀌었다 — 항목이 묶음을 가리키므로 묶음이 먼저 있어야 한다.
    */
    const sectionIds = await syncSections(tx, workspaceId, created.id, input.sections ?? [])
    const withIds = withSectionIds(lines, sectionIds)
    for (const l of withIds) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (tx as any).crmQuoteLine.create({ data: { ...l, quoteId: created.id } })
    }
    await recalcSectionSubtotals(tx, created.id)
    // 처음 쓴 항목은 품목이 된다 — 다음 견적에서 다시 치지 않게(이름과 규격이 둘 다 같아야 하나)
    await autoRegisterLines(tx, workspaceId, actorId, created.id, currency)
    // AI 가 읽은 낱말은 별칭으로 — 다음부터는 규칙이 읽는다
    await learnAliases(tx, input.learnedAliases)
    // 딜의 견적 금액은 대표 견적의 1회분이다(I8) — 만들고 고치고 지울 때마다 맞춘다
    await syncDealQuoted(tx, input.dealId, actorId)

    await writeAudit(tx, {
      actorType: 'HUMAN', actorId, action: 'quote.created',
      targetType: 'quote', targetId: created.id, afterJson: serialize(created),
    })

    /*
      **대조 결과를 남긴다.** 파일에서 온 견적일 때만, 한 줄.

      이것이 없으면 「파일로 읽은 견적이 손 안 대고 맞는 비율」을 셀 수 없고,
      읽기를 고쳐도 좋아졌는지 답할 수 없다(실측 2026-10-06: 그날의 사고도
      사람이 눈으로 찾은 것이지 지표가 알려 준 것이 아니다).

      **같은 트랜잭션 안에서 쓴다.** 밖에서 쓰면 견적은 만들어졌는데 기록만 빠지는 날이
      생기고, 그러면 비율의 분모가 조용히 줄어 지표가 좋아 보인다.
    */
    const check = toImportCheck(input.importCheck)
    if (check && sourceFileName) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (tx as any).quoteImportCheck.create({
        data: {
          workspaceId, quoteId: created.id, actorId: actorId ?? null,
          sourceFile: sourceFileName, ...check,
        },
      })
    }
    return created as QuoteRow
  })
}

/**
 * 대조 결과를 받는다. **모양이 틀리면 안 남긴다** — 틀린 지표는 없는 지표보다 나쁘다.
 *
 * 숫자가 아니거나 음수면 그 칸만 0 으로 본다. 판정이 셋 밖이면 통째로 버린다 —
 * 모르는 판정을 저장하면 「match 비율」을 셀 때 분모와 분자가 다른 것을 세게 된다.
 */
function toImportCheck(raw: QuoteImportCheckInput | null | undefined): {
  linesRead: number; linesClean: number; totalVerdict: string
  totalDiffMinor: bigint | null; durationMissing: number
} | null {
  if (!raw || typeof raw !== 'object') return null
  const verdict = (raw.totalVerdict ?? 'no_reference').trim()
  if (!TOTAL_VERDICTS.has(verdict)) return null
  const count = (v: number | string | null | undefined): number => {
    const n = Math.trunc(Number(v ?? 0))
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  const diffRaw = raw.totalDiffMinor
  let diff: bigint | null = null
  if (diffRaw !== null && diffRaw !== undefined && String(diffRaw).trim() !== '') {
    const n = Number(diffRaw)
    if (Number.isFinite(n)) diff = BigInt(Math.trunc(n))
  }
  return {
    linesRead: count(raw.linesRead),
    linesClean: count(raw.linesClean),
    totalVerdict: verdict,
    totalDiffMinor: diff,
    durationMissing: count(raw.durationMissing),
  }
}

/**
 * 절사 지시를 읽는다 — **안 보냈으면 저장된 것을 그대로 쓴다.**
 *
 * 「끝자리만 떨어뜨려 주세요」는 그것 하나만 오는 협상이 흔하고,
 * 반대로 항목만 고치는 저장도 흔하다. 어느 쪽이든 나머지가 조용히 0 으로 눕으면
 * 사용자는 **자기가 안 건드린 것이 풀린 것**을 나중에야 안다.
 *
 * 모르는 값은 받지 않는다. DB CHECK 가 막아 주지만, 거기서 막히면
 * 「저장하지 못했습니다」로 뭉개져 나가고 사용자는 왜인지 모른다.
 */
function toRounding(
  input: { roundingUnit?: number | string | null; roundingMode?: string | null; supplyRoundingUnit?: number | string | null },
  before?: { roundingUnit?: number | null; roundingMode?: string | null; supplyRoundingUnit?: number | null } | null,
): { unit: RoundingUnit; mode: RoundingMode; supplyUnit: number } {
  const rawUnit = input.roundingUnit === undefined
    ? (before?.roundingUnit ?? 0)
    : Number(input.roundingUnit ?? 0)
  const unit = ROUNDING_UNITS.includes(rawUnit as RoundingUnit) ? rawUnit as RoundingUnit : null
  if (unit === null) {
    throw new CrmError('VALIDATION_FAILED',
      // 문구를 손으로 적으면 단위를 늘렸을 때 안내만 옛 목록으로 남는다
      `절사 단위는 ${ROUNDING_UNITS.filter((u) => u > 0).map(roundingUnitName).join('·')} 중에서 고를 수 있어요.`,
      { field: 'roundingUnit' })
  }

  const rawMode = input.roundingMode === undefined
    ? (before?.roundingMode ?? 'DOWN')
    : (input.roundingMode ?? 'DOWN')
  const mode = (['DOWN', 'NEAREST', 'UP'] as const).includes(rawMode as RoundingMode)
    ? rawMode as RoundingMode
    : null
  if (mode === null) {
    throw new CrmError('VALIDATION_FAILED',
      '절사 방식은 버림·반올림·올림 중에서 고를 수 있어요.', { field: 'roundingMode' })
  }
  const rawSupply = input.supplyRoundingUnit === undefined
    ? (before?.supplyRoundingUnit ?? 0)
    : Number(input.supplyRoundingUnit ?? 0)
  if (!isSupplyRoundingUnit(rawSupply)) {
    throw new CrmError('VALIDATION_FAILED', '공급가 절사 단위를 다시 골라 주세요.', { field: 'supplyRoundingUnit' })
  }
  return { unit, mode, supplyUnit: Number(rawSupply) }
}

function isUniqueViolation(e: unknown): boolean {
  return Boolean(e && typeof e === 'object' && (e as { code?: string }).code === 'P2002')
}

/**
 * 할인 승인 임계(%). 워크스페이스 설정이 있으면 그것이 이긴다.
 *
 * 설정이 없어도 돌아야 한다 — 그래서 실패는 조용히 기본값으로 떨어진다.
 * 여기서 던지면 설정 하나 없다고 견적을 못 만든다.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function approvalThreshold(tx: any): Promise<number> {
  try {
    const row = await tx.crmAppSetting.findFirst({
      where: { key: 'quote.discountApprovalPct' },
      orderBy: { workspaceId: 'desc' }, // 워크스페이스 값이 GLOBAL(null)을 이긴다
      select: { valueJson: true },
    })
    const raw = row?.valueJson
    const n = typeof raw === 'number' ? raw : Number(raw)
    if (Number.isFinite(n) && n >= 0 && n <= 100) return n
  } catch {
    // 설정을 못 읽는 것이 견적을 막을 이유는 없다
  }
  return DEFAULT_DISCOUNT_APPROVAL_PCT
}

export interface UpdateQuoteInput extends QuotePricingInput {
  /** 이 견적만의 공급자 주소 전화 팩스. 빈 값은 회사 설정 값으로 돌린다, 작성 중일 때만 (I08c) */
  supplier?: SupplierOverride
  learnedAliases?: unknown
  termIds?: string[]
  /** 이 견적에 인쇄할 거래 조건 문구, 줄마다 하나. 주면 그대로 저장하고 빈 목록은 조건을 다 지운다 */
  termsSnapshot?: string[]
  version: number
  /**
   * 금액 표시 — 무엇을 함께 인쇄할지. **합계는 이 선택으로 안 바뀐다.**
   * 넷 중 하나라도 오면 넷을 함께 다시 쓴다 — 셋만 바꾸면 남은 하나가 앞 판으로 남아
   * 화면이 보여 준 조합과 인쇄되는 조합이 갈린다.
   */
  rateHoursPerMonth?: number | string | null
  rateAxisKeys?: string[] | null
  lineNoteKeys?: string[] | null
  totalConvKeys?: string[] | null
  /**
   * 원본 조각(첨부 id). **만들 때가 아니라 여기로 온다** — 견적이 생긴 뒤에야
   * 그 견적에 첨부를 올릴 수 있기 때문이다. 빈 값은 떼는 뜻이다(조각이 틀렸을 때
   * 떼고 파일 전체로 물러설 수 있어야 한다).
   */
  sourceSnapshotId?: string | null
  title?: string | null
  /** 유효기간, 날짜만(YYYY-MM-DD) 주면 그 날 KST 23:59, 시각을 주면 그대로 */
  validUntil?: string | null
  notesMd?: string | null
  ownerId?: string | null
  recipientPersonId?: string | null
  /** 절사 단위(원). **안 주면 저장된 것을 그대로 둔다** — 0 으로 눕히지 않는다 */
  roundingUnit?: number | string | null
  roundingMode?: string | null
  /** 공급가 절사도 안 주면 저장된 것 그대로 */
  supplyRoundingUnit?: number | string | null
  /** 묶음 전체. 항목과 함께 준다 — 항목이 인덱스로 묶음을 가리키기 때문이다 */
  sections?: QuoteSectionData[]
  /**
   * 항목 전체. 주면 통째로 맞춘다(있는 것은 고치고, 없어진 것은 지우고, 새 것은 만든다).
   * 안 주면 항목은 손대지 않는다 — 제목만 고칠 때 항목이 날아가면 안 된다.
   */
  lines?: QuoteLineData[]
}

/**
 * 견적 수정.
 *
 * **초안일 때만 항목·금액을 고칠 수 있다.** 보낸 견적을 고치면 고객이 든 문서와 달라진다.
 * 제목·메모·담당자는 보낸 뒤에도 고칠 수 있다 — 그건 우리 쪽 정리용 정보다.
 */
export async function updateQuote(
  workspaceId: string,
  actorId: string | null,
  id: string,
  input: UpdateQuoteInput,
): Promise<QuoteRow> {
  // 모르는 칸은 거절한다 — 받지 않는 칸에 200 을 주면 보낸 쪽은 반영된 줄 안다 (REQ-100)
  rejectUnknownKeys(input, UPDATE_QUOTE_KEYS, '견적')
  const supplierOverride = checkSupplierOverride(input.supplier)
  return withCrmTx(workspaceId, async (tx) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const before = await (tx as any).crmQuote.findFirst({ where: { id }, select: SELECT })
    if (!before) throw new CrmError('NOT_FOUND', '견적을 찾을 수 없습니다.')

    const editingLines = input.lines !== undefined
    /*
      **절사만 바꾸는 저장이 있다.** 「끝자리만 떨어뜨려 주세요」는 항목을 하나도
      안 건드린 채 온다. 항목을 고칠 때만 다시 계산하면 그 요청은 저장은 되는데
      금액이 그대로라 «저장이 안 된 것»으로 보인다.
    */
    const editingRounding = input.roundingUnit !== undefined || input.roundingMode !== undefined || input.supplyRoundingUnit !== undefined
    if ((editingLines || editingRounding) && before.status !== 'DRAFT') {
      throw new CrmError('VALIDATION_FAILED',
        '이미 보낸 견적의 금액은 고칠 수 없습니다. 새 견적을 만들어 주세요.',
        { field: editingLines ? 'lines' : 'roundingUnit', status: before.status })
    }

    const data: Record<string, unknown> = { ...BUMP_VERSION }
    /*
      **한 번 고쳐 저장하면 「수정 전」이 풀린다.**

      저장은 사람이 눌러야 일어나고, 누르려면 그 화면을 한 번은 본 것이다 —
      실제로 글자를 고쳤는지까지 따지지 않는다. 읽은 값이 이미 맞아서 그대로 저장하는 일은
      흔하고, 그때 표시가 안 풀리면 사람은 **표시를 지우려고 없는 오타를 만들어야 한다.**

      출처(sourceFileName)와 쪽(sourcePage*)도 **지우지 않는다** — 고친 뒤에도
      그 파일 그 쪽에서 온 것은 사실이고, 대조는 고친 견적에서 더 자주 쓴다.
      풀리는 것은 「아직 안 봤다」 하나뿐이다.
    */
    /*
      **조각을 잇는 것은 «사람이 고친 것»이 아니다.**

      조각은 견적이 생긴 뒤에야 붙일 수 있어서 만들기 직후에 이 경로로 한 번 더 온다.
      그때도 표시를 풀어 버리면, 파일에서 만든 견적은 **아무도 안 봤는데 본 것으로** 찍힌다.
      그래서 이 요청이 조각 하나만 바꾸는 것이면 표시를 그대로 둔다.
    */
    const onlySnapshot = Object.keys(input)
      .every((k) => k === 'version' || k === 'sourceSnapshotId')
    if (before.fromFileAt && !onlySnapshot) data.fromFileAt = null

    /*
      **조각은 나중에 붙는다.** 견적을 만든 다음에야 그 견적 id 로 첨부를 올릴 수 있어서,
      조각 id 는 만들 때가 아니라 이 경로로 들어온다. 빈 값을 보내면 떼는 뜻이다
      (조각이 틀렸을 때 떼고 파일 전체로 물러설 수 있어야 한다).
    */
    if (input.sourceSnapshotId !== undefined) {
      data.sourceSnapshotId = normalizeText(input.sourceSnapshotId)
    }
    /*
      **이 견적만의 공급자 칸(I08c)은 사람이 고른 것이라 다시 굳는다.** 덮는 것은 주소 전화 팩스 셋뿐이고
      나머지 칸은 만든 날 굳은 그대로다. 보낸 견적은 고객이 든 문서와 달라지므로 작성 중일 때만 받는다.
    */
    if (supplierOverride) {
      if (before.status !== 'DRAFT') {
        throw new CrmError('VALIDATION_FAILED', '이미 보낸 견적의 공급자 정보는 고칠 수 없습니다. 새 견적을 만들어 주세요.', { field: 'supplier', status: before.status })
      }
      const settings = await readQuoteSupplier(tx as unknown as Parameters<typeof readQuoteSupplier>[0])
      const frozen = (before.supplierSnapshot ?? {}) as Record<string, string>
      data.supplierSnapshot = withSupplierOverride(Object.keys(frozen).length > 0 ? frozen : settings, supplierOverride, settings)
    }
    if (input.title !== undefined) {
      const title = requireText(input.title)
      if (!title) throw new CrmError('VALIDATION_FAILED', '견적 제목을 입력해 주세요.', { field: 'title' })
      data.title = title
    }
    if (input.validUntil !== undefined) {
      data.validUntil = input.validUntil ? new Date(kstDeadlineIso(input.validUntil)) : null
    }
    /*
      **금액 표시는 넷이 한 벌이다.** 하나만 와도 넷을 다시 쓴다 — 축만 바꾸고 기준 시간을
      안 보내면 앞 판의 시간이 남아, 화면이 보여 준 환산값과 인쇄되는 값이 갈린다.
    */
    if (
      input.rateHoursPerMonth !== undefined || input.rateAxisKeys !== undefined
      || input.lineNoteKeys !== undefined || input.totalConvKeys !== undefined
    ) {
      Object.assign(data, toRateDisplay(input))
    }
    /*
      **특기사항도 여러 줄이다.** 화면은 textarea 이고 인쇄는 pre-wrap 인데 저장만 한 줄로
      눕히고 있었다 — 사람이 줄을 나눠 적어도 고객이 받는 문서에서는 한 덩어리였다.
    */
    if (input.notesMd !== undefined) data.notesMd = normalizeNoteInput(input.notesMd)
    /*
      **조건은 받을 때마다 다시 굳힌다.**
      사용자가 고른 것은 반영하고, 그 사이 설정이 바뀐 것은 반영하지 않는다 —
      굳히는 시점이 곧 「사람이 이 문서를 보고 저장한 시점」이다.

      선언만 있고 값이 안 가던 자리다: `UpdateQuoteInput` 과 `QUOTE_KEYS` 는
      termIds 를 받는데 여기서 `data` 에 안 실어서, 편집 화면에서 조건을 고쳐 저장해도
      **아무 일도 안 일어났다**(화면은 저장됐다고 말했다).
    */
    if (input.termIds !== undefined) {
      const termIds = Array.isArray(input.termIds) ? input.termIds.filter((v) => typeof v === 'string') : []
      data.termIds = termIds
      data.termsSnapshot = await resolveTermsSnapshot(tx, termIds)
    }
    /*
      **사람이 고친 문구가 고른 조건보다 먼저다.** 견적마다 문구를 고치고 지울 수 있어야 한다
      (요구 REQ-087, 보낸 문구를 서버가 버려 CLI 가 저장값 불일치 9 로 끝났다).
      공급자 기본 조건은 새 견적의 첫 값일 뿐이고 여기서는 안 읽는다.
    */
    if (input.termsSnapshot !== undefined) data.termsSnapshot = normalizeTermLines(input.termsSnapshot)
    // 빈 문자열은 «고르지 않음»이다 — null 로 눕혀야 FK 가 받는다
    if (input.recipientPersonId !== undefined) data.recipientPersonId = input.recipientPersonId || null
    if (input.ownerId !== undefined) data.ownerId = input.ownerId || null
    // 예산, 자동으로 채운 값, 조건 — 안 보낸 칸은 그대로 둔다
    Object.assign(data, quotePricingData(input))

    // 한 번만 계산한다 — 두 번 계산하면 그 사이 규칙이 갈릴 자리가 생긴다
    /*
      월 기준 시간은 **이번 저장이 보낸 값이 먼저**이고, 안 보냈으면 저장된 값이다.
      앞 판의 시간으로 기간을 환산하면 화면이 보여 준 금액과 저장되는 금액이 갈린다.
    */
    const hoursForLines = input.rateHoursPerMonth !== undefined
      ? toRateDisplay(input).rateHoursPerMonth
      : before.rateHoursPerMonth
    const nextLines = editingLines
      ? (input.lines ?? []).map((l, i) => toLineData(l, i, hoursForLines))
      : null
    const nextIds = editingLines ? (input.lines ?? []).map((l) => l.id ?? null) : null

    if (editingLines || editingRounding) {
      /*
        절사 지시는 **항목을 안 고쳐도 바뀔 수 있다** — 그래서 보내지 않았으면
        저장된 값을 그대로 쓴다. 항목을 안 보냈으면 **저장된 항목을 읽어** 계산한다.
      */
      const rounding = toRounding(input, before)
      const calcLines = nextLines ?? await storedPricingLines(tx, id)
      const calcSections = input.sections !== undefined ? sectionsForPricing(input.sections) : await storedPricingSections(tx, id)
      const threshold = await approvalThreshold(tx)
      // 금액 판정은 한 곳 — 새 칸이 없으면 예전 computeTotals 그대로다
      const totals = priceQuote(calcLines as never, calcSections, rounding, threshold, hoursForLines)
      if (nextLines && totals.lineTotals) totals.lineTotals.forEach((t, i) => { nextLines[i].lineTotalMinor = t })
      data.annualMinor = totals.annualMinor
      data.sectionRoundingMinor = totals.sectionRoundingMinor

      data.subtotalMinor = totals.subtotalMinor
      data.discountMinor = totals.discountMinor
      data.taxMinor = totals.taxMinor
      data.totalMinor = totals.totalMinor
      data.roundingUnit = rounding.unit
      data.roundingMode = rounding.mode
      data.supplyRoundingUnit = rounding.supplyUnit
      data.roundingMinor = totals.roundingMinor

      const required = totals.approvalRequired
      data.approvalRequired = required
      // 금액이 바뀌면 앞선 승인은 무효다 — 승인받은 금액과 보낼 금액이 달라진다
      if (required && amountsChanged(before, totals)) {
        data.approvedAt = null
        data.approvedById = null
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await (tx as any).crmQuote.updateMany({
      where: lockWhere(id, input.version), data,
    })
    assertUpdated(res.count, { exists: true, version: before.version }, '견적')

    if (nextLines && nextIds) {
      // 묶음이 먼저다 — 항목이 인덱스로 묶음을 가리킨다
      const sectionIds = input.sections !== undefined
        ? await syncSections(tx, workspaceId, id, input.sections)
        : (await (tx as any).crmQuoteSection.findMany({
          where: { quoteId: id }, select: { id: true }, orderBy: { position: 'asc' },
        })).map((x: { id: string }) => x.id)
      await syncLines(tx, id, withSectionIds(nextLines, sectionIds), nextIds)
      await recalcSectionSubtotals(tx, id)
      await autoRegisterLines(tx, workspaceId, actorId, id, before.currency)
    }
    await learnAliases(tx, input.learnedAliases)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const after = await (tx as any).crmQuote.findFirst({ where: { id }, select: SELECT })
    await syncDealQuoted(tx, before.dealId, actorId)
    await writeAudit(tx, {
      actorType: 'HUMAN', actorId, action: 'quote.updated', targetType: 'quote', targetId: id,
      beforeJson: serialize(before), afterJson: serialize(after),
    })
    return after as QuoteRow
  })
}

function amountsChanged(
  before: { subtotalMinor: bigint; discountMinor: bigint; totalMinor: bigint },
  totals: { subtotalMinor: bigint; discountMinor: bigint; totalMinor: bigint },
): boolean {
  return before.subtotalMinor !== totals.subtotalMinor
    || before.discountMinor !== totals.discountMinor
    || before.totalMinor !== totals.totalMinor
}

/**
 * 항목을 입력과 맞춘다.
 *
 * **왜 전부 지우고 다시 넣지 않나**: 주간보고에서 그렇게 하다 데이터를 잃은 적이 있다
 * (v0.7.287 파괴적 DELETE+INSERT). id 를 보존하면 감사 로그·참조가 살아 있고,
 * 실수로 빈 배열이 와도 지워지는 것은 "이번에 안 온 항목"뿐이라 원인이 분명하다.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
/**
 * 라인의 `sectionIndex` 를 실제 `sectionId` 로 바꾼다.
 *
 * 표에 없는 인덱스는 **묶이지 않음(null)** 으로 눕힌다 — 던지지 않는 이유는
 * 화면에서 섹션을 지우는 순간 그 섹션을 가리키던 라인이 잠깐 붕 뜨는데,
 * 그때 저장을 막으면 사용자는 «지웠는데 저장이 안 된다»를 겪는다.
 */
function withSectionIds(
  lines: Record<string, unknown>[],
  sectionIds: readonly string[],
): Record<string, unknown>[] {
  return lines.map((l) => {
    const { sectionIndex, ...rest } = l as { sectionIndex?: number | null }
    const idx = typeof sectionIndex === 'number' ? sectionIndex : null
    return {
      ...rest,
      sectionId: idx !== null && idx < sectionIds.length ? sectionIds[idx] : null,
    }
  })
}

async function syncLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tx: any,
  quoteId: string,
  lines: Record<string, unknown>[],
  ids: (string | null)[],
): Promise<void> {
  const existing: { id: string }[] = await tx.crmQuoteLine.findMany({
    where: { quoteId }, select: { id: true },
  })
  const keep = new Set(ids.filter((v): v is string => Boolean(v)))

  const gone = existing.filter((e) => !keep.has(e.id)).map((e) => e.id)
  if (gone.length > 0) {
    await tx.crmQuoteLine.deleteMany({ where: { quoteId, id: { in: gone } } })
  }

  for (let i = 0; i < lines.length; i++) {
    const id = ids[i]
    if (id && existing.some((e) => e.id === id)) {
      await tx.crmQuoteLine.updateMany({ where: { id, quoteId }, data: lines[i] })
    } else {
      await tx.crmQuoteLine.create({ data: { ...lines[i], quoteId } })
    }
  }
}

/**
 * 섹션을 맞춘다 — **인덱스로 가리킨다.**
 *
 * 새 섹션은 아직 id 가 없으므로 화면이 임시 id 를 지어내야 하는데, 그러면
 * 화면과 서버가 «임시 id 규칙»을 공유하게 되고 그 규칙은 반드시 언젠가 어긋난다.
 * 대신 **보낸 배열의 순서(인덱스)** 로 가리키게 한다 — 순서는 화면이 이미 들고 있다.
 *
 * 돌려주는 것은 «인덱스 → 실제 id» 표다. 라인은 그걸로 sectionId 를 채운다.
 */
async function syncSections(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tx: any,
  workspaceId: string,
  quoteId: string,
  sections: readonly QuoteSectionData[],
): Promise<string[]> {
  const existing: { id: string }[] = await tx.crmQuoteSection.findMany({
    where: { quoteId }, select: { id: true }, orderBy: { position: 'asc' },
  })
  const keep = new Set(sections.map((x) => x.id).filter((v): v is string => Boolean(v)))
  const gone = existing.filter((e) => !keep.has(e.id)).map((e) => e.id)
  if (gone.length > 0) {
    // 섹션이 사라져도 **항목은 남는다** — FK 가 SetNull 이라 자동으로 풀린다
    await tx.crmQuoteSection.deleteMany({ where: { quoteId, id: { in: gone } } })
  }

  const ids: string[] = []
  for (let i = 0; i < sections.length; i++) {
    const name = requireText(sections[i].name)
    if (!name) {
      throw new CrmError('VALIDATION_FAILED',
        `${i + 1}번째 묶음의 이름을 입력해 주세요.`, { field: 'sections' })
    }
    const data = { name, position: i, ...sectionPricingData(sections[i]) }
    const id = sections[i].id
    if (id && existing.some((e) => e.id === id)) {
      await tx.crmQuoteSection.updateMany({ where: { id, quoteId }, data })
      ids.push(id)
    } else {
      const made = await tx.crmQuoteSection.create({
        data: { ...data, quoteId, workspaceId }, select: { id: true },
      })
      ids.push(made.id)
    }
  }
  return ids
}

/** 섹션 소계를 다시 낸다 — 불변식 I1(라인 합 = 섹션 소계)이 이 값을 본다 */
async function recalcSectionSubtotals(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tx: any,
  quoteId: string,
): Promise<void> {
  const rows: { sectionId: string | null; lineTotalMinor: bigint }[] =
    await tx.crmQuoteLine.findMany({
      where: { quoteId }, select: { sectionId: true, lineTotalMinor: true },
    })
  const sum = new Map<string, bigint>()
  for (const r of rows) {
    if (!r.sectionId) continue
    sum.set(r.sectionId, (sum.get(r.sectionId) ?? BigInt(0)) + r.lineTotalMinor)
  }
  const sections: { id: string; roundingUnit: number }[] = await tx.crmQuoteSection.findMany({
    where: { quoteId }, select: { id: true, roundingUnit: true },
  })
  for (const sec of sections) {
    const subtotal = sum.get(sec.id) ?? BigInt(0)
    // 묶음 절사 — 소계(할인 뒤)에서 단위 미만을 버린 만큼. composeQuote 와 같은 셈이다
    const unit = BigInt(Math.max(0, sec.roundingUnit ?? 0))
    const roundingMinor = unit > BigInt(1) && subtotal > BigInt(0) ? subtotal % unit : BigInt(0)
    await tx.crmQuoteSection.updateMany({
      where: { id: sec.id }, data: { subtotalMinor: subtotal, roundingMinor },
    })
  }
}

/** 금액 판정에 넘길 묶음 — 이름과 절사 단위만 */
function sectionsForPricing(sections: readonly QuoteSectionData[] | undefined): { name: string; roundingUnit: number }[] {
  return (sections ?? []).map((x) => ({ name: requireText(x.name) ?? '', roundingUnit: Math.trunc(Number(x.roundingUnit ?? 0)) || 0 }))
}

/** 저장된 묶음 — 항목만 안 고치고 절사만 바꾸는 저장이 쓴다 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function storedPricingSections(tx: any, quoteId: string): Promise<{ name: string; roundingUnit: number }[]> {
  const rows: { name: string; roundingUnit: number }[] = await tx.crmQuoteSection.findMany({
    where: { quoteId }, select: { name: true, roundingUnit: true }, orderBy: { position: 'asc' },
  })
  return rows.map((r) => ({ name: r.name, roundingUnit: r.roundingUnit ?? 0 }))
}

/**
 * 저장된 줄 — 항목을 안 보낸 저장(절사만 바꿈)이 다시 셀 때.
 * 옛 칸 다섯은 예전에 읽던 그대로다. 새 칸은 새 길을 탈지 정하는 데와 비율·묶음에 쓰인다.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function storedPricingLines(tx: any, quoteId: string): Promise<Record<string, unknown>[]> {
  const sections: { id: string }[] = await tx.crmQuoteSection.findMany({
    where: { quoteId }, select: { id: true }, orderBy: { position: 'asc' },
  })
  const indexOf = new Map(sections.map((x, i) => [x.id, i]))
  const rows: Record<string, unknown>[] = await tx.crmQuoteLine.findMany({
    where: { quoteId },
    orderBy: { position: 'asc' },
    select: {
      quantity: true, unitPriceMinor: true, discountPercent: true,
      specialDiscountPercent: true, taxRate: true,
      kind: true, sectionId: true, listPriceMinor: true, priceSource: true, billing: true,
      ratioPct: true, ratioOfSectionName: true, durationValue: true, durationUnit: true,
    },
  })
  return rows.map((r) => {
    const fresh = r.priceSource || r.billing || r.ratioPct !== null || r.listPriceMinor !== null
    // 지난 견적(새 칸이 빈 줄)은 예전에 읽던 다섯 칸만 넘긴다 — 셈이 한 원도 안 바뀐다
    if (!fresh) {
      const { quantity, unitPriceMinor, discountPercent, specialDiscountPercent, taxRate } = r
      return { quantity, unitPriceMinor, discountPercent, specialDiscountPercent, taxRate }
    }
    return { ...r, sectionIndex: r.sectionId ? indexOf.get(String(r.sectionId)) ?? null : null }
  })
}

/** 복제가 «무엇»인가 — 뜻이 다르므로 갈래를 받는다 */
export type { DuplicateMode }

export interface DuplicateQuoteInput {
  mode: DuplicateMode
  /** 다른 안일 때의 이름 — 「2안」·「대용량 구성」 */
  variantLabel?: string | null
}

/**
 * 견적을 복제한다 — **개정본**이거나 **다른 안**이다.
 *
 * **왜 필요한가**: 보낸 견적은 고칠 수 없다(고치면 고객이 든 문서와 달라진다).
 * 그래서 값을 바꾸려면 처음부터 다시 써야 했고, 새로 쓴 것과 보낸 것 사이에
 * **아무 연결도 없어서** 「이게 그 건의 몇 번째지?」를 아무도 답할 수 없었다.
 *
 * 두 갈래의 차이:
 *   · `revision` — 같은 제안의 다음 판. 앞 판을 **대체**한다. 차수가 1 오른다.
 *   · `variant`  — 같은 시점의 선택지. **나란히** 산다. 차수는 그대로고 이름이 붙는다.
 *
 * **새 견적은 언제나 초안(DRAFT)이다.** 복제하자마자 「보냄」이면 고치지도 못한 채
 * 보낸 것이 되어, 복제한 의미가 사라진다.
 */
export async function duplicateQuote(
  workspaceId: string,
  actorId: string | null,
  id: string,
  input: DuplicateQuoteInput,
): Promise<QuoteRow> {
  const mode: DuplicateMode = input.mode === 'variant' ? 'variant' : 'revision'

  return withCrmTx(workspaceId, async (tx) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const src = await (tx as any).crmQuote.findFirst({ where: { id }, select: SELECT })
    if (!src) throw new CrmError('NOT_FOUND', '견적을 찾을 수 없습니다.')

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const srcLines = await (tx as any).crmQuoteLine.findMany({
      where: { quoteId: id }, select: LINE_SELECT, orderBy: { position: 'asc' },
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const srcSections = await (tx as any).crmQuoteSection.findMany({
      where: { quoteId: id }, select: { id: true, name: true, roundingUnit: true, roundingMinor: true, businessTypeKey: true }, orderBy: { position: 'asc' },
    })

    const pattern = await readQuoteNoPattern(tx)
    const todayKey = kstTodayKey()
    const quoteNo = await nextQuoteNo(tx, pattern, todayKey)

    // 다른 안은 판 번호 1 에서 시작하고 안 이름은 뱃지로만 말한다 (quote-duplicate-identity)
    const identity = duplicateIdentity(
      { title: src.title, revision: src.revision, variantLabel: src.variantLabel },
      mode, normalizeText(input.variantLabel),
    )
    const title = identity.title

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const made = await (tx as any).crmQuote.create({
      data: {
        dealId: src.dealId, quoteNo, title, currency: src.currency,
        validUntil: src.validUntil, notesMd: src.notesMd,
        // 굳은 조건도 함께 복제한다 — 원본과 다른 조건이 찍히면 「다른 안」이 아니라 다른 문서다
        termIds: src.termIds, termsSnapshot: src.termsSnapshot, ownerId: src.ownerId,
        // 굳은 공급자·로고·직인도 물려받는다 — 같은 견적의 다른 안이 다른 회사 정보를 찍으면 안 된다
        supplierSnapshot: src.supplierSnapshot as object, logoAssetHash: src.logoAssetHash,
        sealAssetHash: src.sealAssetHash,
        recipientPersonId: src.recipientPersonId,
        /*
          **굳은 환율도 물려받는다.** 외화 견적은 만든 날 환율을 굳혀 두고 그 값으로
          원화 환산을 인쇄한다(QuoteSheet 의 「원화 환산」 줄). 안 물려받으면 복제본에서
          그 줄이 통째로 사라져, 같은 금액인데 한쪽만 원화가 안 보인다.
        */
        fxRate: src.fxRate, fxDate: src.fxDate, fxSource: src.fxSource,
        createdById: actorId,
        subtotalMinor: src.subtotalMinor, discountMinor: src.discountMinor,
        taxMinor: src.taxMinor, totalMinor: src.totalMinor,
        roundingUnit: src.roundingUnit, roundingMode: src.roundingMode,
        roundingMinor: src.roundingMinor,
        supplyRoundingUnit: (src as { supplyRoundingUnit?: number }).supplyRoundingUnit ?? 0,
        approvalRequired: src.approvalRequired,
        /*
          **금액 표시 선택도 물려받는다.**

          안 물려받으면 안을 만든 사람이 축·근거·환산과 월 기준 시간을 처음부터 다시 고른다 —
          그런데 「다른 안」은 조건만 다르고 **같은 제안**이라, 같은 축으로 보여야 둘을 견준다.
          한쪽은 시간당이 적혀 있고 다른 쪽은 안 적혀 있으면 고객이 둘을 못 비교한다.

          실측 2026-10-04: 축 셋·근거 넷·환산 둘을 켠 견적에서 다른 안을 만들자
          새 견적의 세 칸이 전부 빈 목록이었다. 비고·환율이 안 따라가던 것과 같은 자리다.
        */
        rateAxisKeys: src.rateAxisKeys, lineNoteKeys: src.lineNoteKeys,
        totalConvKeys: src.totalConvKeys, rateHoursPerMonth: src.rateHoursPerMonth,
        // 가격 기준 — 1회와 매년, 묶음 절사, 예산, 자동으로 채운 값, 조건, 기준 날짜도 따라간다
        annualMinor: src.annualMinor, sectionRoundingMinor: src.sectionRoundingMinor,
        budgetMinor: src.budgetMinor, budgetIncludesTax: src.budgetIncludesTax,
        autoFilled: src.autoFilled, fillConditions: src.fillConditions, priceBasisDate: src.priceBasisDate,
        // 쓴 글도 따라간다 — 다른 안은 같은 글에서 조건만 바꿔 쓴다
        fillText: src.fillText,
        // 승인은 **따라오지 않는다** — 금액이 달라질 문서이므로 다시 받아야 한다
        sourceQuoteId: src.id,
        revision: identity.revision,
        variantLabel: identity.variantLabel,
      },
      select: SELECT,
    })

    // 묶음을 먼저 만들고(항목이 가리킨다), 옛 id → 새 id 표를 만든다
    const secMap = new Map<string, string>()
    for (let i = 0; i < srcSections.length; i++) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sec = await (tx as any).crmQuoteSection.create({
        data: {
          quoteId: made.id, workspaceId, name: srcSections[i].name, position: i,
          // 묶음 절사와 사업 유형 — 빠지면 복제본의 라이선스 소계가 만원 미만까지 붙는다
          roundingUnit: srcSections[i].roundingUnit ?? 0, roundingMinor: srcSections[i].roundingMinor ?? BigInt(0),
          businessTypeKey: srcSections[i].businessTypeKey ?? null,
        },
        select: { id: true },
      })
      secMap.set(srcSections[i].id, sec.id)
    }

    /*
      **비율 줄은 같은 견적의 다른 줄을 가리킨다**(「장비가의 10%」). 옛 id 를 그대로 베끼면
      복제본의 줄이 **원본 견적의 줄**을 가리켜, 원본을 고치면 복제본 금액이 따라 움직인다.
      묶음과 똑같이 옛 id → 새 id 표를 만들고 두 번째 바퀴에서 이어 준다.
    */
    const lineMap = new Map<string, string>()
    for (const l of srcLines) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const madeLine = await (tx as any).crmQuoteLine.create({
        select: { id: true },
        data: {
          quoteId: made.id,
          productId: l.productId, name: l.name, descriptionMd: l.descriptionMd,
          quantity: l.quantity, unit: l.unit, unitPriceMinor: l.unitPriceMinor,
          discountPercent: l.discountPercent,
          specialDiscountPercent: l.specialDiscountPercent,
          specialDiscountReason: l.specialDiscountReason,
          taxRate: l.taxRate, lineTotalMinor: l.lineTotalMinor, position: l.position,
          kind: l.kind, roleLabel: l.roleLabel, laborGradeId: l.laborGradeId,
          /*
            **비고도 따라간다.** 견적서 맨 오른쪽 열에 인쇄되는 값인데 빠져 있었다.
            복제본을 열면 그 자리만 조용히 비어, 고친 적 없는 줄이 달라진다.
          */
          remark: l.remark,
          /*
            **공급 기간도 따라간다.** 기간이 없으면 개월과 총 시간을 셀 수 없어
            복제본에서는 금액 축이 **설 근거를 잃는다** — 축을 켜 두어도 아무것도 안 그려진다.
          */
          startDate: l.startDate, endDate: l.endDate,
          /*
            **기간 두 칸도 따라간다.** 이것은 금액을 바꾸는 값이라 빠지면 복제본의 합계가
            원본의 절반이 된다 — 「다른 안」은 조건만 다르고 같은 제안인데 금액이 달라진다.
          */
          durationValue: l.durationValue, durationUnit: l.durationUnit,
          // 비율 자체는 그대로, 가리키는 줄은 아래 두 번째 바퀴에서 잇는다
          ratioPct: l.ratioPct,
          sectionId: l.sectionId ? (secMap.get(l.sectionId) ?? null) : null,
          /*
            **가격 기준도 따라간다**(마이그 310). 그날 정상가가 빠지면 복제본의 승인 판정이
            옛 길(할인 칸)로 떨어져 깎은 단가가 승인을 비켜 간다. 출처가 빠지면 다시 채우기가 덮는다.
          */
          listPriceMinor: l.listPriceMinor ?? null, priceSource: l.priceSource ?? null,
          priceProductId: (l as { priceProductId?: string | null }).priceProductId ?? null,
          priceProductRevision: (l as { priceProductRevision?: number | null }).priceProductRevision ?? null,
          provenance: l.provenance ?? {}, billing: l.billing ?? null,
          ratioOfSectionName: l.ratioOfSectionName ?? null, lockedFields: l.lockedFields ?? [],
          // 항목끼리 잇는다 — Rev.1 과 Rev.2 를 항목별로 나란히 보려면 앞 견적의 어느 항목에서 왔는지가 있어야 한다
          sourceLineId: l.id,
        },
      })
      lineMap.set(l.id, madeLine.id)
    }

    for (const l of srcLines) {
      if (!l.ratioOfLineId) continue
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (tx as any).crmQuoteLine.update({
        where: { id: lineMap.get(l.id) },
        data: { ratioOfLineId: lineMap.get(l.ratioOfLineId) ?? null },
      })
    }
    await recalcSectionSubtotals(tx, made.id)
    await syncDealQuoted(tx, src.dealId, actorId)

    await writeAudit(tx, {
      actorType: 'HUMAN', actorId,
      action: mode === 'revision' ? 'quote.revised' : 'quote.varianted',
      targetType: 'quote', targetId: made.id,
      afterJson: { from: src.quoteNo, to: quoteNo, revision: made.revision },
    })
    return made as QuoteRow
  })
}

// ------------------------------------------------------------
// 승인 · 발송 · 결정
// ------------------------------------------------------------

/**
 * 할인 승인.
 *
 * 지금은 **누구나 승인할 수 있다** — 승인 권한 체계가 아직 없다.
 * 그래도 누가 언제 승인했는지는 남는다. 없는 권한을 있는 척하지 않고,
 * 나중에 권한이 생기면 여기 한 곳만 막으면 된다.
 */
export async function approveQuote(
  workspaceId: string,
  actorId: string | null,
  id: string,
  version: number,
): Promise<QuoteRow> {
  return withCrmTx(workspaceId, async (tx) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const before = await (tx as any).crmQuote.findFirst({ where: { id }, select: SELECT })
    if (!before) throw new CrmError('NOT_FOUND', '견적을 찾을 수 없습니다.')
    if (!before.approvalRequired) {
      throw new CrmError('VALIDATION_FAILED', '이 견적은 승인이 필요하지 않습니다.')
    }
    if (before.approvedAt) return before as QuoteRow // 이미 승인됐다 — 두 번 눌러도 같은 결과

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await (tx as any).crmQuote.updateMany({
      where: lockWhere(id, version),
      data: { approvedAt: new Date(), approvedById: actorId, ...BUMP_VERSION },
    })
    assertUpdated(res.count, { exists: true, version: before.version }, '견적')

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const after = await (tx as any).crmQuote.findFirst({ where: { id }, select: SELECT })
    await writeAudit(tx, {
      actorType: 'HUMAN', actorId, action: 'quote.approved', targetType: 'quote', targetId: id,
      afterJson: { approvedAt: after.approvedAt, discountRate: discountRateOf(after) },
    })
    return after as QuoteRow
  })
}

export interface TransitQuoteInput {
  version: number
  to: QuoteStatus
  /** ACCEPTED 일 때 딜 금액을 이 견적 총액으로 맞출지 */
  syncDealAmount?: boolean
}

/**
 * 상태 전이 — 보내기·수락·거절·만료·초안 복귀가 전부 여기를 지난다.
 *
 * **왜 하나로 묶었나**: 전이마다 함수를 따로 두면 어느 하나가 canTransitQuote 를
 * 안 부르는 날이 온다. 입구가 하나면 그럴 수 없다.
 */
export async function transitQuote(
  workspaceId: string,
  actorId: string | null,
  id: string,
  input: TransitQuoteInput,
): Promise<QuoteRow> {
  return withCrmTx(workspaceId, async (tx) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const before = await (tx as any).crmQuote.findFirst({ where: { id }, select: SELECT })
    if (!before) throw new CrmError('NOT_FOUND', '견적을 찾을 수 없습니다.')

    const lineCount = await tx.crmQuoteLine.count({ where: { quoteId: id } })

    // 판정을 먼저 한다 — 통과 못 하면 아무것도 쓰지 않는다
    assertTransit('quote', before.status as QuoteStatus, input.to, {
      lineCount,
      approvalRequired: before.approvalRequired,
      approvedAt: before.approvedAt,
      validUntil: before.validUntil,
    })
    // 기준 대조 — 단가를 어느 길로도 못 찾은 줄(실사 후 견적)이 있으면 보내지 않는다
    if (input.to === 'SENT') await assertBaselineForSend(tx, id)

    const now = new Date()
    const data: Record<string, unknown> = { status: input.to, ...BUMP_VERSION }
    if (input.to === 'SENT') data.sentAt = now
    if (input.to === 'ACCEPTED' || input.to === 'REJECTED') data.decidedAt = now
    if (input.to === 'DRAFT') {
      // 초안으로 되돌리면 발송·결정 흔적을 지운다 — 남겨 두면 "보냈는데 초안"이 된다
      data.sentAt = null
      data.decidedAt = null
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await (tx as any).crmQuote.updateMany({ where: lockWhere(id, input.version), data })
    assertUpdated(res.count, { exists: true, version: before.version }, '견적')

    // 수락된 견적의 총액이 곧 딜 금액이다 — 사람이 옮겨 적게 하면 언젠가 안 옮긴다.
    // 단, 딜에 이미 금액이 있으면 덮지 않는다(사용자가 협상 결과를 손으로 넣었을 수 있다).
    let dealSynced = false
    if (input.to === 'ACCEPTED' && input.syncDealAmount !== false) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const deal = await (tx as any).crmDeal.findFirst({
        where: { id: before.dealId }, select: { id: true, amountMinor: true, version: true },
      })
      if (deal && (deal.amountMinor === null || input.syncDealAmount === true)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (tx as any).crmDeal.updateMany({
          where: { id: deal.id },
          data: { amountMinor: before.totalMinor, currency: before.currency, ...BUMP_VERSION },
        })
        dealSynced = true
        await writeAudit(tx, {
          actorType: 'SYSTEM', actorId, action: 'deal.amount_from_quote',
          targetType: 'deal', targetId: deal.id,
          beforeJson: { amountMinor: deal.amountMinor?.toString() ?? null },
          afterJson: { amountMinor: before.totalMinor.toString(), quoteNo: before.quoteNo },
        })
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const after = await (tx as any).crmQuote.findFirst({ where: { id }, select: SELECT })
    await syncDealQuoted(tx, before.dealId, actorId)
    await writeAudit(tx, {
      actorType: 'HUMAN', actorId, action: `quote.${input.to.toLowerCase()}`,
      targetType: 'quote', targetId: id,
      beforeJson: { status: before.status },
      afterJson: { status: input.to, dealSynced },
    })
    return after as QuoteRow
  })
}

// ------------------------------------------------------------
// 삭제 · 복구
// ------------------------------------------------------------

export async function deleteQuote(
  workspaceId: string,
  actorId: string | null,
  id: string,
  mode: DeleteMode = 'trash',
): Promise<void> {
  const plan = planDelete(mode)

  await withCrmTx(workspaceId, async (tx) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const before = await (tx as any).crmQuote.findFirst({
      where: mode === 'purge' ? { id, deletedAt: { not: undefined } } : { id }, select: SELECT,
    })
    if (!before) throw new CrmError('NOT_FOUND', '견적을 찾을 수 없습니다.')

    if (mode === 'trash') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await (tx as any).crmQuote.updateMany({
        where: { id }, data: { deletedAt: new Date(), ...BUMP_VERSION },
      })
      assertUpdated(res.count, { exists: true, version: before.version }, '견적')
    } else {
      // 항목은 FK CASCADE 로 함께 사라진다
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (tx as any).crmQuote.deleteMany({ where: { id } })
    }
    await syncDealQuoted(tx, before.dealId, actorId)

    await writeAudit(tx, {
      // 삭제는 도메인이 아니라 공통 action 으로 남는다 — 대상 종류는 targetType 이 말한다
      actorType: 'HUMAN', actorId, action: plan.auditAction,
      targetType: 'quote', targetId: id, beforeJson: serialize(before),
    })
  })
}

export async function restoreQuote(
  workspaceId: string,
  actorId: string | null,
  id: string,
): Promise<QuoteRow> {
  return withCrmTx(workspaceId, async (tx) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await (tx as any).crmQuote.updateMany({
      where: { id, deletedAt: { not: null } },
      data: { deletedAt: null, ...BUMP_VERSION },
    })
    if (res.count === 0) throw new CrmError('NOT_FOUND', '휴지통에서 견적을 찾을 수 없습니다.')

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const after = await (tx as any).crmQuote.findFirst({ where: { id }, select: SELECT })
    await syncDealQuoted(tx, after.dealId, actorId)
    await writeAudit(tx, {
      actorType: 'HUMAN', actorId, action: 'quote.restored',
      targetType: 'quote', targetId: id, afterJson: serialize(after),
    })
    return after as QuoteRow
  })
}

// ------------------------------------------------------------
// 직렬화
// ------------------------------------------------------------

/** BigInt·Decimal 은 JSON 으로 직렬화되지 않는다 */
function serialize(row: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!row) return null
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'bigint' ? v.toString() : v
  }
  return out
}

/**
 * 화면으로 나가는 모양.
 * BigInt 를 문자열로 바꾸지 않으면 JSON.stringify 가 그 자리에서 던진다 —
 * 200 을 기대한 화면이 500 을 받고, 원인은 응답 본문에 안 나온다.
 */
export function toQuoteJson(row: QuoteRow): Record<string, unknown> {
  return {
    ...row,
    subtotalMinor: row.subtotalMinor.toString(),
    discountMinor: row.discountMinor.toString(),
    taxMinor: row.taxMinor.toString(),
    totalMinor: row.totalMinor.toString(),
    // BigInt 를 빠뜨리면 JSON.stringify 가 그 자리에서 던진다 —
    // 200 을 기대한 화면이 500 을 받고, 원인은 응답 본문에 안 나온다(실제로 그랬다)
    roundingMinor: row.roundingMinor.toString(),
    fxRate: row.fxRate === null ? null : String(row.fxRate),
    annualMinor: bigOrNull((row as QuoteRow & { annualMinor?: bigint }).annualMinor) ?? '0',
    sectionRoundingMinor: bigOrNull((row as QuoteRow & { sectionRoundingMinor?: bigint }).sectionRoundingMinor) ?? '0',
    budgetMinor: bigOrNull((row as QuoteRow & { budgetMinor?: bigint | null }).budgetMinor),
    sections: row.sections?.map((x) => ({ ...x, subtotalMinor: x.subtotalMinor.toString(), roundingMinor: bigOrNull(x.roundingMinor) ?? '0' })),
    discountRate: Number(discountRateOf(row).toFixed(2)),
    effectiveDiscountRate: Number(effectiveDiscountRateOf({
      ...row, sectionRoundingMinor: (row as QuoteRow & { sectionRoundingMinor?: bigint | null }).sectionRoundingMinor ?? null,
    }).toFixed(2)),
    lines: row.lines?.map((l) => ({
      ...l,
      unitPriceMinor: l.unitPriceMinor.toString(),
      lineTotalMinor: l.lineTotalMinor.toString(),
      listPriceMinor: bigOrNull(l.listPriceMinor),
      ratioPct: (l as { ratioPct?: unknown }).ratioPct == null ? null : String((l as { ratioPct?: unknown }).ratioPct),
      quantity: String(l.quantity),
      discountPercent: String(l.discountPercent),
      taxRate: String(l.taxRate),
    })),
  }
}

function bigOrNull(v: bigint | null | undefined): string | null {
  return v === null || v === undefined ? null : v.toString()
}
