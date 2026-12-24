// 영수증 목록 화면이 부르는 창구 (P0191). 쓰기는 전부 /api/expense/* 를 거친다, 브라우저에서 DB 에 직접 쓰지 않는다
import type { ReceiptExportInput, ReceiptPatch, ReceiptRow, SettlementCreateInput, SettlementCreateResult } from '@/lib/expense/types'
import { fallbackFilename, filenameFromDisposition } from './receipt-filter'

export const RECEIPTS_URL = '/api/expense/receipts'

/** 서버가 준 문장을 그대로 쓴다, 없으면 부르는 쪽의 완성된 문장 */
async function errorOf(res: Response, fallback: string): Promise<Error> {
  const body = await res.json().catch(() => null) as { error?: unknown } | null
  return new Error(typeof body?.error === 'string' && body.error ? body.error : fallback)
}

export async function patchReceipt(id: string, patch: ReceiptPatch, fallback: string): Promise<ReceiptRow> {
  const res = await fetch(`${RECEIPTS_URL}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw await errorOf(res, fallback)
  return res.json() as Promise<ReceiptRow>
}

export async function deleteReceipt(id: string, fallback: string): Promise<void> {
  const res = await fetch(`${RECEIPTS_URL}/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!res.ok) throw await errorOf(res, fallback)
}

/** 정산서 없이 저장해 둔 영수증(정산서 미생성)을 골라 정산서 하나로 묶는다 */
export async function createSettlementFromSaved(receiptIds: string[], fallback: string): Promise<SettlementCreateResult> {
  const body: SettlementCreateInput = { receiptIds }
  const res = await fetch('/api/expense/settlements', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw await errorOf(res, fallback)
  return res.json() as Promise<SettlementCreateResult>
}

/** 묶음 창구가 원본 이미지를 못 찾은 영수증 수를 싣는 머리글 (lib/expense/service.ts MISSING_IMAGES_HEADER) */
const MISSING_IMAGES_HEADER = 'X-Expense-Missing-Images'

/** 머리글 값에서 못 찾은 이미지 수, 없거나 깨졌으면 0 */
export function missingImagesOf(res: Pick<Response, 'headers'>): number {
  const n = Number(res.headers.get(MISSING_IMAGES_HEADER))
  return Number.isInteger(n) && n > 0 ? n : 0
}

/** 응답을 파일로 저장하고 못 찾은 이미지 수를 돌려준다. 파일명은 Content-Disposition, 없으면 정산서_YYYYMMDD */
async function saveResponse(res: Response, ext: 'xlsx' | 'zip', fallback: string): Promise<number> {
  if (!res.ok) throw await errorOf(res, fallback)
  const name = filenameFromDisposition(res.headers.get('Content-Disposition')) ?? fallbackFilename(ext)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
  } finally {
    // 클릭 직후 바로 풀면 일부 브라우저가 받기를 놓친다
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return missingImagesOf(res)
}

/** 저장된 정산서를 DB 기준으로 다시 만들어 받는다 */
export async function downloadSettlement(settlementId: string, kind: 'excel' | 'zip', fallback: string): Promise<number> {
  // 경로를 글자 그대로 적는다, route-census 가 창구 호출을 글자로 센다
  const path = kind === 'excel' ? 'excel-export' : 'zip-export'
  const res = await fetch(`/api/expense/settlements/${encodeURIComponent(settlementId)}/${path}`)
  return saveResponse(res, kind === 'excel' ? 'xlsx' : 'zip', fallback)
}

/** 고른 영수증으로 즉석 정산서 */
export async function downloadSelected(receiptIds: string[], format: ReceiptExportInput['format'], fallback: string): Promise<number> {
  const body: ReceiptExportInput = { receiptIds, format }
  const res = await fetch(`${RECEIPTS_URL}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return saveResponse(res, format === 'excel' ? 'xlsx' : 'zip', fallback)
}
