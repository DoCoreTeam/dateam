// 영수증 OCR 응답 후처리 — 순수 함수 (DARA 명세 4.1 후처리)
//
// ocr.ts 는 server-only 라 시험이 못 연다. 그래서 판정만 여기 따로 둔다

import { EXPENSE_OCR_BLOCK_REASON, EXPENSE_OCR_MSG } from '../terms/expense.ts'
import {
  type CardType,
  estimateVat,
  fixYear,
  normalizeDateTime,
  revalidateCardType,
} from './rules.ts'

export interface ReceiptOcr {
  useDate: string
  vendorName: string
  businessNumber: string
  totalAmount: number
  vat: number
  serviceCharge: number
  vatCalculated: boolean
  cardType: CardType
  cardNumber: string
  transportFrom: string | null
  transportTo: string | null
  imageHash: string
}

export type ParsedReceipt = Omit<ReceiptOcr, 'imageHash'>

export const RECEIPT_PARSE_ERROR = '영수증 내용을 읽지 못했습니다. 사진을 다시 찍어 올려 주세요.'

const EMPTY_WORDS: readonly string[] = ['', 'null', 'none', 'undefined']

function isBlank(v: unknown): boolean {
  if (v === null || v === undefined) return true
  if (typeof v === 'string') return EMPTY_WORDS.includes(v.trim().toLowerCase())
  return false
}

/** 숫자 또는 "12,345원" 같은 문자열을 숫자로. 못 읽으면 null */
function toNumber(v: unknown): number | null {
  if (isBlank(v)) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const cleaned = v.replace(/[,\s원₩]/g, '')
    if (!cleaned) return null
    const n = Number(cleaned)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function toText(v: unknown): string {
  if (isBlank(v)) return ''
  return String(v).trim()
}

function toNullableText(v: unknown): string | null {
  const t = toText(v)
  return t ? t : null
}

function toCardType(v: unknown): CardType {
  const t = toText(v)
  return t === '법인카드' || t === '개인카드' ? t : '개인카드'
}

function toDate(v: unknown): string {
  const t = toText(v)
  return t ? normalizeDateTime(fixYear(t)) : ''
}

function pickObject(raw: unknown): Record<string, unknown> {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (!first || typeof first !== 'object' || Array.isArray(first)) throw new Error(RECEIPT_PARSE_ERROR)
  return first as Record<string, unknown>
}

/** 모델 응답(JSON 객체)을 영수증 값으로 바꾼다 (명세 4.1 후처리) */
export function parseReceiptJson(raw: unknown): ParsedReceipt {
  const o = pickObject(raw)
  const totalAmount = toNumber(o.total_amount) ?? 0
  const rawVat = toNumber(o.vat)
  const vatCalculated = rawVat === null
  return {
    useDate: toDate(o.use_date),
    vendorName: toText(o.vendor_name),
    businessNumber: toText(o.business_number),
    totalAmount,
    vat: vatCalculated ? estimateVat(totalAmount) : rawVat,
    serviceCharge: toNumber(o.service_charge) ?? 0,
    vatCalculated,
    cardType: toCardType(o.card_type),
    cardNumber: toText(o.card_number),
    transportFrom: toNullableText(o.transport_from),
    transportTo: toNullableText(o.transport_to),
  }
}

/**
 * 캐시에 넣는 모양. DARA ocr_cache.ocr_json 과 같은 snake_case 키를 쓴다 —
 * 옮겨 온 옛 캐시와 새 캐시를 같은 규칙으로 읽기 위해서다 (명세 1.4)
 */
export function toCacheJson(r: ParsedReceipt): Record<string, unknown> {
  return {
    use_date: r.useDate,
    vendor_name: r.vendorName,
    business_number: r.businessNumber,
    total_amount: r.totalAmount,
    vat: r.vat,
    service_charge: r.serviceCharge,
    vat_calculated: r.vatCalculated,
    card_type: r.cardType,
    card_number: r.cardNumber,
    transport_from: r.transportFrom,
    transport_to: r.transportTo,
  }
}

/**
 * 캐시 적중 때 값을 되살린다 (명세 4 단계 4).
 * 날짜는 다시 정규화하고 카드 종류는 카드번호로 다시 판정한다, 부가세 추산 여부는 저장된 값을 따른다
 */
export function fromCachedJson(raw: unknown): ParsedReceipt {
  const o = pickObject(raw)
  const base = parseReceiptJson(o)
  const storedVat = toNumber(o.vat)
  const flag = o.vat_calculated
  const vatCalculated = storedVat === null ? true : flag === true || flag === 1 || flag === '1' || flag === 'true'
  return {
    ...base,
    vat: storedVat === null ? base.vat : storedVat,
    vatCalculated,
    cardType: revalidateCardType(toText(o.card_type), base.cardNumber),
  }
}

/**
 * 아무것도 못 읽은 판독. 업체명 금액 일시 사업자번호가 다 비면 영수증을 읽은 것이 아니다.
 * 이것을 성공으로 캐시에 넣으면 같은 파일을 다시 올려도 영영 빈 칸이 돌아온다
 */
export function isEmptyReceipt(r: ParsedReceipt): boolean {
  return !r.vendorName && r.totalAmount === 0 && !r.useDate && !r.businessNumber
}

/** 공통 호출기의 실패 사유(GeminiFailureReason 글자)를 사람이 읽을 말로. 시험이 열 수 있게 여기 둔다 */
export function ocrFailureMessage(reason: string, blockReason?: string | null): string {
  switch (reason) {
    case 'bad_input': return EXPENSE_OCR_MSG.badInput
    case 'blocked': return EXPENSE_OCR_MSG.blocked(EXPENSE_OCR_BLOCK_REASON[blockReason ?? ''] ?? EXPENSE_OCR_BLOCK_REASON.other)
    case 'auth': return EXPENSE_OCR_MSG.auth
    case 'quota': return EXPENSE_OCR_MSG.quota
    case 'no_model': return EXPENSE_OCR_MSG.noModel
    case 'timeout': return EXPENSE_OCR_MSG.timeout
    case 'bad_json':
    case 'truncated': return EXPENSE_OCR_MSG.badJson
    default: return EXPENSE_OCR_MSG.other
  }
}
