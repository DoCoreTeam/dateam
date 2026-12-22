// 영수증 정산 창구의 값 검사와 행 변환 — 순수 함수만 (P0191 I05)
//
// service.ts 는 server-only 라 시험이 못 연다. 본문 검사, 409 본문, DB 행 -> 응답 꼴 변환을 여기 따로 둔다
// 밖에서 온 값(LOOP.md 7절 ③)은 전부 여기서 형과 길이를 본다

import {
  type CardType,
  DEFAULT_NATIONAL_PROJECT,
  normalizeDateTime,
} from './rules.ts'
import type {
  ReceiptExportInput,
  ReceiptInput,
  ReceiptPatch,
  ReceiptRow,
  SettlementConflict,
  SettlementCreateInput,
  SettlementSummary,
} from './types.ts'

export const CARD_TYPES: readonly CardType[] = ['법인카드', '개인카드']
export const PERSONAL_CARD: CardType = '개인카드'
export const IMAGE_HASH_RE = /^[0-9a-f]{64}$/
export const IN_CHUNK = 200
export const MAX_RECEIPTS_PER_SETTLEMENT = 300
const MAX_TEXT = 1000
const MAX_FILENAME = 255

/** 화면에 나가는 오류 말 */
export const EXPENSE_MSG = {
  unauthorized: '로그인이 필요합니다.',
  openDenied: '영수증 정산을 열 권한이 없습니다. 필요하면 관리자에게 요청해 주세요.',
  badJson: '요청 형식이 올바르지 않습니다.',
  notFoundReceipt: '영수증을 찾을 수 없습니다.',
  notFoundSettlement: '정산서를 찾을 수 없습니다.',
  notFoundImage: '이미지를 찾을 수 없습니다.',
  badId: '올바르지 않은 id 입니다.',
  badHash: '유효하지 않은 이미지 해시입니다.',
  noSelection: '선택된 영수증이 없습니다.',
  noReceipts: '정산서에 넣을 영수증이 없습니다.',
  tooManyReceipts: '한 번에 넣을 수 있는 영수증 수를 넘었습니다.',
  noFile: '영수증 파일이 없습니다.',
  badType: '허용되지 않는 파일 형식입니다. PNG, JPG, PDF 로 올려 주세요.',
  tooLarge: '파일 크기가 20MB를 초과합니다.',
  internal: '처리 중 오류가 났습니다. 잠시 뒤 다시 시도해 주세요.',
  dupReceipts: (n: number) => `중복 영수증 ${n}건이 있습니다.`,
  dupSettlement: '동일한 영수증으로 이미 정산서가 생성되었습니다.',
} as const

/** 상태 코드와 사용자에게 보일 말을 함께 든 오류 */
export class ExpenseError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/** 409 본문을 그대로 든 오류 */
export class ExpenseConflict extends Error {
  constructor(readonly body: SettlementConflict) {
    super(body.error)
  }
}


// ── 값 검사 ─────────────────────────────────────────────

export function asObject(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ExpenseError(400, EXPENSE_MSG.badJson)
  return v as Record<string, unknown>
}

export function optText(v: unknown, field: string, max = MAX_TEXT): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new ExpenseError(400, `${field} 값이 글자가 아닙니다.`)
  return v.trim().slice(0, max)
}

export function optAmount(v: unknown, field: string): number | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw new ExpenseError(400, `${field} 값은 0 이상의 숫자여야 합니다.`)
  }
  return v
}

export function optCardType(v: unknown): CardType | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v === 'string' && (CARD_TYPES as readonly string[]).includes(v)) return v as CardType
  throw new ExpenseError(400, '카드 구분은 법인카드 또는 개인카드여야 합니다.')
}

export function optHash(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || !IMAGE_HASH_RE.test(v)) throw new ExpenseError(400, EXPENSE_MSG.badHash)
  return v
}

export function optDate(v: unknown, field: string): string | undefined {
  const t = optText(v, field, 64)
  return t === undefined ? undefined : normalizeDateTime(t)
}

export function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

