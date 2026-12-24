// 영수증 목록의 거르기, 정렬, 내려받기 파일명 (P0191)
//
// DARA 처럼 거르기는 화면에서 한다(목록 전체를 한 번 받아 탭, 검색, 기간을 적용).
// 화면 부품(tsx)은 node:test 가 못 읽어서 판정은 여기 순수 함수로 둔다.

import { isCorpCard } from '../../../lib/expense/rules.ts'

export type CardTabId = 'all' | 'corp' | 'pers'
/** 정산서 거르기: 전체, 정산서에 든 것(생성됨), 정산서 없이 저장한 것(미생성) */
export type SettleTabId = 'all' | 'made' | 'unmade'

export interface FilterableReceipt {
  cardType: string
  vendorName: string
  userName: string
  renamedFilename: string
  originalFilename: string
  useDate: string
  totalAmount: number
  /** null 이면 정산서 미생성. 없으면(옛 꼴) 생성됨으로 본다 */
  settlementId?: string | null
}

export interface ReceiptFilter {
  tab: CardTabId
  /** 없으면 전체 */
  settle?: SettleTabId
  q: string
  /** 'YYYY-MM-DD' 또는 '' */
  from: string
  to: string
}

export const RECEIPT_SORT_KEYS = ['vendorName', 'totalAmount', 'useDate', 'userName'] as const
export type ReceiptSortKey = (typeof RECEIPT_SORT_KEYS)[number]

/** 저장값 '법인카드' 와 옛 값 '법인' 을 함께 법인으로 본다 (판정은 rules.ts isCorpCard 한 곳) */
export function cardTabOf(cardType: string): Exclude<CardTabId, 'all'> {
  return isCorpCard(cardType) ? 'corp' : 'pers'
}

export function asCardTab(raw: string | undefined): CardTabId {
  return raw === 'corp' || raw === 'pers' ? raw : 'all'
}

/** 'YYYY.MM.DD.HH:mm:ss' 의 날짜 부분을 'YYYY-MM-DD' 로, 날짜가 없으면 '' */
export function useDay(useDate: string | null | undefined): string {
  const head = (useDate ?? '').slice(0, 10)
  return /^\d{4}[.-]\d{2}[.-]\d{2}$/.test(head) ? head.replace(/\./g, '-') : ''
}

export function countByTab(rows: readonly FilterableReceipt[]): Record<CardTabId, number> {
  let corp = 0
  for (const r of rows) if (cardTabOf(r.cardType) === 'corp') corp += 1
  return { all: rows.length, corp, pers: rows.length - corp }
}

/** 정산서 없이 저장한 영수증인가 */
export function isUnsettled(r: Pick<FilterableReceipt, 'settlementId'>): boolean {
  return r.settlementId === null
}

export function asSettleTab(raw: string | undefined): SettleTabId {
  return raw === 'made' || raw === 'unmade' ? raw : 'all'
}

export function countBySettle(rows: readonly FilterableReceipt[]): Record<SettleTabId, number> {
  let unmade = 0
  for (const r of rows) if (isUnsettled(r)) unmade += 1
  return { all: rows.length, made: rows.length - unmade, unmade }
}

/** 「선택 정산서 만들기」가 꺼진 이유. 켜도 되면 null */
export type SettleBlock =
  | { kind: 'readOnly' }
  | { kind: 'none' }
  | { kind: 'tooMany'; max: number }
  | { kind: 'settled'; count: number }
  | { kind: 'missingExpense'; count: number }

/**
 * 고른 줄로 정산서를 만들 수 있나. 쓰기 권한이 먼저, 그다음 건수, 이미 든 것, 지출내역 빈 것
 * 창구(checkSavedForSettlement, readReceiptIds)와 같은 규칙이다, 화면은 미리 끄기만 하고 막는 것은 창구다
 */
