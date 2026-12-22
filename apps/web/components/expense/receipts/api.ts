// 영수증 목록 화면이 부르는 창구 (P0191). 쓰기는 전부 /api/expense/* 를 거친다, 브라우저에서 DB 에 직접 쓰지 않는다
import type { ReceiptExportInput, ReceiptPatch, ReceiptRow } from '@/lib/expense/types'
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

/** 응답을 파일로 저장한다. 파일명은 Content-Disposition, 없으면 정산서_YYYYMMDD */
async function saveResponse(res: Response, ext: 'xlsx' | 'zip', fallback: string): Promise<void> {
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
}

/** 저장된 정산서를 DB 기준으로 다시 만들어 받는다 */
export async function downloadSettlement(settlementId: string, kind: 'excel' | 'zip', fallback: string): Promise<void> {
  // 경로를 글자 그대로 적는다, route-census 가 창구 호출을 글자로 센다
  const path = kind === 'excel' ? 'excel-export' : 'zip-export'
  const res = await fetch(`/api/expense/settlements/${encodeURIComponent(settlementId)}/${path}`)
  await saveResponse(res, kind === 'excel' ? 'xlsx' : 'zip', fallback)
}

/** 고른 영수증으로 즉석 정산서 */
export async function downloadSelected(receiptIds: string[], format: ReceiptExportInput['format'], fallback: string): Promise<void> {
  const body: ReceiptExportInput = { receiptIds, format }
  const res = await fetch(`${RECEIPTS_URL}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  await saveResponse(res, format === 'excel' ? 'xlsx' : 'zip', fallback)
}