export function chunks<T>(list: T[], size = IN_CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

// ── 행 모양 ─────────────────────────────────────────────

export interface SettlementDbRow {
  id: string
  user_name: string
  card_type: string
  card_number: string
  national_project: string
  expense_detail: string
  attendees: string
  total_receipts: number
  file_id: string
  excel_filename: string
  zip_filename: string
  created_at: string
}

export interface ReceiptDbRow {
  id: string
  settlement_id: string
  original_filename: string
  renamed_filename: string
  use_date: string
  vendor_name: string
  business_number: string
  total_amount: number | string
  vat: number | string
  service_charge: number | string
  card_type: string
  card_number: string
  transport_from: string | null
  transport_to: string | null
  image_hash: string | null
  expense_detail: string
  attendees: string
  national_project: string
  created_at: string
  expense_settlements?: SettlementDbRow | SettlementDbRow[] | null
}

export const SETTLEMENT_COLS =
  'id, user_name, card_type, card_number, national_project, expense_detail, attendees, total_receipts, file_id, excel_filename, zip_filename, created_at'
export const RECEIPT_COLS =
  'id, settlement_id, original_filename, renamed_filename, use_date, vendor_name, business_number, total_amount, vat, service_charge, card_type, card_number, transport_from, transport_to, image_hash, expense_detail, attendees, national_project, created_at'
export const RECEIPT_WITH_SETTLEMENT = `${RECEIPT_COLS}, expense_settlements(${SETTLEMENT_COLS})`

export function settlementOf(r: ReceiptDbRow): SettlementDbRow | null {
  const s = r.expense_settlements
  if (Array.isArray(s)) return s[0] ?? null
  return s ?? null
}

export function toReceiptRow(r: ReceiptDbRow, imageHashes: Set<string>): ReceiptRow {
  const s = settlementOf(r)
  return {
    id: r.id,
    settlementId: r.settlement_id,
    userName: s?.user_name ?? '',
    cardType: r.card_type || s?.card_type || PERSONAL_CARD,
    cardNumber: r.card_number || s?.card_number || '',
    vendorName: r.vendor_name,
    totalAmount: num(r.total_amount),
    vat: num(r.vat),
    serviceCharge: num(r.service_charge),
    useDate: r.use_date,
    businessNumber: r.business_number,
    expenseDetail: r.expense_detail || s?.expense_detail || '',
    attendees: r.attendees || s?.attendees || '',
    nationalProject: r.national_project || s?.national_project || DEFAULT_NATIONAL_PROJECT,
    renamedFilename: r.renamed_filename,
    originalFilename: r.original_filename,
    transportFrom: r.transport_from,
    transportTo: r.transport_to,
    imageHash: r.image_hash,
    hasImage: !!r.image_hash && imageHashes.has(r.image_hash),
    createdAt: r.created_at,
  }
}

export function toSettlementSummary(s: SettlementDbRow, totalAmount: number): SettlementSummary {
  return {
    id: s.id,
    createdAt: s.created_at,
    userName: s.user_name,
    cardType: s.card_type,
    cardNumber: s.card_number,
    nationalProject: s.national_project,
    expenseDetail: s.expense_detail,
    attendees: s.attendees,
    totalReceipts: s.total_receipts,
    totalAmount,
    fileId: s.file_id,
    excelFilename: s.excel_filename,
    zipFilename: s.zip_filename,
  }
}


export function readPatch(raw: unknown): ReceiptPatch {
  const o = asObject(raw)
  return {
    vendorName: optText(o.vendorName, '업체명'),
    totalAmount: optAmount(o.totalAmount, '총액'),
    vat: optAmount(o.vat, '부가세'),
    serviceCharge: optAmount(o.serviceCharge, '봉사료'),
    useDate: optDate(o.useDate, '사용일시'),
    businessNumber: optText(o.businessNumber, '사업자등록번호', 64),
    cardType: optCardType(o.cardType),
    cardNumber: optText(o.cardNumber, '카드번호', 64),
    expenseDetail: optText(o.expenseDetail, '지출내역'),
    attendees: optText(o.attendees, '참석자'),
    nationalProject: optText(o.nationalProject, '국책사업비 집행여부'),
  }
}


export interface CleanReceipt {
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
  originalFilename: string
  imageHash: string | null
  expenseDetail: string
  attendees: string
  nationalProject: string
}

export function readReceiptInput(raw: unknown, defaults: { cardType: CardType }): CleanReceipt {
  const o = asObject(raw) as Partial<Record<keyof ReceiptInput, unknown>>
  const useDate = optDate(o.useDate, '사용일시') ?? ''
  const vendorName = optText(o.vendorName, '업체명')
  const totalAmount = optAmount(o.totalAmount, '총액')
  const vat = optAmount(o.vat, '부가세')
  if (vendorName === undefined || totalAmount === undefined || vat === undefined) {
    throw new ExpenseError(400, '영수증마다 업체명, 총액, 부가세가 있어야 합니다.')
  }
  return {
    useDate,
    vendorName,
    businessNumber: optText(o.businessNumber, '사업자등록번호', 64) ?? '',
    totalAmount,
    vat,
    serviceCharge: optAmount(o.serviceCharge, '봉사료') ?? 0,
    vatCalculated: o.vatCalculated === true,
    cardType: optCardType(o.cardType) ?? defaults.cardType,
    cardNumber: optText(o.cardNumber, '카드번호', 64) ?? '',
    transportFrom: optText(o.transportFrom, '출발지', 200) || null,
    transportTo: optText(o.transportTo, '도착지', 200) || null,
    originalFilename: optText(o.originalFilename, '파일명', MAX_FILENAME) ?? '',
    imageHash: optHash(o.imageHash),
    expenseDetail: optText(o.expenseDetail, '지출내역') ?? '',
    attendees: optText(o.attendees, '참석자') ?? '',
    nationalProject: optText(o.nationalProject, '국책사업비 집행여부') ?? '',
  }
}

export interface CleanSettlementInput {
  cardType: CardType
  cardNumber: string
  nationalProject: string
  expenseDetail: string
  attendees: string
  allowDuplicates: boolean
  receipts: CleanReceipt[]
}

export function readSettlementInput(raw: unknown): CleanSettlementInput {
  const o = asObject(raw) as Partial<Record<keyof SettlementCreateInput, unknown>>
  const cardType = optCardType(o.cardType) ?? PERSONAL_CARD
  if (!Array.isArray(o.receipts) || o.receipts.length === 0) throw new ExpenseError(400, EXPENSE_MSG.noReceipts)
  if (o.receipts.length > MAX_RECEIPTS_PER_SETTLEMENT) throw new ExpenseError(400, EXPENSE_MSG.tooManyReceipts)
  return {
    cardType,
    cardNumber: optText(o.cardNumber, '카드번호', 64) ?? '',
    nationalProject: optText(o.nationalProject, '국책사업비 집행여부') ?? '',
    expenseDetail: optText(o.expenseDetail, '지출내역') ?? '',
    attendees: optText(o.attendees, '참석자') ?? '',
    allowDuplicates: o.allowDuplicates === true,
    receipts: o.receipts.map((r) => readReceiptInput(r, { cardType })),
  }
}


export function readExportInput(raw: unknown, isUuid: (v: unknown) => boolean): { ids: string[]; format: 'excel' | 'zip' } {
  const o = asObject(raw) as Partial<Record<keyof ReceiptExportInput, unknown>>
  const format = o.format === 'zip' ? 'zip' : o.format === 'excel' ? 'excel' : null
  if (!format) throw new ExpenseError(400, '형식은 excel 또는 zip 이어야 합니다.')
  if (!Array.isArray(o.receiptIds) || o.receiptIds.length === 0) throw new ExpenseError(400, EXPENSE_MSG.noSelection)
  if (o.receiptIds.length > MAX_RECEIPTS_PER_SETTLEMENT) throw new ExpenseError(400, EXPENSE_MSG.tooManyReceipts)
  if (!o.receiptIds.every((id) => isUuid(id))) throw new ExpenseError(400, EXPENSE_MSG.badId)
  return { ids: [...new Set(o.receiptIds as string[])], format }
}

