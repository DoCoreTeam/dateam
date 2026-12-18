/**
 * 견적서 문서 모델 (SSOT) — 화면·인쇄·내보내기 셋이 같은 문서를 본다
 *
 * **왜 «문서»를 따로 정의하나**: 지금까지 견적은 «표 + 합계»였다. 그런데 고객에게
 * 나가는 것은 문서다 — 누가 누구에게, 언제, 어떤 조건으로 얼마를 제시했는지가
 * 한 장에 담겨야 한다. 그 구성을 화면마다 정하면 인쇄본과 엑셀이 서로 다른 말을 한다.
 * (실측: 인쇄 경로가 아예 없어 영업이 화면을 캡처해서 보내고 있었다.)
 *
 * **이 파일은 DB 를 모른다.** 순수 변환이라 테스트가 쉽고, 나중에 다른 문서
 * (거래명세서·계약서)를 만들 때 같은 방식으로 쓸 수 있다.
 *
 * **금액을 여기서 다시 계산하지 않는다.** 합계는 저장된 값을 그대로 싣는다 —
 * 문서가 스스로 계산하면 저장본과 인쇄본이 갈릴 수 있고, 그때 어느 쪽이 맞는지
 * 판정할 방법이 없다. 대신 `verifyDocument` 로 **어긋났는지만** 본다.
 *
 * **원가는 애초에 들어오지 않는다.** 입력 타입에 원가 자리가 없다 —
 * 지우는 것이 아니라 **담을 수 없게** 만드는 것이 유일하게 새지 않는 방법이다.
 */

import {
  QUOTE, hangulAmount, SUPPLIER_ORDER, SUPPLIER_LABEL, SUPPLIER_OPTIONAL, type SupplierField,
  RATE_AXIS_ORDER, LINE_NOTE_ORDER, TOTAL_CONV_ORDER,
  type RateAxisKey, type LineNoteKey, type TotalConvKey,
  DURATION_UNIT_LABEL, type DurationUnit,
} from '../../terms/quote.ts'
import { checkI2, checkI5, type Violation } from './invariants.ts'
import { computeLine } from './quote-math.ts'
import { convertMinor } from './currency.ts'
import { splitSpec } from './quote-spec.ts'
import { noteToHtml, noteToPlain } from './quote-note.ts'
import {
  computePeriod, hourlyFromMonthly, hoursFromQuantity, rateFromHours,
  durationHours, durationFactor, monthsFromHours, DEFAULT_HOURS_PER_MONTH,
} from './quote-rate.ts'

// ------------------------------------------------------------
// 문서의 모양
// ------------------------------------------------------------

/** 공급자(우리) — 설정에서 온다 */
export interface DocumentSupplier {
  name: string
  bizNo: string
  ceo: string
  address: string
  /** 대표 번호 — 견적서에는 안 찍는다(연락처는 만든 사람). 계약서 당사자 칸이 쓴다 */
  phone: string
  /** 팩스 — 비어 있으면 견적서에 줄이 안 나온다 (I08c) */
  fax: string
  bizType: string
  bizItem: string
  /** 기본 거래 조건 — 견적마다 안 적어도 되도록 */
  terms: string
}

/**
 * 담당자 — **견적을 만든 사람**이다(기획 결정 3).
 *
 * 회사 설정에 고정 연락처를 두면 누가 만들었든 같은 번호가 찍히고,
 * 고객은 그 번호로 걸어 「누구 찾으세요?」를 듣는다.
 */
/**
 * 내보내는 파일의 이름 (SSOT) — **엑셀·PDF·이미지가 같은 규칙**을 쓴다
 *
 * `[데이터얼라이언스]숙명여대_Q-2026-0014_견적서.pdf`
 *
 * **왜 이 순서인가**: 받은 사람의 다운로드 폴더에서 **우리 회사가 먼저** 보이고,
 * 그 다음이 고객사다 — 여러 회사와 일하는 사람도 우리 파일을 한 덩어리로 찾는다.
 * 대괄호는 그 묶음을 눈으로 갈라 준다(사용자 지시).
 *
 * **파일명에 못 쓰는 글자를 걷어낸다.** `/`·`\`·`:` 같은 것이 들어가면
 * 운영체제가 파일을 아예 안 만들거나 이름을 제멋대로 바꾼다.
 */
export function exportFileName(doc: {
  supplier: { name: string }
  customer: { companyName: string }
  meta: { quoteNo: string }
}, docTitle: string, ext: string): string {
  const parts = [
    doc.supplier.name ? `[${safeName(doc.supplier.name)}]` : '',
    safeName(doc.customer.companyName),
    safeName(doc.meta.quoteNo),
    safeName(docTitle),
  ]
  // 빈 조각은 밑줄을 만들지 않는다 — 「__」 가 낀 이름이 나오면 안 된다
  const head = parts[0]
  const rest = parts.slice(1).filter(Boolean).join('_')
  return `${head}${rest}.${ext}`
}

