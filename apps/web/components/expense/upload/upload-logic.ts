/**
 * 영수증 올리기 흐름의 순수 규칙 (P0191 I07a)
 *
 * DARA 의 useOcr, useDraftWork, ResultPreview 안에 흩어져 있던 판단을 화면 밖으로 꺼냈다.
 * 컴포넌트 안의 식은 실브라우저 말고 검증할 수단이 없어서, 고를 것(중복 표시, 합계, 보낼 본문,
 * 초안 보존 기간, 동시 처리)은 여기서 정하고 upload-logic.test.ts 가 잰다.
 */
import type { ReceiptScanResult, ReceiptInput, SettlementCreateInput } from '../../../lib/expense/types.ts'
import type { CardType } from '../../../lib/expense/rules.ts'
import { UPLOAD_ZONE, SCAN_ERROR, WEEKDAY_SHORT, wonText } from '../../../lib/terms/expense-upload.ts'
import { fmtNumOr } from '../../../lib/ui/number-format.ts'

/** 동시에 보내는 OCR 요청 수. DARA 와 같다 */
export const SCAN_CONCURRENCY = 4
/** 한 장의 기다림. 서버의 AI 대기와 다시 부르기 여유를 합친 DARA 값 */
export const SCAN_TIMEOUT_MS = 200_000
/** 서버 창구의 상한(lib/expense/ocr.ts RECEIPT_MAX_BYTES)과 같아야 한다. 화면이 더 받으면 올린 뒤에야 413 으로 떨어진다 */
export const MAX_FILE_BYTES = 15 * 1024 * 1024
/** 휴대폰 사진(webp heic heif)도 서버가 받는다 */
export const ACCEPT_ATTR = '.png,.jpg,.jpeg,.pdf,.webp,.heic,.heif'
const ACCEPTED_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'application/pdf', 'image/webp', 'image/heic', 'image/heif'])
const ACCEPTED_EXT = /\.(png|jpe?g|pdf|webp|heic|heif)$/i

/** 초안 보존. 키는 이 제품 이름으로, 기간은 DARA 와 같은 24시간 */
export const DRAFT_KEY = 'expense_ocr_draft'
export const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000

const PERSONAL: CardType = '개인카드'
const SAVED_DUPLICATE = '저장된 정산 내역'

/** 검토 표의 한 줄. 실패한 줄은 error 가 있고 표 대신 실패 배너에 선다 */
export interface ScanItem {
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
  imageHash: string | null
  duplicateOf: string | null
  selected: boolean
  expenseDetail?: string
  attendees?: string
  nationalProject?: string
  error?: string
}

export type ProgressStatus = 'pending' | 'processing' | 'done' | 'error'
export interface ProgressItem { filename: string; status: ProgressStatus; error?: string }

export interface FileLike { name: string; size: number; type: string }

/** 받을 수 없는 파일이면 그 사유, 받으면 null */
export function rejectReason(file: FileLike): string | null {
  const typeOk = ACCEPTED_MIME.has(file.type) || (!file.type && ACCEPTED_EXT.test(file.name))
  if (!typeOk || !ACCEPTED_EXT.test(file.name)) return UPLOAD_ZONE.rejectedType
  if (file.size > MAX_FILE_BYTES) return UPLOAD_ZONE.rejectedSize
  return null
}

/** 새로 고른 파일을 붙인다. 이름과 크기가 같은 파일은 다시 넣지 않는다 */
export function mergeFiles<T extends FileLike>(current: readonly T[], incoming: readonly T[]): { files: T[]; rejected: string[] } {
  const seen = new Set(current.map((f) => `${f.name}::${f.size}`))
  const files = [...current]
  const rejected: string[] = []
  for (const f of incoming) {
    const why = rejectReason(f)
    if (why) { if (!rejected.includes(why)) rejected.push(why); continue }
    const key = `${f.name}::${f.size}`
    if (seen.has(key)) continue
    seen.add(key)
    files.push(f)
  }
  return { files, rejected }
}

