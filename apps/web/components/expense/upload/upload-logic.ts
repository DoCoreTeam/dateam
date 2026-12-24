/**
 * 영수증 올리기 흐름의 순수 규칙 (P0191 I07a)
 *
 * DARA 의 useOcr, useDraftWork, ResultPreview 안에 흩어져 있던 판단을 화면 밖으로 꺼냈다.
 * 컴포넌트 안의 식은 실브라우저 말고 검증할 수단이 없어서, 고를 것(중복 표시, 합계, 보낼 본문,
 * 초안 보존 기간, 동시 처리)은 여기서 정하고 upload-logic.test.ts 가 잰다.
 */
import type { ReceiptScanResult, ReceiptInput, ReceiptSaveInput } from '../../../lib/expense/types.ts'
import { contentKey, type CardType } from '../../../lib/expense/rules.ts'
import { UPLOAD_ZONE, UPLOAD_LIMIT, SCAN_ERROR, WEEKDAY_SHORT, wonText } from '../../../lib/terms/expense-upload.ts'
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

/**
 * 한 번에 올릴 수 있는 본문 크기. 서버 창구는 15MB 를 받지만 Vercel 서버리스 요청 본문이 4.5MB 에서 끊긴다
 * 그래서 이보다 큰 사진은 브라우저에서 줄여 올리고, 큰 PDF 는 쪽을 이어 붙인 JPEG 으로 바꿔 올린다
 */
export const UPLOAD_BODY_LIMIT_BYTES = 4 * 1024 * 1024
/** 줄일 때 긴 변의 최대 픽셀 */
export const DOWNSCALE_MAX_SIDE = 2400
/** 줄일 때 차례로 쓰는 JPEG 품질, 앞의 값으로 4MB 를 못 맞추면 다음 값 */
export const DOWNSCALE_QUALITIES: readonly number[] = [0.85, 0.7, 0.55, 0.4]
const DECODABLE_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
const DECODABLE_EXT = /\.(png|jpe?g|webp)$/i
const HEIC_MIME = new Set(['image/heic', 'image/heif'])
const HEIC_EXT = /\.(heic|heif)$/i

/** HEIC 를 JPEG 으로 바꿀 때의 품질. Chrome 은 HEIC 를 그리지 못해 썸네일과 원본 보기가 깨진다 */
export const HEIC_JPEG_QUALITY = 0.9
/** HEIC 를 JPEG 으로 바꾸는 제한 시간. 넘으면 그 줄만 실패로 두고 다른 줄은 이어 간다 (I04g) */
export const HEIC_CONVERT_TIMEOUT_MS = 60_000

/** ms 안에 끝나지 않으면 fallback 을 돌려준다. 늦게 온 결과는 버린다. work 의 실패는 그대로 던진다 */
export function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms) })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
/** 큰 PDF 를 그림으로 바꿀 때 그리는 쪽 수 상한. 넘으면 그 줄을 실패로 둔다 */
export const PDF_MAX_PAGES = 10
/** PDF 를 그리는 배율. DARA 가 PyMuPDF 로 쓰던 2배와 같다 */
export const PDF_RENDER_SCALE = 2
/** PDF 한 쪽의 최대 폭(px). 2배로 그려도 이 폭을 넘지 않게 줄인다 */
export const PDF_RENDER_MAX_WIDTH = 1600

/** 초안 보존. 키는 이 제품 이름으로, 기간은 DARA 와 같은 24시간 */
import { DRAFT_KEY } from './draft-store.ts'
export { DRAFT_KEY }
export const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000

const PERSONAL: CardType = '개인카드'
/**
 * 서버가 이미 저장된 영수증과 같다고 알릴 때 duplicateOf 에 싣는 표지 (lib/expense/service.ts 와 같은 값)
 * 정산서에 든 영수증이든 정산서 없이 저장한 영수증이든 같은 표지가 온다
 */
export const SAVED_DUPLICATE = '저장된 정산 내역'

/** 검토 표의 한 줄. 실패한 줄은 error 가 있고 표 대신 실패 배너에 선다 */
export interface ScanItem {
  /** 줄을 가르는 키 (fileKey). 이름이 같은 다른 파일도 따로 선다 */
  clientId: string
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
  /** 사용자가 판독 칸(카드, 날짜, 업체명, 금액)을 고쳤는지. 다시 읽기 전에 덮어도 되는지 묻는 근거 */
  edited?: boolean
}