/** 파일명에 쓸 수 없는 글자를 걷어낸다. 공백은 남긴다 — 사람이 읽는 이름이다 */
export function safeName(raw: string): string {
  return (raw ?? '')
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface DocumentOwner {
  name: string
  title: string
  email: string
  phone: string
}

export interface DocumentCustomer {
  /** 회사명. 없으면 딜 이름으로 대신한다 — 「귀중」 앞이 비면 문서가 아니다 */
  companyName: string
  /** 수신 담당자. 경칭까지 붙은 채로 온다(`withContactHonorific`) */
  personName: string | null
  /** 수신 담당자 전화번호. 견적서에는 안 찍고 계약서 칸이 쓴다 — 개인과의 계약이면 그 사람 번호다 */
  phone: string
}

/**
 * 수신 담당자 이름에 경칭을 붙인다.
 *
 * **여기 한 자리에서 붙인다.** 그리는 쪽마다 붙이면 한 군데를 빠뜨렸을 때
 * 같은 사람이 화면에서는 「부장님」, 엑셀에서는 「부장」으로 불린다.
 *
 * **받는 쪽에만 붙는다.** 공급자 담당(`DocumentOwner`)은 우리 사람이라 그대로 둔다.
 *
 * 이미 「님」으로 끝나면 그대로 둔다 — 사람이 손으로 적어 둔 이름을 두 번 높이지 않는다.
 */
export function withContactHonorific(name: string): string {
  if (!name) return name
  return name.endsWith(QUOTE.customerContactHonorific)
    ? name
    : `${name}${QUOTE.customerContactHonorific}`
}

/** 견적서에 인쇄되는 묶음 하나 */
export interface DocumentSection {
  id: string
  name: string
  /** 이 묶음에 속한 항목의 합(할인 후) */
  subtotalMinor: string
}

export interface DocumentLine {
  no: number
  /** 어느 묶음인지. null 이면 묶이지 않은 항목 */
  sectionId: string | null
  name: string
  /** 규격·설명 — 저장된 글의 **첫 줄** */
  spec: string | null
  /**
   * 그 항목의 구성 줄 — 저장된 글의 **둘째 줄부터**.
   *
   * 한 칸에 담아 두고 여기서 가른다(`domain/quote-spec.ts`). 문서가 이 둘을 갈라
   * 받아야 화면·인쇄·엑셀이 「규격은 작게, 구성은 목록으로」를 같은 모양으로 그린다.
   * 안 가르면 열세 줄이 규격 자리에 한 덩어리로 들어가 줄바꿈이 뭉갠 채로 인쇄된다.
   */
  components: string[]
  unit: string | null
  quantity: string
  /**
   * 「얼마 동안」 — 수량 칸 아래 「× 2개월」로 선다. **안 적었으면 null** 이다.
   *
   * 수량과 나란한 두 번째 축이다. 견적서 표에 **열을 더하지 않는다** —
   * 열을 더하면 이미 나간 견적서 전부의 폭이 바뀐다.
   */
  duration: {
    value: string
    unit: DurationUnit
    /**
     * 단가에 **실제로 몇 배**가 걸렸나.
     *
     * 적은 수와 다를 수 있다 — 시간당 단가에 「2개월」을 적으면 1,460 이다.
     * 엑셀의 금액 칸은 **살아 있는 수식**이라(받은 사람이 수량을 고치면 다시 계산된다)
     * 이 수가 수식에 들어가야 한다. 안 넣으면 받은 파일만 금액이 절반이 된다.
     */
    factor: number
  } | null
  unitPriceMinor: string
  /**
   * **실제로 적용된 할인율(%).**
   *
   * 예전엔 기본 할인율을 그대로 실었는데, 특별가를 준 줄에서는 그게 거짓말이 됐다 —
   * 「할인 30%」라고 적힌 줄의 금액이 80% 할인가였다(사용자 지적: 「저장하면 즉시
   * 반영되야지 화면이 그대로네」). 문서는 **금액과 같은 근거**를 말해야 한다.
   */
  discountPercent: string
  /** 특별 할인이 적용됐나 — 「정상가 …」를 함께 인쇄할지 정한다 */
  isSpecialDiscount: boolean
  /** 기본(통상) 할인율(%) — 특별가여도 **함께 인쇄한다**. 둘 다 붙기 때문이다 */
  baseDiscountPercent: string
  /** 특별 할인율(%). 없으면 빈 문자열 */
  specialDiscountPercent: string
  /** 기본 할인만 적용했다면 얼마였을지. 특별가가 아니면 amountMinor 와 같다 */
  baseAmountMinor: string
  /** 할인 반영, 세금 제외 — 저장된 값 */
  amountMinor: string
  /**
   * 비고 — 견적서 표 맨 오른쪽 열.
   *
   * 규격과 다르다. **규격은 물건이 무엇인가**이고(「AMD EPYC 9355 32C/64T」),
   * **비고는 이 견적에서 그 줄이 무슨 구실인가**다(「서버 새시」「64코어」「Raid5」).
   * 우리 양식에 원래 있던 열인데 담을 칸이 없어 읽어도 버려졌다(사용자 지적 2026-09-21).
   */
  remark: string | null
  /**
   * 청구 — 1회 또는 매년(가격 기준, 마이그 310). 매년 줄은 표에 서지만 합계에는 안 들어간다
   * (유지보수를 합계에 더하면 초기 금액이 부풀어 보인다). 화면 엑셀 계약서가 같은 표시를 단다.
   */
  billing: 'ONCE' | 'ANNUAL'
  /** 금액 칸에 숫자 대신 설 말 — 「실사 후 견적(별도)」. 보통은 null */
  amountLabel: string | null
  /**
   * 금액 축 — **선택한 것만** 채워진다. null 이면 지금까지와 같은 한 줄짜리 금액 칸이다.
   *
   * 같은 금액을 시간당·월·기간 총액 세 가지로 말할 수 있고, 고객이 어느 쪽으로 물을지는
   * 그때 다르다. 셋 다 적어도 되고 하나만 적어도 된다.
   */
  rate: DocumentLineRate | null
}

/** 합계 영역의 환산값 */
export interface DocumentTotalConv {
  /** 한 달치(minor). 개월을 모르면 null */
  monthlyMinor: string | null
  months: number | null
  /** 시간당(minor) */
  hourlyMinor: string | null
  hourlyExact: boolean
  totalHours: number | null
  hoursPerMonth: number
}

/**
 * 한 품목의 환산값. 시간 축이 없으면 아무것도 못 센다.
 *
 * 축은 **기간이 먼저, 없으면 수량**이다 — 「1,440 Hours」처럼 수량 칸이 시간이면
 * 날짜를 안 적었어도 총 시간을 아는 것이다. 그때는 start·end 가 null 이고
 * 기간 근거 줄은 안 그려진다(모르는 것을 지어내지 않는다).
 */
export interface DocumentLineRate {
  /** 공급 기간. 안 적었거나 하나라도 비면 null */
  start: string | null
  end: string | null
  /** 딱 떨어지는 개월. 어중간하면 null 이고 그때는 개월을 말하지 않는다 */
  months: number | null
  days: number | null
  totalHours: number | null
  /** 한 달치 금액(minor). 개월을 모르면 null */
  monthlyMinor: string | null
  /** 시간당 금액(minor) */
  hourlyMinor: string | null
  /** 시간당이 나누어떨어졌나. false 면 화면이 「약」을 붙인다 */
  hourlyExact: boolean
  /** 이 환산에 쓴 월 기준 시간 */
  hoursPerMonth: number
}

export interface DocumentTotals {
  /**
   * 합계 영역에 서는 환산 줄 — 원화 환산과 같은 자리, 같은 꼴이다.
   * 선택이 없으면 null 이고 그 줄은 아예 안 생긴다.
   */
  conv: DocumentTotalConv | null
  subtotalMinor: string
  discountMinor: string
  /**
   * 절사 **직전** 금액 = 공급가액 − 할인 + 부가세.
   *
   * 절사가 있을 때만 인쇄한다 — 없으면 합계와 같은 값이라 같은 숫자가 두 줄이 된다.
   */
  netTotalMinor: string
  /** 총액에서 깎인 금액. '0' 이면 절사 안 함 — 그때는 줄을 인쇄하지 않는다 */
  roundingMinor: string
  /**
   * 원화 환산 총액. **외화 견적일 때만** 값이 있다.
   *
   * 「그래서 원화로 얼마인가」는 고객도 우리도 묻는다. 그런데 환율은 매일 바뀌므로
   * **만든 날의 환율**로 한 번 환산해 두고 그 값을 인쇄한다 — 어제 보낸 종이와
   * 오늘 연 화면이 같은 숫자여야 한다.
   */
  totalKrwMinor: string
  /** 「1 USD = 1,393.00원 · 2026-08-27 매매기준율」에 쓸 값들. 없으면 빈 문자열 */
  fxRate: string
  fxDate: string
  taxMinor: string
  totalMinor: string
  /** 매년 금액(공급가액). '0' 이면 줄을 안 그린다. 합계(totalMinor)는 1회분이다 */
  annualMinor: string
  /** 묶음 절사 합 — 할인 줄에 합쳐 인쇄한다(공급가액 − 할인 + 부가세 = 계 가 눈으로 따라지게) */
  sectionRoundingMinor: string
  /** 「금 일억이천만원정」. 원 단위가 아니면 빈 문자열 */
  totalInWords: string
}

export interface QuoteDocument {
  documentTitle: string
  /** 묶음. 비어 있으면 한 표로 그린다 — 지금 있는 견적은 전부 그렇다 */
  sections: readonly DocumentSection[]
  supplier: DocumentSupplier
  /** 이 견적을 만든 사람. 비어 있으면 그 줄을 안 그린다 */
  owner: DocumentOwner
  customer: DocumentCustomer
  meta: {
    quoteNo: string
    /** 이 견적의 이름. 문서 본문엔 안 찍고 **화면 머리글**이 쓴다 — 어느 견적을 보는지 */
    title: string
    issuedOn: string | null
    validUntil: string | null
    currency: string
    /** 유효기간이 지났나 — 인쇄 전에 알아야 한다 */
    expired: boolean
    /**
     * 개정 차수. **1 이면 빈 문자열**이다 — 첫 판에 「Rev.1」이 찍히면
     * 고객은 «앞에 다른 판이 있었나»를 생각하게 된다.
     */
    revision: string
    /** 다른 안의 이름 — 「2안」. 없으면 빈 문자열 */
    variantLabel: string
    /**
     * 구성 줄을 **종이에** 낼까.
     *
     * 화면에서는 늘 보인다. 갈리는 것은 인쇄본뿐이다 — 구성이 길면 견적서가
     * 한 장을 넘고, 한 장으로 받고 싶은 회사가 있다. 설정에서 온다
     * (`services/quote-import-config.ts`).
     */
    printComponents: 'expand' | 'collapse'
    /** 금액 칸에 함께 인쇄할 축 — 비어 있으면 합계 하나만 */
    rateAxisKeys: RateAxisKey[]
    /** 품목 이름 아래 한 줄로 이어 붙는 것 */
    lineNoteKeys: LineNoteKey[]
    /** 합계 영역에 서는 환산 줄 */
    totalConvKeys: TotalConvKey[]
    /** 한 달을 몇 시간으로 셌나. 환산 근거로 인쇄된다 */
    hoursPerMonth: number
  }
  lines: DocumentLine[]
  totals: DocumentTotals
  /** 고객이 읽는 조건. 비어 있으면 그 줄을 안 그린다 */
  terms: string[]
  /** 고객이 읽는 특기사항, 글자만 (엑셀) */
  customerNote: string | null
  /**
   * 같은 특기사항의 그릴 HTML. 옛 글자는 줄마다 문단이 된다.
   * **문서 응답이 서버 정리기를 한 번 더 지나게 한다** — 여기는 화면도 읽는 순수 모듈이다
   */
  customerNoteHtml: string | null
}

// ------------------------------------------------------------
// 입력 — **원가 자리가 없다**
// ------------------------------------------------------------

export interface BuildQuoteDocumentInput {
  quote: {
    quoteNo: string
    title: string
    currency: string
    validUntil: Date | string | null
    /** 견적일. 없으면 만든 날 */
    issuedOn?: Date | string | null
    createdAt: Date | string
    subtotalMinor: bigint | string
    discountMinor: bigint | string
    taxMinor: bigint | string
    totalMinor: bigint | string
    /** 고객에게 나가는 특기사항 */
    notesMd: string | null
    expired?: boolean
    /** 만든 날의 환율(1 통화당 원). KRW 견적이면 null */
    fxRate?: string | number | null
    fxDate?: string | Date | null
    /** 개정 차수. 1 이면 표시하지 않는다 */
    revision?: number | null
    /** 다른 안의 이름 */
    variantLabel?: string | null
    /** 금액 표시 선택. 안 주면 빈 목록 — 지금까지와 같은 문서가 나온다 */
    rateAxisKeys?: readonly string[] | null
    lineNoteKeys?: readonly string[] | null
    totalConvKeys?: readonly string[] | null
    /** 월 기준 시간. 안 주면 730 */
    rateHoursPerMonth?: number | null
    /**
     * 구성 줄을 종이에 낼까. 안 주면 «편다» — 원본에 있던 것을 기본으로 숨기지 않는다
     */
    printComponents?: 'expand' | 'collapse' | null
    /** 절사로 깎인 금액 — 저장된 값(서버가 계산한다) */
    roundingMinor?: bigint | string | null
    /** 매년 금액과 묶음 절사 합(마이그 310). 지난 견적은 0 */
    annualMinor?: bigint | string | null
    sectionRoundingMinor?: bigint | string | null
  }
  lines: readonly {
    name: string
    descriptionMd?: string | null
    /** 비고 — 견적서 표 맨 오른쪽 열 */
    remark?: string | null
    unit?: string | null
    quantity: string | number
    unitPriceMinor: bigint | string
    discountPercent?: string | number
    /** 특별 할인율(%) — null·undefined 면 없음 */
    specialDiscountPercent?: string | number | null
    /** 어느 묶음인지 */
    sectionId?: string | null
    lineTotalMinor: bigint | string
    /** 「얼마 동안」 — 수량과 함께 단가에 곱해지고, 시간 축의 첫 근거가 된다 */
    durationValue?: string | number | null
    durationUnit?: string | null
    /** 단가의 기준 단위 — 종류가 정한다(`LINE_KIND_PRICE_BASIS`). 부르는 쪽이 넘긴다 */
    priceBasis?: 'HOUR' | 'MONTH' | null
    /** 공급 기간 — 여기서 개월과 총 시간을 센다 */
    startDate?: Date | string | null
    endDate?: Date | string | null
    /** 가격 기준(마이그 310) — 청구, 출처, 그날 정상가. 실사 후 견적 줄을 가르는 데 쓴다 */
    billing?: string | null
    priceSource?: string | null
    listPriceMinor?: bigint | string | null
    ratioPct?: string | number | null
  }[]
  /** 묶음. 없으면 견적서는 한 표로 그려진다 */
  sections?: readonly {
    id: string
    name: string
    subtotalMinor?: bigint | string | null
  }[]
  customer: {
    companyName: string | null
    personName?: string | null
    personPhone?: string | null
    /** 회사가 없을 때 대신 쓸 이름(딜 이름) */
    fallbackName: string
  }
  supplier: Partial<Record<SupplierField, string | null>>
  /**
   * 이 견적이 **고른** 거래 조건(순서대로).
   * 비어 있으면 설정의 기본 조건(`supplier.terms`)으로 떨어진다 —
   * 조건 항목을 등록하기 전에 만든 견적이 갑자기 조건 없는 문서가 되면 안 된다
   */
  selectedTerms?: readonly string[]
  /**
   * 참이면 `selectedTerms` 를 **비어 있어도 그대로** 찍는다.
   * 견적마다 조건을 고칠 수 있게 된 뒤로, 빈 목록은 「사람이 다 지웠다」는 뜻이다
   */
  termsExact?: boolean
  /** 견적 소유자의 프로필. 없으면 담당 줄이 안 나온다 */
  owner?: { name?: string | null; title?: string | null; email?: string | null; phone?: string | null }
  /** 오늘 — KST 기준 날짜 문자열을 호출부가 만들어 넘긴다(이 파일은 시간을 모른다) */
  todayKey: string
}

function s(v: bigint | string | number | null | undefined): string {
  if (v === null || v === undefined) return '0'
  return typeof v === 'bigint' ? v.toString() : String(v)
}

function text(v: string | null | undefined): string {
  return (v ?? '').trim()
}

/**
 * 여러 줄로 등록된 값에서 **대표 한 줄**만.
 *
 * 사업자등록증에는 업태·종목이 여러 쌍 적혀 있다(실물 확인: 업태 5줄·종목 5줄).
 * 전부 등록해 두는 것은 맞지만, **견적서에는 단일로 찍는다** —
 * 다섯 줄을 다 찍으면 공급자 칸이 문서의 절반을 먹는다.
 * 등록은 여럿, 인쇄는 하나. 어느 줄이 대표인지는 **순서**가 정한다(첫 줄).
 */
function primaryLine(v: string | null | undefined): string {
  const all = text(v)
  if (all === '') return ''
  return all.split('\n')[0].trim()
}

/** 날짜를 `YYYY-MM-DD` 로. 이미 그 모양이면 그대로 둔다 */
function dateKey(v: Date | string | null | undefined): string | null {
  if (!v) return null
  if (typeof v === 'string') return v.length >= 10 ? v.slice(0, 10) : v
  const iso = v.toISOString()
  return iso.slice(0, 10)
}

/**
 * 견적 + 고객 + 공급자 → 문서.
 *
 * 빈 값을 «—» 로 채우지 않는다. 비어 있으면 **빈 문자열**로 두고,
 * 그리는 쪽이 그 줄을 통째로 안 그린다 — 문서에 «—» 가 늘어서면
 * 준비가 안 된 문서를 보낸 것처럼 보인다.
 */
/**
 * 그 줄의 「얼마 동안」. **둘 다 있어야 선다** — 반쪽이면 안 적은 것으로 본다.
 *
 * 모르는 단위는 null 이다. 지어내서 「× 2WEEK」 같은 글자를 문서에 인쇄하지 않는다.
 */
function durationOf(l: {
  durationValue?: string | number | null
  durationUnit?: string | null
  priceBasis?: 'HOUR' | 'MONTH' | null
}, hoursPerMonth: number): DocumentLine['duration'] {
  const v = Number(l.durationValue)
  const u = l.durationUnit
  if (!Number.isFinite(v) || v <= 0) return null
  if (!u || !(u in DURATION_UNIT_LABEL)) return null
  const factor = durationFactor(v, u, l.priceBasis ?? null, hoursPerMonth)
  if (factor == null) return null
  return { value: String(v), unit: u as DurationUnit, factor }
}

/**
 * 그 줄의 할인을 **금액과 같은 근거로** 계산한다.
 *
 * `computeLine` 을 다시 부르는 이유: 「어느 할인이 적용됐나」를 판정하는 규칙은
 * 계산 SSOT 에 이미 있다. 여기서 `if (special) …` 를 다시 쓰면 두 곳이 언젠가 갈리고,
 * 갈린 날 문서에 적힌 할인율과 금액이 서로를 반박한다.
 */
function discountOf(l: {
  quantity: string | number
  unitPriceMinor: bigint | string
  discountPercent?: string | number
  specialDiscountPercent?: string | number | null
  /*
    **기간도 넘긴다.** 안 넘기면 「정상가」가 한 달치로 나와, 2개월짜리 줄에서
    「정상가 15,912,000원 → 31,824,000원」처럼 **깎아 줬는데 더 비싸진** 꼴이 인쇄된다.
  */
  durationValue?: string | number | null
  durationUnit?: string | null
  priceBasis?: 'HOUR' | 'MONTH' | null
  hoursPerMonth?: number | null
}): Pick<DocumentLine, 'discountPercent' | 'isSpecialDiscount' | 'baseDiscountPercent' | 'specialDiscountPercent' | 'baseAmountMinor'> {
  const a = computeLine({
    quantity: l.quantity,
    unitPriceMinor: l.unitPriceMinor,
    discountPercent: l.discountPercent ?? 0,
    specialDiscountPercent: l.specialDiscountPercent ?? null,
    durationValue: l.durationValue ?? null,
    durationUnit: l.durationUnit ?? null,
    priceBasis: l.priceBasis ?? null,
    hoursPerMonth: l.hoursPerMonth ?? undefined,
  })
  return {
    discountPercent: String(a.appliedDiscountPct),
    isSpecialDiscount: a.isSpecial,
    baseDiscountPercent: String(Number(l.discountPercent ?? 0)),
    specialDiscountPercent: a.isSpecial ? String(Number(l.specialDiscountPercent)) : '',
    baseAmountMinor: a.baseLineTotalMinor.toString(),
  }
}

/**
 * 원화 환산 — **외화 견적일 때만**.
 *
 * 환율을 못 박아 둔 견적(옛 데이터·환율 조회 실패)은 빈 값으로 둔다.
 * 지어내지 않는 이유: 1:1로 환산하면 달러 견적이 원화로 1/1400 이 되어
 * **틀린 줄도 모르고 그럴듯한 숫자**가 문서에 찍힌다.
 */
function fxOf(
  q: { fxRate?: string | number | null; fxDate?: string | Date | null; totalMinor: bigint | string },
  currency: string,
): { totalKrwMinor: string; fxRate: string; fxDate: string } {
  const empty = { totalKrwMinor: '', fxRate: '', fxDate: '' }
  if (currency.toUpperCase() === 'KRW') return empty
  const rate = Number(q.fxRate ?? 0)
  if (!Number.isFinite(rate) || rate <= 0) return empty

  /*
    **자릿수는 `convertMinor` 가 안다**(KRW 0 ↔ USD 2).
    직접 곱하면 센트를 달러로 취급해 100배 틀린다 — 실제로 그랬다.
  */
  const fxDate = q.fxDate
    ? (q.fxDate instanceof Date ? q.fxDate.toISOString().slice(0, 10) : String(q.fxDate).slice(0, 10))
    : ''
  const krw = convertMinor({ amountMinor: BigInt(s(q.totalMinor)), currency }, 'KRW', [
    { base: currency.toUpperCase(), quote: 'KRW', rate, date: fxDate },
  ])
  if (krw === null) return empty
  return {
    totalKrwMinor: krw.toString(),
    fxRate: String(rate),
    // Date 를 String() 으로 자르면 「Thu Aug 27」이 된다(실측) — 위에서 ISO 로 만들어 뒀다
    fxDate,
  }
}

/** 저장된 키 목록을 **용어집 순서로** 추린다 — 보낸 차례가 달라도 같은 문서가 나온다 */
function pickKeys<K extends string>(got: readonly string[] | null | undefined, order: readonly K[]): K[] {
  if (!Array.isArray(got)) return []
  return order.filter((k) => got.includes(k))
}

/** 한 품목의 시간 축 — 어디서 왔는지까지 들고 다닌다 */
type HoursAxis = {
  start: string | null
  end: string | null
  days: number | null
  totalHours: number
  /** 기간이 센 개월. 기간이 없으면 undefined 이고 그때는 시간이 센다 */
  months?: number | null
}

/**
 * 이 품목의 시간 축을 어디서 셀지. **기간 칸이 먼저, 그 다음 날짜, 없으면 수량이다.**
 *
 * 근거가 셋인데 예전에는 둘만 봤다. 기간 칸(「2개월」)은 **금액을 바꾸는 값**이라
 * 가장 믿을 만한 근거이고, 날짜는 「언제」를 말하므로 그 다음이다. 날짜도 없으면
 * 「1,440 Hours」처럼 수량 칸이 시간인지 본다.
 *
 * 실측 2026-10-06: 품목 164줄 중 날짜를 적은 줄이 **0줄**이었다. 날짜만 보던 때는
 * 고객이 고른 시간당·월 금액이 통째로 사라졌다.
 *
 * 셋 다 없으면 null 이고, 그때는 환산을 지어내지 않는다.
 */
function hoursAxis(
  l: RateLine,
  hoursPerMonth: number,
): HoursAxis | null {
  const d = durationHours(l.durationValue, l.durationUnit, hoursPerMonth)
  if (d != null) {
    /*
      기간 칸이 이긴다. 날짜가 함께 있으면 **언제인지**는 날짜에서 가져오되
      **얼마나**는 기간 칸이 센다 — 둘이 어긋나면 사람이 마지막에 고친 쪽이 기간 칸이다.
    */
    const p = computePeriod(l.startDate, l.endDate, hoursPerMonth)
    return {
      start: p?.start ?? null,
      end: p?.end ?? null,
      days: l.durationUnit === 'DAY' ? Number(l.durationValue) : (p?.days ?? null),
      totalHours: d,
      months: monthsFromHours(d, hoursPerMonth),
    }
  }
  const p = computePeriod(l.startDate, l.endDate, hoursPerMonth)
  if (p) return { start: p.start, end: p.end, days: p.days, totalHours: p.totalHours, months: p.months }
  const h = hoursFromQuantity(l.unit, l.quantity)
  if (h == null) return null
  return { start: null, end: null, days: null, totalHours: h }
}

/** 환산에 필요한 품목의 칸들 */
type RateLine = {
  unit?: string | null
  quantity: string | number
  /** 「얼마 동안」 — 시간 축의 첫 근거다 */
  durationValue?: string | number | null
  durationUnit?: string | null
  startDate?: Date | string | null
  endDate?: Date | string | null
  lineTotalMinor: bigint | string
}

/**
 * 한 품목의 환산값. **시간 축이 없으면 null** — 셀 근거가 없다.
 *
 * 무엇이 진짜 값인지는 여기서 정하지 않는다. 월 금액은 «기간 총액 ÷ 개월»로,
 * 시간당은 «기간 총액 ÷ 총 시간»으로 되짚는다 — 저장된 합계에서 나오므로
 * 어느 쪽을 적어도 합계와 어긋나지 않는다(반올림 여부만 따로 말한다).
 */
function lineRate(
  l: RateLine,
  hoursPerMonth: number,
  wanted: boolean,
): DocumentLineRate | null {
  if (!wanted) return null
  const a = hoursAxis(l, hoursPerMonth)
  if (!a) return null
  const r = rateFromHours(Number(s(l.lineTotalMinor)), a.totalHours, hoursPerMonth, a.months)
  if (!r) return null
  return {
    start: a.start,
    end: a.end,
    months: r.months,
    days: a.days,
    totalHours: r.totalHours,
    monthlyMinor: r.monthlyMinor == null ? null : String(r.monthlyMinor),
    hourlyMinor: r.hourlyMinor == null ? null : String(r.hourlyMinor),
    hourlyExact: r.hourlyExact,
    hoursPerMonth,
  }
}

/**
 * 합계 영역의 환산. **모든 품목이 같은 기간일 때만** 센다.
 *
 * 기간이 섞인 견적에서 「시간당 얼마」를 한 줄로 적으면 그 숫자는 아무 품목의 것도 아니다 —
 * 고객이 어느 줄에 곱해도 안 맞는다. 그럴 때는 줄을 아예 안 그린다.
 */
function totalConv(
  lines: BuildQuoteDocumentInput['lines'],
  wanted: readonly TotalConvKey[],
  hoursPerMonth: number,
): DocumentTotalConv | null {
  if (wanted.length === 0 || lines.length === 0) return null
  const axes = lines.map((l) => hoursAxis(l, hoursPerMonth))
  const first = axes[0]
  if (!first) return null
  if (axes.some((a) => !a || a.start !== first.start || a.end !== first.end
    || a.totalHours !== first.totalHours)) return null

  // 품목 금액의 합 — 할인이 반영된 값이다(lineTotalMinor)
  const total = lines.reduce((acc, l) => acc + BigInt(s(l.lineTotalMinor)), BigInt(0))
  const r = rateFromHours(Number(total), first.totalHours, hoursPerMonth, first.months)
  if (!r) return null
  return {
    monthlyMinor: r.monthlyMinor == null ? null : String(r.monthlyMinor),
    months: r.months,
    hourlyMinor: r.hourlyMinor == null ? null : String(r.hourlyMinor),
    hourlyExact: r.hourlyExact,
    totalHours: r.totalHours,
    hoursPerMonth,
  }
}

export function buildQuoteDocument(input: BuildQuoteDocumentInput): QuoteDocument {
  const currency = (input.quote.currency ?? 'KRW').toUpperCase()
  const validUntil = dateKey(input.quote.validUntil)
  const issuedOn = dateKey(input.quote.issuedOn) ?? dateKey(input.quote.createdAt)

  /*
    **금액 표시 선택.** 아무것도 안 고르면 빈 목록이고, 그러면 지금까지와 똑같은 문서가 나온다 —
    새 칸이 생겼다고 옛 견적서의 모양이 바뀌면 안 된다.
  */
  const axisKeys = pickKeys<RateAxisKey>(input.quote.rateAxisKeys, RATE_AXIS_ORDER)
  const noteKeys = pickKeys<LineNoteKey>(input.quote.lineNoteKeys, LINE_NOTE_ORDER)
  const convKeys = pickKeys<TotalConvKey>(input.quote.totalConvKeys, TOTAL_CONV_ORDER)
  const hoursPerMonth = input.quote.rateHoursPerMonth ?? DEFAULT_HOURS_PER_MONTH

  return {
    documentTitle: QUOTE.documentTitle,
    supplier: {
      name: text(input.supplier.name),
      bizNo: text(input.supplier.bizNo),
      ceo: text(input.supplier.ceo),
      address: text(input.supplier.address),
      phone: text(input.supplier.phone),
      fax: text((input.supplier as { fax?: string | null }).fax),
      bizType: primaryLine(input.supplier.bizType),
      bizItem: primaryLine(input.supplier.bizItem),
      terms: text(input.supplier.terms),
    },
    owner: {
      name: text(input.owner?.name),
      title: text(input.owner?.title),
      email: text(input.owner?.email),
      phone: text(input.owner?.phone),
    },
    customer: {
      // 회사가 없는 딜도 있다(개인·기관). 그럴 때 「귀중」 앞을 비우면 문서가 아니다
      companyName: text(input.customer.companyName) || text(input.customer.fallbackName),
      // 경칭은 저장된 값이 아니라 문서가 붙인다 — 「귀중」과 같은 자리의 예의다
      personName: text(input.customer.personName)
        ? withContactHonorific(text(input.customer.personName))
        : null,
      phone: text(input.customer.personPhone),
    },
    meta: {
      quoteNo: input.quote.quoteNo,
      title: input.quote.title,
      revision: Number(input.quote.revision ?? 1) > 1 ? `Rev.${input.quote.revision}` : '',
      variantLabel: text(input.quote.variantLabel) || '',
      // 안 주면 편다 — 원본에 있던 것을 우리가 기본으로 숨기면 그게 이번에 고친 결함이다
      printComponents: input.quote.printComponents === 'collapse' ? 'collapse' : 'expand',
      rateAxisKeys: axisKeys,
      lineNoteKeys: noteKeys,
      totalConvKeys: convKeys,
      hoursPerMonth,
      issuedOn,
      validUntil,
      currency,
      /*
        **둘 중 하나라도 참이면 지난 것이다.**

        저장된 `expired` 는 «보낸 견적이 기한을 넘겼나»를 본다(markExpired 는 SENT 만 판정한다).
        업무 흐름으로는 맞다 — 안 보낸 초안은 «만료»가 아니다.
        그런데 **문서는 다르다.** 고객이 받는 종이에 「유효기간 2026-01-31」이 찍히는데
        오늘이 8월이면, 상태가 무엇이든 그 문서는 보내면 안 된다.
        `??` 로 저장 판정을 우선하면 초안은 영원히 «만료 아님»이라 경고가 안 뜬다
        (실브라우저에서 잡았다 — 7개월 지난 견적이 아무 표시 없이 그려졌다).

        날짜 비교는 문자열로 충분하다 — YYYY-MM-DD 는 사전순 = 날짜순이고,
        둘 다 KST 로 만들어진 키다.
      */
      expired: (input.quote.expired ?? false)
        || (validUntil !== null && validUntil < input.todayKey),
    },
    sections: (input.sections ?? []).map((sec) => ({
      id: sec.id,
      name: sec.name,
      subtotalMinor: s(sec.subtotalMinor ?? 0),
    })),
    lines: input.lines.map((l, i) => ({
      no: i + 1,
      sectionId: l.sectionId ?? null,
      name: l.name,
      // 첫 줄이 규격, 아래가 구성 — 가르는 규칙은 quote-spec 한 곳이다
      spec: splitSpec(l.descriptionMd).spec || null,
      components: splitSpec(l.descriptionMd).components,
      unit: text(l.unit) || null,
      quantity: s(l.quantity),
      duration: durationOf(l, hoursPerMonth),
      unitPriceMinor: s(l.unitPriceMinor),
      ...discountOf({ ...l, hoursPerMonth }),
      amountMinor: s(l.lineTotalMinor),
      remark: text(l.remark) || null,
      billing: l.billing === 'ANNUAL' ? 'ANNUAL' as const : 'ONCE' as const,
      // 가격 기준에서 왔는데 금액이 없는 줄 — 0원으로 인쇄하면 「공짜」로 읽힌다
      amountLabel: l.priceSource === 'LIST' && (l.listPriceMinor === null || l.listPriceMinor === undefined)
        && (l.ratioPct === null || l.ratioPct === undefined) && BigInt(s(l.lineTotalMinor)) === BigInt(0)
        && BigInt(s(l.unitPriceMinor)) === BigInt(0) ? QUOTE.surveySeparate : null,
      rate: lineRate(l, hoursPerMonth, axisKeys.length > 0 || noteKeys.length > 0),
    })),
    totals: {
      conv: totalConv(input.lines, convKeys, hoursPerMonth),
      subtotalMinor: s(input.quote.subtotalMinor),
      /*
        **할인은 저장된 값 그대로다.** 예전엔 절사가 할인에 섞여 저장돼서 여기서 되뺐는데,
        이제 절사는 세금 뒤 **총액**에 걸리므로 할인과 아예 다른 축이다(quote-math).
        되빼면 오히려 할인이 절사액만큼 작아진다.
      */
      // 묶음 절사는 할인 줄에 합친다 — 지난 견적은 0 이라 예전과 같다
      discountMinor: s(BigInt(s(input.quote.discountMinor)) + BigInt(s(input.quote.sectionRoundingMinor ?? 0))),
      /*
        저장하지 않고 **여기서 만든다** — 파생값을 저장하면 두 값이 어긋날 수 있고,
        어긋나면 어느 쪽이 진짜인지 아무도 모른다.
      */
      netTotalMinor: s(
        BigInt(s(input.quote.subtotalMinor))
        - BigInt(s(input.quote.discountMinor))
        - BigInt(s(input.quote.sectionRoundingMinor ?? 0))
        + BigInt(s(input.quote.taxMinor)),
      ),
      annualMinor: s(input.quote.annualMinor ?? 0),
      sectionRoundingMinor: s(input.quote.sectionRoundingMinor ?? 0),
      roundingMinor: s(input.quote.roundingMinor ?? 0),
      ...fxOf(input.quote, currency),
      taxMinor: s(input.quote.taxMinor),
      totalMinor: s(input.quote.totalMinor),
      totalInWords: hangulAmount(input.quote.totalMinor, currency),
    },
    // 고른 조건이 있으면 그것을, 없으면 설정의 기본 조건을 줄 단위로
    terms: (input.termsExact || (input.selectedTerms && input.selectedTerms.length > 0))
      ? (input.selectedTerms ?? []).map((t) => t.trim()).filter((t) => t !== '')
      : text(input.supplier.terms).split('\n').map((t) => t.trim()).filter((t) => t !== ''),
    customerNote: noteToPlain(text(input.quote.notesMd)) || null,
    customerNoteHtml: noteToHtml(text(input.quote.notesMd)) || null,
  }
}

// ------------------------------------------------------------
// 문서가 스스로를 검사한다
// ------------------------------------------------------------

/**
 * 인쇄 전 검사 — **저장본과 문서가 어긋났는지**만 본다.
 *
 * 왜 인쇄 시점인가: 이 문서는 고객에게 나간다. 서버 저장 시점의 검사(I1~I5)를
 * 통과했더라도 그 뒤에 데이터가 손으로 고쳐졌을 수 있다.
 * **나가기 직전이 마지막 기회**다.
 *
 * **항등식이 되는 검사는 안 건다.** 항목 하나를 한 섹션으로 보면 I1 은
 * «lineSum === lineSum» 이 되어 무엇을 넣어도 통과한다 —
 * 그런 가드는 통과해도 아무것도 보증하지 않으면서 «검사했다»는 착각만 준다.
 * 여기서 실제로 어긋날 수 있는 것은 둘뿐이다:
 *
 *   ① 항목 합(할인 후) 과 저장된 «소계 − 할인» 이 다르다 → 표와 합계가 따로 논다
 *   ② «소계 − 할인 + 세액» 과 저장된 총액이 다르다 → 고객이 받는 청구액이 틀린다
 */
export function verifyDocument(doc: QuoteDocument): Violation[] {
  // 매년 줄은 합계에 안 들어간다 — 1회 줄만 더한다(지난 견적은 전부 1회라 예전과 같다)
  const lineSum = doc.lines.filter((l) => l.billing !== 'ANNUAL').reduce((a, l) => a + BigInt(l.amountMinor), BigInt(0))
  // 할인 줄에 묶음 절사가 합쳐져 있다 — 줄 합과 견줄 때는 되더한다
  const sectionRounding = BigInt(doc.totals.sectionRoundingMinor ?? '0')

  // 저장된 소계는 **할인 전** 금액이다(quote-math.computeTotals).
  // 항목의 amountMinor 는 **할인 후**이므로 비교 대상은 «소계 − 할인» 이다.
  const net = BigInt(doc.totals.subtotalMinor)
  const discount = BigInt(doc.totals.discountMinor)
  /*
    **절사는 총액에서 뺀다.** 문서는 할인과 절사를 두 줄로 나눠 보여 주고,
    절사는 세금 뒤에 온다 — 그러니 검사도 같은 순서로 봐야 한다.
    한쪽만 절사를 모르면 계산이 맞는 견적이 위반으로 잡혀 **내보내기가 막힌다**
    (실측: 절사 37,000원에 위반 1건 — 계산은 맞는데 파일이 안 나갔다).
  */
  const rounding = BigInt(doc.totals.roundingMinor ?? '0')
  const tax = BigInt(doc.totals.taxMinor)
  const gross = BigInt(doc.totals.totalMinor)
  const proposed = net - discount

  return [
    ...checkI2([{ id: '항목', subtotalMinor: lineSum }], proposed + sectionRounding),
    ...checkI5({
      netMinor: net, proposedNetMinor: proposed, taxMinor: tax,
      grossMinor: gross, roundingMinor: rounding,
    }),
  ]
}

/**
 * 이 견적서가 **할인을 말해야 하나**.
 *
 * **왜 판정을 따로 두나**: 할인을 하나도 안 준 견적서에 「할인 0원」이 찍히면,
 * 받는 사람은 그것을 «빈칸»이 아니라 «일부러 안 줬다»로 읽는다
 * (사용자 지적 2026-09-20: 「할인이 없는데 할인이 나오면 일부러 안 해 주는 것 같지 않나」).
 * 안 준 것을 굳이 적어 보내는 문서는 없다.
 *
 * **셋이 같은 답을 봐야 한다.** 화면·엑셀이 각자 판정하면 화면엔 없는 할인 칸이
 * 파일엔 남는 날이 오고, 그때부터 같은 견적이 두 얼굴을 갖는다.
 *
 * 합계와 항목을 **둘 다** 본다: 합계 할인액이 0 이어도 특별가 줄은 「30% → 80%」라는
 * 할 말이 남아 있고, 반대로 항목 할인율이 전부 0 이어도 합계에 할인이 잡힐 수 있다.
 */
/**
 * 비고 열을 세우나 — **한 줄이라도 비고가 있을 때만**.
 *
 * 늘 세우면 비고를 안 쓰는 견적에서 빈 열이 폭을 먹고, 그만큼 품목 이름이 좁아져
 * 두 줄로 부서진다. 할인 열이 같은 이유로 같은 규칙을 쓴다.
 */
export function hasRemark(doc: Pick<QuoteDocument, 'lines'>): boolean {
  return doc.lines.some((l) => (l.remark ?? '') !== '')
}

export function hasDiscount(doc: Pick<QuoteDocument, 'lines' | 'totals'>): boolean {
  if ((doc.totals.discountMinor ?? '0') !== '0') return true
  return doc.lines.some((l) => l.isSpecialDiscount || l.discountPercent !== '0')
}

/** 문서를 내보내도 되나 — 공급자 정보가 비면 «상호 없는 견적서»가 나간다 */
export function missingSupplierFields(doc: QuoteDocument): SupplierField[] {
  return SUPPLIER_ORDER.filter((f) => !SUPPLIER_OPTIONAL.has(f) && doc.supplier[f] === '')
}

export { SUPPLIER_ORDER, SUPPLIER_LABEL, type SupplierField }