export function totalMegabytes(files: readonly FileLike[]): string {
  return fmtNumOr(files.reduce((s, f) => s + f.size, 0) / 1024 / 1024, '0.0', 1)
}

export type ScanFailure =
  | { kind: 'timeout' }
  | { kind: 'network' }
  | { kind: 'http'; status: number; serverError?: string | null }

/** 실패 사유를 사람이 읽게. 서버 사유가 먼저, 다음이 시간 초과와 연결, 마지막이 상태 번호 */
export function describeScanError(f: ScanFailure): string {
  if (f.kind === 'timeout') return SCAN_ERROR.timeout(SCAN_TIMEOUT_MS / 1000)
  if (f.kind === 'network') return SCAN_ERROR.network
  const server = f.serverError?.trim()
  if (f.status === 401) return SCAN_ERROR.unauthorized
  if (f.status === 403) return server || SCAN_ERROR.forbidden
  if (f.status === 413) return SCAN_ERROR.tooLarge
  if (server) return server
  if (f.status >= 500) return SCAN_ERROR.server(f.status)
  return SCAN_ERROR.other(f.status)
}

export function itemFromScan(filename: string, r: ReceiptScanResult): ScanItem {
  return {
    filename,
    useDate: r.useDate ?? '',
    vendorName: r.vendorName ?? '',
    businessNumber: r.businessNumber ?? '',
    totalAmount: Number(r.totalAmount) || 0,
    vat: Number(r.vat) || 0,
    serviceCharge: Number(r.serviceCharge) || 0,
    vatCalculated: Boolean(r.vatCalculated),
    cardType: r.cardType === '법인카드' ? '법인카드' : PERSONAL,
    cardNumber: r.cardNumber ?? '',
    transportFrom: r.transportFrom ?? null,
    transportTo: r.transportTo ?? null,
    imageHash: r.imageHash || null,
    duplicateOf: r.duplicateOf ?? null,
    selected: true,
  }
}

/** 실패 줄. DARA 처럼 업체명 자리에 파일명을 두고 금액은 0 */
export function failedItem(filename: string, error: string): ScanItem {
  return {
    filename, useDate: '', vendorName: filename, businessNumber: '',
    totalAmount: 0, vat: 0, serviceCharge: 0, vatCalculated: false,
    cardType: PERSONAL, cardNumber: '', transportFrom: null, transportTo: null,
    imageHash: null, duplicateOf: null, selected: false, error,
  }
}

/**
 * 중복 표시. 같은 이미지가 앞서 있으면 그 파일명, 아니면 서버가 알려 준 저장된 내역.
 * 중복 줄은 선택을 풀어 둔다. seed 는 이미 검토 표에 있는 줄의 이미지다(추가, 다시 시도).
 */
export function markDuplicates(items: readonly ScanItem[], seed: ReadonlyMap<string, string> = new Map()): ScanItem[] {
  const seen = new Map(seed)
  return items.map((r) => {
    if (r.error) return r
    const hash = r.imageHash
    const duplicateOf = hash && seen.has(hash) ? (seen.get(hash) ?? null) : r.duplicateOf
    if (hash && !seen.has(hash)) seen.set(hash, r.filename)
    return { ...r, duplicateOf, selected: !duplicateOf }
  })
}

function hashSeed(items: readonly ScanItem[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const r of items) if (!r.error && r.imageHash && !m.has(r.imageHash)) m.set(r.imageHash, r.filename)
  return m
}

/** 추가로 읽은 줄을 붙인다. 이미 있는 파일명은 빼고, 있던 줄의 이미지와도 중복을 본다 */
export function mergeAdded(prev: readonly ScanItem[], added: readonly ScanItem[]): ScanItem[] {
  const names = new Set(prev.map((r) => r.filename))
  const fresh = added.filter((r) => !names.has(r.filename))
  return [...prev, ...markDuplicates(fresh, hashSeed(prev))]
}