/** waiting: AI 분당 한도가 풀리기를 기다리는 줄, 실패가 아니다 (I04f) */
export type ProgressStatus = 'pending' | 'processing' | 'waiting' | 'done' | 'error'
/** waitUntil: waiting 줄이 다시 보내지는 시각 (ms) */
export interface ProgressItem { filename: string; status: ProgressStatus; error?: string; waitUntil?: number }

export interface FileLike { name: string; size: number; type: string; lastModified?: number }

/** 파일 하나를 가르는 키. 이름만 보면 다른 폴더의 같은 이름 사진이 한 줄로 합쳐진다 */
export function fileKey(f: Pick<FileLike, 'name' | 'size' | 'lastModified'>): string {
  return `${f.name}::${f.size}::${f.lastModified ?? 0}`
}

/** 초안 보관 키. 같은 브라우저를 다른 사람이 쓰면 남의 초안이 되살아나지 않게 사용자 id 를 붙인다, 모르면 보관하지 않는다 */
export function draftKeyFor(userId: string | null | undefined): string | null {
  return userId ? `${DRAFT_KEY}:${userId}` : null
}

export type UploadPlan =
  | { kind: 'as-is' } | { kind: 'downscale' } | { kind: 'heic-to-jpeg' } | { kind: 'pdf-to-jpeg' }
  | { kind: 'reject'; reason: string }

export function isHeic(file: Pick<FileLike, 'name' | 'type'>): boolean {
  return HEIC_MIME.has(file.type) || HEIC_EXT.test(file.name)
}

function isPdf(file: Pick<FileLike, 'name' | 'type'>): boolean {
  return file.type === 'application/pdf' || isPdfName(file.name)
}

/**
 * 올리기 전에 할 일
 * HEIC 는 크기와 상관없이 JPEG 으로 바꾼다, 4MB 이하 PDF 와 사진은 그대로, 넘는 PDF 는 JPEG 으로, 넘는 사진은 줄인다
 */
export function uploadPlan(file: FileLike): UploadPlan {
  if (isHeic(file)) return { kind: 'heic-to-jpeg' }
  if (file.size <= UPLOAD_BODY_LIMIT_BYTES) return { kind: 'as-is' }
  if (isPdf(file)) return { kind: 'pdf-to-jpeg' }
  const decodable = DECODABLE_MIME.has(file.type) || (!file.type && DECODABLE_EXT.test(file.name))
  return decodable ? { kind: 'downscale' } : { kind: 'reject', reason: UPLOAD_LIMIT.shrinkFailed }
}

/** PDF 한 쪽을 그릴 배율. 2배가 기본이고 폭이 상한을 넘으면 그만큼 낮춘다 */
export function pdfPageScale(pageWidth: number): number {
  if (!(pageWidth > 0)) return PDF_RENDER_SCALE
  return Math.min(PDF_RENDER_SCALE, PDF_RENDER_MAX_WIDTH / pageWidth)
}

/** 쪽을 세로로 이어 붙인 판의 크기. 폭은 가장 넓은 쪽, 높이는 합 */
export function stackedSize(pages: readonly { width: number; height: number }[]): { width: number; height: number } {
  return {
    width: pages.reduce((m, p) => Math.max(m, Math.round(p.width)), 0),
    height: pages.reduce((s, p) => s + Math.round(p.height), 0),
  }
}

