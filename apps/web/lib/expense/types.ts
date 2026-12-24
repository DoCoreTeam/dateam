/**
 * 영수증 정산 창구의 주고받는 꼴 — 서버 창구와 화면이 같이 읽는다 (P0191)
 *
 * 원본은 DARA(FastAPI) 의 schemas.py 다. 거기서는 snake_case 로 주고받고 화면이 camelCase 로
 * 바꿨는데, 여기서는 처음부터 camelCase 한 벌로 간다. 날짜는 카드 승인 시각 'YYYY.MM.DD.HH:mm:ss' 문자열,
 * 금액은 원 단위 number 다. 사용자 이름은 화면이 보내지 않고 서버가 로그인한 사람의 이름을 쓴다.
 */
import type { CardType } from './rules.ts'

/** OCR 한 장의 결과. POST /api/expense/scan 의 응답 */
export interface ReceiptScanResult {
  filename: string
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
  /** 이미 정산한 영수증과 같으면 '저장된 정산 내역', 아니면 null */
  duplicateOf: string | null
  /** 같은 이미지를 전에 읽어 AI 를 다시 부르지 않았으면 true */
  cached: boolean
}

/** 정산서에 넣을 영수증 한 장. 화면 검토 뒤의 값 */
export interface ReceiptInput {
  useDate: string
  vendorName: string
  businessNumber?: string
  totalAmount: number
  vat: number
  serviceCharge?: number
  vatCalculated?: boolean
  cardType?: CardType
  cardNumber?: string
  transportFrom?: string | null
  transportTo?: string | null
  originalFilename?: string
  imageHash?: string | null
  expenseDetail?: string
  attendees?: string
  nationalProject?: string
}

/**
 * POST /api/expense/settlements 의 본문. 둘 중 하나만 준다
 *   receipts: 검토한 영수증으로 새로 만든다
 *   receiptIds: 정산서 없이 저장해 둔 영수증(settlementId 가 null)을 골라 만든다
 */
export interface SettlementCreateInput {
  cardType?: CardType
  cardNumber?: string
  nationalProject?: string
  expenseDetail?: string
  attendees?: string
  receipts?: ReceiptInput[]
  receiptIds?: string[]
  allowDuplicates?: boolean
}

/** POST /api/expense/receipts 의 본문, 정산서 없이 영수증만 저장한다 */
export interface ReceiptSaveInput {
  cardType?: CardType
  cardNumber?: string
  nationalProject?: string
  expenseDetail?: string
  attendees?: string
  receipts: ReceiptInput[]
  allowDuplicates?: boolean
}

export interface ReceiptSaveResult {
  receiptIds: string[]
  receiptCount: number
  totalAmount: number
}

export interface SettlementCreateResult {
  settlementId: string
  fileId: string
  excelFilename: string
  zipFilename: string
  totalAmount: number
  receiptCount: number
}

export interface DuplicateReceipt {
  index: number
  filename: string
  vendorName: string
  reason: 'in_request' | 'already_saved'
  duplicateOf: string
  matchedBy: 'image' | 'content'
}

/** 409 응답 본문. code 로 두 경우를 가른다 */
export type SettlementConflict =
  | { code: 'DUPLICATE_RECEIPTS'; duplicates: DuplicateReceipt[]; error: string }
  | { code: 'DUPLICATE_SETTLEMENT'; settlementId: string; fileId: string; excelFilename: string; zipFilename: string; error: string }

/** GET /api/expense/settlements 목록 한 줄 */
export interface SettlementSummary {
  id: string
  createdAt: string
  userName: string
  cardType: string
  cardNumber: string
  nationalProject: string
  expenseDetail: string
  attendees: string
  totalReceipts: number
  totalAmount: number
  fileId: string
  excelFilename: string
  zipFilename: string
}

/** GET /api/expense/receipts 목록 한 줄 */
export interface ReceiptRow {
  id: string
  /** 든 정산서, null 이면 정산서 미생성 (영수증만 저장) */
  settlementId: string | null
  userName: string
  cardType: string
  cardNumber: string
  vendorName: string
  totalAmount: number
  vat: number
  serviceCharge: number
  useDate: string
  businessNumber: string
  expenseDetail: string
  attendees: string
  nationalProject: string
  renamedFilename: string
  originalFilename: string
  transportFrom: string | null
  transportTo: string | null
  imageHash: string | null
  /** 원본 이미지가 드라이브에 있으면 true, 없으면 썸네일 자리를 비운다 */
  hasImage: boolean
  createdAt: string
}

/** PATCH /api/expense/receipts/{id} 의 본문, 준 칸만 고친다 */
export interface ReceiptPatch {
  vendorName?: string
  totalAmount?: number
  vat?: number
  serviceCharge?: number
  useDate?: string
  businessNumber?: string
  cardType?: CardType
  cardNumber?: string
  expenseDetail?: string
  attendees?: string
  nationalProject?: string
}

/** POST /api/expense/receipts/export 의 본문, 고른 영수증으로 즉석 정산서 */
export interface ReceiptExportInput {
  receiptIds: string[]
  format: 'excel' | 'zip'
}

/** GET /api/expense/stats */
export interface ExpenseStats {
  totalCount: number
  totalAmount: number
  corpCount: number
  corpAmount: number
  persCount: number
  persAmount: number
  /** 이번 달(KST) 승인 영수증 */
  monthCount: number
  monthAmount: number
  /** 정산서 없이 저장한 영수증 (정산서 미생성) */
  unsettledCount: number
  unsettledAmount: number
}

/** 오류 응답 본문 */
export interface ExpenseError { error: string }