/** 다시 시도한 줄을 파일명으로 바꿔 끼운다. 성공한 줄은 다른 줄과 중복을 다시 본다 */
export function replaceRetried(prev: readonly ScanItem[], retried: readonly ScanItem[]): ScanItem[] {
  const names = new Set(retried.map((r) => r.filename))
  const others = prev.filter((r) => !names.has(r.filename))
  const marked = new Map(markDuplicates(retried, hashSeed(others)).map((r) => [r.filename, r]))
  return prev.map((r) => marked.get(r.filename) ?? r)
}

export function supplyOf(r: Pick<ScanItem, 'totalAmount' | 'vat' | 'serviceCharge'>): number {
  return Math.round((r.totalAmount || 0) - (r.vat || 0) - (r.serviceCharge || 0))
}

export interface Totals { count: number; okCount: number; total: number; vat: number; service: number; supply: number }

/** 선택된 성공 줄의 합 */
export function computeTotals(items: readonly ScanItem[]): Totals {
  const ok = items.filter((r) => !r.error)
  const sel = ok.filter((r) => r.selected)
  const total = sel.reduce((s, r) => s + r.totalAmount, 0)
  const vat = sel.reduce((s, r) => s + r.vat, 0)
  const service = sel.reduce((s, r) => s + (r.serviceCharge || 0), 0)
  return { count: sel.length, okCount: ok.length, total, vat, service, supply: total - vat - service }
}

export function hasServiceCharge(items: readonly ScanItem[]): boolean {
  return items.some((r) => !r.error && (r.serviceCharge || 0) > 0)
}

export type SortKey = 'useDate' | 'vendorName' | 'supply'

/** 공급가액 열의 정렬 기준은 DARA 처럼 총액이다 */
export function sortItems(items: readonly ScanItem[], key: string, dir: 'asc' | 'desc'): ScanItem[] {
  const field: keyof ScanItem = key === 'vendorName' ? 'vendorName' : key === 'supply' ? 'totalAmount' : 'useDate'
  const sign = dir === 'asc' ? 1 : -1
  return [...items].sort((a, b) => {
    const av = a[field]
    const bv = b[field]
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sign
    const as = String(av ?? '').toLowerCase()
    const bs = String(bv ?? '').toLowerCase()
    return as < bs ? -sign : as > bs ? sign : 0
  })
}

export function selectedItems(items: readonly ScanItem[]): ScanItem[] {
  return items.filter((r) => !r.error && r.selected)
}

export function missingExpenseCount(items: readonly ScanItem[]): number {
  return selectedItems(items).filter((r) => !r.expenseDetail?.trim()).length
}

/**
 * 보낼 본문. 줄 값이 먼저이고 비면 공통값이다.
 * 공통 카드 구분은 첫 줄의 것을 쓴다. DARA 는 늘 개인카드를 보내 법인 정산서 파일명이 「개인」이 됐다.
 */
export function buildSettlementInput(items: readonly ScanItem[], allowDuplicates: boolean, nationalDefault: string): SettlementCreateInput {
  const sel = selectedItems(items)
  const cardType: CardType = sel[0]?.cardType ?? PERSONAL
  const receipts: ReceiptInput[] = sel.map((r) => ({
    useDate: r.useDate,
    vendorName: r.vendorName,
    businessNumber: r.businessNumber,
    totalAmount: r.totalAmount,
    vat: r.vat,
    serviceCharge: r.serviceCharge || 0,
    vatCalculated: r.vatCalculated,
    cardType: r.cardType || cardType,
    cardNumber: r.cardNumber || '',
    transportFrom: r.transportFrom,
    transportTo: r.transportTo,
    originalFilename: r.filename,
    imageHash: r.imageHash,
    expenseDetail: r.expenseDetail?.trim() || '',
    attendees: r.attendees?.trim() || '',
    nationalProject: r.nationalProject?.trim() || nationalDefault,
  }))
  return { cardType, cardNumber: '', nationalProject: nationalDefault, expenseDetail: '', attendees: '', receipts, allowDuplicates }
}