/** 이어 붙인 그림을 더 줄일 때의 크기. 긴 변이 아니라 폭을 기준으로 줄여 세로로 긴 그림이 실처럼 가늘어지지 않게 한다 */
export function fitWidth(width: number, height: number, max: number = DOWNSCALE_MAX_SIDE / 2): { width: number; height: number } {
  if (width <= max || width <= 0) return { width, height }
  const scale = max / width
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** 긴 변이 max 를 넘으면 비율을 지켜 줄인 크기, 아니면 그대로 */
export function fitWithin(width: number, height: number, max: number = DOWNSCALE_MAX_SIDE): { width: number; height: number } {
  const long = Math.max(width, height)
  if (long <= max || long <= 0) return { width, height }
  const scale = max / long
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** 줄인 사진의 이름. 원래 이름의 앞부분을 지키고 확장자만 .jpg */
export function jpgName(name: string): string {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return `${stem || 'receipt'}.jpg`
}

/** 받을 수 없는 파일이면 그 사유, 받으면 null */
export function rejectReason(file: FileLike): string | null {
  const typeOk = ACCEPTED_MIME.has(file.type) || (!file.type && ACCEPTED_EXT.test(file.name))
  if (!typeOk || !ACCEPTED_EXT.test(file.name)) return UPLOAD_ZONE.rejectedType
  if (file.size > MAX_FILE_BYTES) return UPLOAD_ZONE.rejectedSize
  return null
}

/** 새로 고른 파일을 붙인다. 같은 파일(이름 크기 수정 시각)은 다시 넣지 않는다 */
export function mergeFiles<T extends FileLike>(current: readonly T[], incoming: readonly T[]): { files: T[]; rejected: string[] } {
  const seen = new Set(current.map(fileKey))
  const files = [...current]
  const rejected: string[] = []
  for (const f of incoming) {
    const why = rejectReason(f)
    if (why) { if (!rejected.includes(why)) rejected.push(why); continue }
    const key = fileKey(f)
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

export function itemFromScan(filename: string, r: ReceiptScanResult, clientId: string = filename): ScanItem {
  return {
    clientId,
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
export function failedItem(filename: string, error: string, clientId: string = filename): ScanItem {
  return {
    clientId,
    filename, useDate: '', vendorName: filename, businessNumber: '',
    totalAmount: 0, vat: 0, serviceCharge: 0, vatCalculated: false,
    cardType: PERSONAL, cardNumber: '', transportFrom: null, transportTo: null,
    imageHash: null, duplicateOf: null, selected: false, error,
  }
}

/** 한 줄을 가르는 표지들. 이미지 해시와 내용 키(사용일시 + 총액, DARA dedup_service 와 같은 규칙) */
function marksOf(r: Pick<ScanItem, 'imageHash' | 'useDate' | 'totalAmount' | 'businessNumber'>): string[] {
  const marks: string[] = []
  if (r.imageHash) marks.push(`h:${r.imageHash}`)
  const key = contentKey(r.useDate, r.totalAmount, r.businessNumber)
  if (key) marks.push(`c:${key}`)
  return marks
}

/**
 * 중복 표시. 같은 이미지이거나 같은 사용일시와 총액인 줄이 앞서 있으면 그 파일명, 아니면 서버가 알려 준 저장된 내역.
 * 같은 영수증을 다시 찍은 사진은 해시가 달라도 내용 키로 잡힌다(DARA batch 와 같다).
 * 중복 줄은 선택을 풀어 둔다. seed 는 이미 검토 표에 있는 줄의 표지다(추가, 다시 시도).
 */
export function markDuplicates(items: readonly ScanItem[], seed: ReadonlyMap<string, string> = new Map()): ScanItem[] {
  const seen = new Map(seed)
  return items.map((r) => {
    if (r.error) return r
    const marks = marksOf(r)
    const hit = marks.find((m) => seen.has(m))
    const duplicateOf = hit ? (seen.get(hit) ?? null) : r.duplicateOf
    for (const m of marks) if (!seen.has(m)) seen.set(m, r.filename)
    return { ...r, duplicateOf, selected: !duplicateOf }
  })
}

function hashSeed(items: readonly ScanItem[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const r of items) {
    if (r.error) continue
    for (const mark of marksOf(r)) if (!m.has(mark)) m.set(mark, r.filename)
  }
  return m
}

/** 추가로 읽은 줄을 붙인다. 이미 있는 파일(clientId)은 빼고, 있던 줄의 이미지와도 중복을 본다 */
export function mergeAdded(prev: readonly ScanItem[], added: readonly ScanItem[]): ScanItem[] {
  const ids = new Set(prev.map((r) => r.clientId))
  const fresh = added.filter((r) => !ids.has(r.clientId))
  return [...prev, ...markDuplicates(fresh, hashSeed(prev))]
}

/** 다시 시도한 줄을 clientId 로 바꿔 끼운다. 성공한 줄은 다른 줄과 중복을 다시 본다 */
export function replaceRetried(prev: readonly ScanItem[], retried: readonly ScanItem[]): ScanItem[] {
  const ids = new Set(retried.map((r) => r.clientId))
  const others = prev.filter((r) => !ids.has(r.clientId))
  const marked = new Map(markDuplicates(retried, hashSeed(others)).map((r) => [r.clientId, r]))
  return prev.map((r) => marked.get(r.clientId) ?? r)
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

/** 지출내역을 써야 하는 줄: 판독이 됐고 골라졌는데 지출내역이 비었다 (중복으로 빠진 줄은 골라지지 않아 빠진다) */
export function needsExpense(r: Pick<ScanItem, 'error' | 'selected' | 'expenseDetail'>): boolean {
  return !r.error && r.selected && !r.expenseDetail?.trim()
}

/** 검토 표가 보이는 순서의 줄: 판독이 된 줄만, 표의 정렬을 따른다 */
export function reviewRows(items: readonly ScanItem[], key: string, dir: 'asc' | 'desc'): ScanItem[] {
  return sortItems(items.filter((r) => !r.error), key, dir)
}

/**
 * 보이는 순서(rows)에서 afterId 다음의 지출내역 빈 줄. 뒤에 없으면 앞에서 찾고 afterId 자신은 고르지 않는다.
 * afterId 가 없거나 목록에 없으면 처음부터 찾는다. 빈 줄이 없으면 null
 */
export function nextIncompleteId(rows: readonly ScanItem[], afterId: string | null): string | null {
  return rowsAfter(rows, afterId).find(needsExpense)?.clientId ?? null
}

/** afterId 다음 줄부터 끝까지, 이어서 처음부터 afterId 앞까지. afterId 자신은 빠지고, 없으면 처음부터 전부 */
function rowsAfter(rows: readonly ScanItem[], afterId: string | null): readonly ScanItem[] {
  const at = afterId === null ? -1 : rows.findIndex((r) => r.clientId === afterId)
  return at < 0 ? rows : [...rows.slice(at + 1), ...rows.slice(0, at)]
}

/**
 * 미리 받을 원본: 열린 줄 다음의 지출내역 빈 줄부터 「저장하고 다음」이 갈 순서대로, 같은 원본은 한 번, limit 장까지.
 * 열린 줄은 화면이 이미 받으므로 빠진다
 */
export function prefetchPlan(rows: readonly ScanItem[], afterId: string | null, limit: number): { hash: string; filename: string }[] {
  const out: { hash: string; filename: string }[] = []
  // 열린 줄의 원본은 화면이 이미 받으므로 같은 원본인 다른 줄도 다시 넣지 않는다
  const openHash = afterId === null ? null : rows.find((r) => r.clientId === afterId)?.imageHash
  const seen = new Set<string>(openHash ? [openHash] : [])
  for (const r of rowsAfter(rows, afterId)) {
    if (out.length >= limit) break
    if (!needsExpense(r) || !r.imageHash || seen.has(r.imageHash)) continue
    seen.add(r.imageHash)
    out.push({ hash: r.imageHash, filename: r.filename })
  }
  return out
}

/**
 * 검토에서 열린 줄과 원본 창. 사용자가 쓰던 흐름(v0.11.118): 줄이 열리면 원본 창이 먼저 크게 뜨고,
 * 창을 누르거나 Esc 로 닫으면 그 줄의 지출내역 칸에 커서가 간다
 */
export interface ReviewOpen { editing: string | null; viewer: string | null }

/** 줄을 연다. 원본이 있으면 원본 창이 먼저, 없으면 창 없이 바로 편집. null 이면 둘 다 닫는다 */
export function openRowState(row: Pick<ScanItem, 'clientId' | 'imageHash'> | null): ReviewOpen {
  if (!row) return { editing: null, viewer: null }
  return { editing: row.clientId, viewer: row.imageHash ? row.clientId : null }
}

/** 원본 창을 닫는다. 열린 줄은 그대로라 커서가 그 줄의 지출내역 칸으로 간다 */
export function closeViewerState(s: ReviewOpen): ReviewOpen {
  return { editing: s.editing, viewer: null }
}

/** 초점이 있어야 할 자리: 원본 창이 떠 있으면 창 안(입력이 창 뒤 칸으로 새지 않게), 아니면 열린 줄의 지출내역 */
export function focusTarget(s: ReviewOpen): 'viewer' | 'detail' | 'none' {
  if (s.viewer) return 'viewer'
  return s.editing ? 'detail' : 'none'
}

/**
 * Cmd/Ctrl + Enter 가 할 일. 원본 창이 떠 있으면 닫기만 한다:
 * 사용자가 아무것도 쓰지 않은 채 다음 줄로 넘어가 저장되지 않게, 그리고 「닫으면 바로 쓴다」는 흐름과 같게
 */
export function saveShortcut(s: ReviewOpen): 'close-viewer' | 'save-next' | 'none' {
  if (s.viewer) return 'close-viewer'
  return s.editing ? 'save-next' : 'none'
}

/** 지출내역 작성 진행: 골라진 줄 가운데 지출내역을 채운 수와 전체 수 */
export function expenseProgress(items: readonly ScanItem[]): { done: number; total: number } {
  const sel = selectedItems(items)
  return { done: sel.filter((r) => Boolean(r.expenseDetail?.trim())).length, total: sel.length }
}

/**
 * 보낼 본문 (정산서 만들기와 정산서 없이 저장이 같은 꼴). 줄 값이 먼저이고 비면 공통값이다.
 * 공통 카드 구분은 첫 줄의 것을 쓴다. DARA 는 늘 개인카드를 보내 법인 정산서 파일명이 「개인」이 됐다.
 */
export function buildSettlementInput(items: readonly ScanItem[], allowDuplicates: boolean, nationalDefault: string): ReceiptSaveInput {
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

/** 중복으로 지목된 줄(clientId)의 선택을 푼다 */
export function deselectFiles(items: readonly ScanItem[], clientIds: readonly string[]): ScanItem[] {
  const set = new Set(clientIds)
  return items.map((r) => (set.has(r.clientId) ? { ...r, selected: false } : r))
}

/**
 * 서버가 409 로 지목한 영수증의 clientId. index 는 보낸 본문(선택된 줄) 안의 순번이다
 * 파일명으로 찾으면 이름이 같은 다른 줄까지 풀린다
 */
export function conflictClientIds(items: readonly ScanItem[], duplicates: readonly { index: number; filename: string }[]): string[] {
  const sent = selectedItems(items)
  return duplicates.flatMap((d) => {
    const hit = sent[d.index]
    if (hit && hit.filename === d.filename) return [hit.clientId]
    return sent.filter((r) => r.filename === d.filename).map((r) => r.clientId)
  })
}

export function includeDuplicates(items: readonly ScanItem[]): ScanItem[] {
  return items.map((r) => (r.duplicateOf && !r.error ? { ...r, selected: true } : r))
}

export function isSavedDuplicate(duplicateOf: string | null | undefined): boolean {
  return duplicateOf === SAVED_DUPLICATE
}

/** 초안을 글로. 누구 것인지(owner)를 함께 적어, 다른 사람으로 되살리지 않게 한다 */
export function serializeDraft(items: readonly ScanItem[], now: number, owner: string): string {
  return JSON.stringify({ results: items, savedAt: now, owner })
}

/** 보관한 초안을 읽는다. 비었거나 깨졌거나 24시간이 지났거나 지금 사용자(owner)의 것이 아니면 null (적힌 사람이 없어도 버린다) */
export function parseDraft(raw: string | null, now: number, owner: string): ScanItem[] | null {
  if (!raw || !owner) return null
  try {
    const d = JSON.parse(raw) as { results?: unknown; savedAt?: unknown; owner?: unknown }
    if (d.owner !== owner) return null
    if (!Array.isArray(d.results) || d.results.length === 0) return null
    const savedAt = typeof d.savedAt === 'number' ? d.savedAt : 0
    if (now - savedAt > DRAFT_MAX_AGE_MS) return null
    return d.results
      .filter((r): r is ScanItem => typeof r === 'object' && r !== null && typeof (r as ScanItem).filename === 'string')
      // clientId 가 생기기 전에 보관한 초안은 파일명을 키로 쓴다
      .map((r) => (typeof r.clientId === 'string' && r.clientId ? r : { ...r, clientId: r.filename }))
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

/** 받은 원본의 보이는 방식. 창구가 준 형식이 먼저이고, 형식을 모르면 파일명으로 가른다 (큰 PDF 는 JPEG 로 바뀌어 올라간다) */
export function previewKindOf(contentType: string, filename: string): 'image' | 'pdf' {
  const type = contentType.toLowerCase()
  if (type.includes('pdf')) return 'pdf'
  if (type.startsWith('image/')) return 'image'
  return isPdfName(filename) ? 'pdf' : 'image'
}

export function isPdfName(name: string): boolean {
  return /\.pdf$/i.test(name)
}

/** 판독 창구 주소. fresh 면 저장된 판독을 건너뛰고 AI 로 다시 읽는다 (서버 ?fresh=1) */
export function scanEndpoint(fresh = false): string {
  return fresh ? '/api/expense/scan?fresh=1' : '/api/expense/scan'
}

/** AI 가 채우는 칸. 지출내역, 참석자, 국가과제는 사람이 넣는 칸이라 다시 읽어도 그대로 둔다 */
const OCR_FIELDS = ['cardType', 'cardNumber', 'useDate', 'vendorName', 'businessNumber', 'totalAmount', 'vat', 'serviceCharge'] as const

export function ocrFieldsChanged(before: ScanItem, after: ScanItem): boolean {
  return OCR_FIELDS.some((k) => before[k] !== after[k])
}

/** 편집 저장. 판독 칸을 한 번이라도 고쳤으면 표시를 남긴다 */
export function markEdited(before: ScanItem, after: ScanItem): ScanItem {
  return { ...after, edited: Boolean(before.edited) || ocrFieldsChanged(before, after) }
}

/** 다시 읽기 전에 물을지. 고친 판독 칸이 있거나 그 줄의 편집 칸이 열려 있으면 묻는다 */
export function needsRescanConfirm(item: Pick<ScanItem, 'edited'>, editorOpen: boolean): boolean {
  return Boolean(item.edited) || editorOpen
}

/** 다시 읽을 원래 파일. 초안에서 되살린 줄은 파일이 이 창에 없어 null */
export function rescanSource<T extends FileLike>(files: readonly T[], clientId: string): T | null {
  return files.find((f) => fileKey(f) === clientId) ?? null
}

/**
 * 다시 읽은 결과를 그 줄에 끼운다. 판독 칸은 새 값, 사람이 넣은 칸과 줄 키, 파일명은 그대로.
 * 중복은 표에서 그 줄보다 앞선 줄과만 다시 본다. 처음 읽을 때(markDuplicates)와 같은 방향이라
 * 뒤 줄이 이 줄을 가리키고 있어도 이 줄이 그 뒤 줄을 되가리키지 않고, 서버가 알린 저장된 중복도 지킨다.
 * 중복이 아니면 사용자가 고른 선택을 지킨다
 */
export function applyRescan(prev: readonly ScanItem[], clientId: string, scanned: ScanItem): ScanItem[] {
  const old = prev.find((r) => r.clientId === clientId)
  if (!old) return [...prev]
  const merged: ScanItem = {
    ...scanned,
    clientId,
    filename: old.filename,
    expenseDetail: old.expenseDetail,
    attendees: old.attendees,
    nationalProject: old.nationalProject,
    edited: false,
    error: undefined,
  }
  const before = prev.slice(0, prev.indexOf(old))
  const [marked] = markDuplicates([merged], hashSeed(before))
  const kept = marked.duplicateOf ? marked : { ...marked, selected: old.error ? true : old.selected }
  return prev.map((r) => (r.clientId === clientId ? kept : r))
}


// ── AI 한도 대기 (I04f) ─────────────────────────────────
//
// 분당 한도(관리자 화면에서 정하는 DB 값)에 걸리면 서버가 429 와 reason, retryAt 을 준다.
// 분당이면 그 줄을 실패로 두지 않고 풀리는 시각까지 흐름 전체를 멈췄다 다시 보낸다.
// 줄마다 따로 기다리면 풀리는 순간 넷이 한꺼번에 다시 때려 또 걸리므로 멈춤은 흐름에 하나만 둔다.
// 하루 한도는 기다려도 오늘 안에 안 풀리므로 기다리지 않고 서버 문구로 실패한다.

/** 풀리는 시각에 더하는 여유. 서버 창이 막 풀린 순간에 보내 또 걸리지 않게 */
export const BUDGET_WAIT_MARGIN_MS = 1_000
/** 분당 한도 한 번 기다림의 상한. 이상한 시각이 와도 이보다 오래 멈추지 않는다 */
export const BUDGET_WAIT_MAX_MS = 65_000
/** 시각을 못 받았을 때 기다리는 시간 (서버 판정과 같은 60초) */
export const BUDGET_WAIT_DEFAULT_MS = 60_000
/** 한 장이 분당 한도로 다시 보내지는 횟수 상한. 넘으면 서버 문구로 실패한다 */
export const BUDGET_MAX_WAITS = 20

export interface BudgetDenial { reason: 'per_minute' | 'daily'; retryAtMs: number | null }

/** 판독 응답이 AI 한도 거절인지. 429 이고 본문 reason 이 per_minute 나 daily 일 때만 */
export function budgetDenialOf(status: number, body: unknown): BudgetDenial | null {
  if (status !== 429 || !body || typeof body !== 'object') return null
  const b = body as { reason?: unknown; retryAt?: unknown }
  if (b.reason !== 'per_minute' && b.reason !== 'daily') return null
  const at = typeof b.retryAt === 'string' ? Date.parse(b.retryAt) : NaN
  return { reason: b.reason, retryAtMs: Number.isFinite(at) ? at : null }
}

/** 분당 한도면 언제까지 멈출지 (ms 시각). 하루 한도나 한도 거절이 아니면 null (기다리지 않는다) */
export function budgetHoldUntil(d: BudgetDenial | null | undefined, now: number): number | null {
  if (!d || d.reason !== 'per_minute') return null
  const target = d.retryAtMs ?? now + BUDGET_WAIT_DEFAULT_MS
  const wait = Math.min(Math.max(target - now, 0) + BUDGET_WAIT_MARGIN_MS, BUDGET_WAIT_MAX_MS)
  return now + wait
}

/** 화면에 보일 남은 초. 지났으면 0 */
export function waitSecondsLeft(until: number, now: number): number {
  return Math.max(0, Math.ceil((until - now) / 1000))
}

/** 다시 보낼지. 분당 한도 거절이고 횟수가 남았을 때만 멈출 시각을, 아니면 null */
export function nextBudgetHold(d: BudgetDenial | null | undefined, waitsSoFar: number, now: number): number | null {
  if (waitsSoFar >= BUDGET_MAX_WAITS) return null
  return budgetHoldUntil(d, now)
}

export interface ScanClock { now: () => number; sleep: (ms: number, signal?: AbortSignal) => Promise<void> }

const realClock: ScanClock = {
  now: () => Date.now(),
  sleep: (ms, signal) => new Promise<void>((resolve) => {
    if (signal?.aborted) { resolve(); return }
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done)
  }),
}

/** 흐름 전체의 멈춤 하나. 여러 줄이 걸려도 가장 늦은 시각 하나를 지킨다 */
export interface ScanHold {
  until(): number
  hold(until: number): void
  /** 멈춤이 풀릴 때까지 기다린다. 기다리는 사이 늘어나면 늘어난 만큼, 취소되면 바로 돌아온다 */
  wait(signal?: AbortSignal): Promise<void>
}

export function createScanHold(onChange?: (until: number) => void, clock: ScanClock = realClock): ScanHold {
  let until = 0
  return {
    until: () => until,
    hold(next) {
      if (next <= until) return
      until = next
      onChange?.(until)
    },
    async wait(signal) {
      while (!signal?.aborted && clock.now() < until) await clock.sleep(until - clock.now(), signal)
    },
  }
}

/** 멈춤 시각이 바뀌면 기다리는 줄의 시각도 같이 (화면의 남은 초가 한 시각을 따른다) */
export function retimeWaiting(progress: readonly ProgressItem[], until: number): ProgressItem[] {
  return progress.map((p) => (p.status === 'waiting' ? { ...p, waitUntil: until } : p))
}