export function settleBlock(
  rows: readonly (Pick<FilterableReceipt, 'settlementId'> & { expenseDetail?: string | null })[],
  canWrite: boolean,
  max: number,
): SettleBlock | null {
  if (!canWrite) return { kind: 'readOnly' }
  if (rows.length === 0) return { kind: 'none' }
  if (rows.length > max) return { kind: 'tooMany', max }
  const settled = rows.filter((r) => !isUnsettled(r)).length
  if (settled > 0) return { kind: 'settled', count: settled }
  const missing = rows.filter((r) => !(r.expenseDetail ?? '').trim()).length
  if (missing > 0) return { kind: 'missingExpense', count: missing }
  return null
}

export function sumAmount(rows: readonly Pick<FilterableReceipt, 'totalAmount'>[]): number {
  return rows.reduce((sum, r) => sum + (r.totalAmount ?? 0), 0)
}

export function hasCondition(f: ReceiptFilter): boolean {
  return Boolean(f.q || f.from || f.to)
}

export function filterReceipts<T extends FilterableReceipt>(rows: readonly T[], f: ReceiptFilter): T[] {
  const q = f.q.trim().toLowerCase()
  return rows.filter((r) => {
    if (f.tab !== 'all' && cardTabOf(r.cardType) !== f.tab) return false
    if (f.settle === 'made' && isUnsettled(r)) return false
    if (f.settle === 'unmade' && !isUnsettled(r)) return false
    if (q) {
      const hay = [r.vendorName, r.userName, r.renamedFilename, r.originalFilename]
        .map((v) => (v ?? '').toLowerCase())
      if (!hay.some((v) => v.includes(q))) return false
    }
    if (f.from || f.to) {
      const day = useDay(r.useDate)
      if (!day) return false
      if (f.from && day < f.from) return false
      if (f.to && day > f.to) return false
    }
    return true
  })
}

export function asSortKey(raw: string): ReceiptSortKey {
  return (RECEIPT_SORT_KEYS as readonly string[]).includes(raw) ? (raw as ReceiptSortKey) : 'useDate'
}

/** 새 배열을 돌려준다, 받은 배열은 건드리지 않는다 */
export function sortReceipts<T extends FilterableReceipt>(rows: readonly T[], key: ReceiptSortKey, dir: 'asc' | 'desc'): T[] {
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    if (key === 'totalAmount') return sign * ((a.totalAmount ?? 0) - (b.totalAmount ?? 0))
    const av = String(a[key] ?? '')
    const bv = String(b[key] ?? '')
    return sign * av.localeCompare(bv, 'ko')
  })
}

export function pageSlice<T>(rows: readonly T[], page: number, size: number): T[] {
  const start = (Math.max(1, page) - 1) * size
  return rows.slice(start, start + size)
}

/** Content-Disposition 에서 파일명. filename* (UTF-8) 이 먼저, 없으면 filename */
export function filenameFromDisposition(header: string | null | undefined): string | null {
  if (!header) return null
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)
  if (star) {
    try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')) } catch { /* 아래로 */ }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(header)
  return plain ? plain[1].trim() : null
}

/** 서버가 파일명을 안 줬을 때: 정산서_YYYYMMDD.ext (KST 날짜) */
export function fallbackFilename(ext: 'xlsx' | 'zip', now: Date = new Date()): string {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000)
  const ymd = kst.toISOString().slice(0, 10).replace(/-/g, '')
  return `정산서_${ymd}.${ext}`
}

/**
 * 바뀐 칸만 고른다. 편집 칸은 처음 값과 저장할 값을 같은 꼴(다듬은 글, 정수)로 만들어 넘긴다
 * 다 보내면 안 고친 칸도 덮어써서, 옆에서 먼저 고친 값을 지운다 (카드번호가 그랬다)
 */
export function changedFields<T extends object>(base: T, next: T): Partial<T> {
  const out: Partial<T> = {}
  for (const key of Object.keys(next) as (keyof T)[]) {
    if (!Object.is(base[key], next[key])) out[key] = next[key]
  }
  return out
}