/** 중복으로 지목된 파일의 선택을 푼다 */
export function deselectFiles(items: readonly ScanItem[], filenames: readonly string[]): ScanItem[] {
  const set = new Set(filenames)
  return items.map((r) => (set.has(r.filename) ? { ...r, selected: false } : r))
}

export function includeDuplicates(items: readonly ScanItem[]): ScanItem[] {
  return items.map((r) => (r.duplicateOf && !r.error ? { ...r, selected: true } : r))
}

export function isSavedDuplicate(duplicateOf: string | null | undefined): boolean {
  return duplicateOf === SAVED_DUPLICATE
}

export function serializeDraft(items: readonly ScanItem[], now: number): string {
  return JSON.stringify({ results: items, savedAt: now })
}

/** 보관한 초안을 읽는다. 비었거나 깨졌거나 24시간이 지났으면 null */
export function parseDraft(raw: string | null, now: number): ScanItem[] | null {
  if (!raw) return null
  try {
    const d = JSON.parse(raw) as { results?: unknown; savedAt?: unknown }
    if (!Array.isArray(d.results) || d.results.length === 0) return null
    const savedAt = typeof d.savedAt === 'number' ? d.savedAt : 0
    if (now - savedAt > DRAFT_MAX_AGE_MS) return null
    return d.results.filter((r): r is ScanItem => typeof r === 'object' && r !== null && typeof (r as ScanItem).filename === 'string')
  } catch {
    return null
  }
}

/**
 * 동시에 n 개씩 처리한다. 결과는 원래 순서를 지키고, 취소되면 다음 파일부터 시작하지 않는다.
 * 시작하지 못한 파일은 결과에서 빠진다(DARA 와 같다).
 */
export async function runPool<F, R>(
  files: readonly F[],
  work: (file: F, index: number) => Promise<R>,
  opts: { concurrency: number; isCancelled?: () => boolean; onStart?: (i: number) => void; onDone?: (i: number, r: R) => void },
): Promise<R[]> {
  const out: (R | undefined)[] = new Array(files.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < files.length && !opts.isCancelled?.()) {
      const i = next++
      opts.onStart?.(i)
      const r = await work(files[i], i)
      out[i] = r
      opts.onDone?.(i, r)
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, files.length) }, worker))
  return out.filter((r): r is R => r !== undefined)
}

/** Content-Disposition 에서 파일명. filename* 이 먼저 */
export function filenameFromDisposition(header: string | null | undefined): string | null {
  if (!header) return null
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)
  if (star) {
    try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')) } catch { /* 아래로 */ }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(header)
  return plain ? plain[1].trim() : null
}

/** 이미지 창구 주소. 이미지 키는 hex 해시만 받는다 */
export function imageUrl(hash: string | null | undefined): string | null {
  if (!hash || !/^[A-Za-z0-9_-]+$/.test(hash)) return null
  return `/api/expense/images/${hash}`
}

/** 'YYYY.MM.DD...' 를 'YYYY.MM.DD(토)' 로. 날짜가 아니면 들어온 그대로 */
export function dateWithDay(useDate: string): { text: string; weekend: boolean } {
  const m = /^(\d{4})[.-](\d{2})[.-](\d{2})/.exec(useDate || '')
  if (!m) return { text: useDate || '', weekend: false }
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()
  if (Number.isNaN(day)) return { text: useDate, weekend: false }
  return { text: `${m[1]}.${m[2]}.${m[3]}(${WEEKDAY_SHORT[day]})`, weekend: day === 0 || day === 6 }
}

/** 금액. 단위를 붙이지 않는 표 칸과 붙이는 요약 줄을 가른다 */
export function money(n: number, withUnit = false): string {
  const s = fmtNumOr(n, '0')
  return withUnit ? wonText(s) : s
}

export function isPdfName(name: string): boolean {
  return /\.pdf$/i.test(name)
}
