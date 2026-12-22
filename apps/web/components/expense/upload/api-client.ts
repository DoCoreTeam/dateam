/**
 * 영수증 올리기 화면이 부르는 창구 (P0191 I07a)
 *
 * 쓰기는 전부 /api/expense/* 를 거친다. 브라우저에서 DB 에 직접 쓰지 않는다(cli-parity).
 * 실패는 던지지 않고 값으로 돌려준다. 한 장이 실패해도 나머지 처리는 이어져야 한다.
 */
import type { ReceiptScanResult, SettlementCreateInput, SettlementCreateResult, SettlementConflict } from '@/lib/expense/types'
import { UPLOAD_LIMIT } from '@/lib/terms/expense-upload'
import {
  describeScanError, filenameFromDisposition, fitWithin, jpgName, uploadPlan,
  DOWNSCALE_QUALITIES, SCAN_TIMEOUT_MS, UPLOAD_BODY_LIMIT_BYTES,
} from './upload-logic'
import { missingImagesOf } from '../receipts/api'

export type ScanOutcome = { ok: true; data: ReceiptScanResult } | { ok: false; error: string }

async function serverError(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown }
    return typeof body.error === 'string' ? body.error : null
  } catch {
    return null
  }
}

type Prepared = { ok: true; file: File } | { ok: false; error: string }

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

/** 큰 사진을 긴 변 2400px JPEG 로 줄인다. 4MB 아래가 될 때까지 품질을 낮춘다 */
async function downscale(file: File): Promise<Prepared> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return { ok: false, error: UPLOAD_LIMIT.shrinkFailed }
  }
  try {
    const size = fitWithin(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return { ok: false, error: UPLOAD_LIMIT.shrinkFailed }
    // 투명한 PNG 가 JPEG 에서 검게 되지 않게 흰 바탕을 먼저 칠한다
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, size.width, size.height)
    ctx.drawImage(bitmap, 0, 0, size.width, size.height)
    for (const q of DOWNSCALE_QUALITIES) {
      const blob = await canvasBlob(canvas, q)
      if (blob && blob.size <= UPLOAD_BODY_LIMIT_BYTES) {
        return { ok: true, file: new File([blob], jpgName(file.name), { type: 'image/jpeg', lastModified: file.lastModified }) }
      }
    }
    return { ok: false, error: UPLOAD_LIMIT.shrinkFailed }
  } finally {
    bitmap.close()
  }
}

/** 올릴 수 있는 꼴로. 4MB 이하는 그대로, 넘는 사진은 줄이고, 넘는 HEIC PDF 는 그 줄을 실패로 */
export async function prepareForUpload(file: File): Promise<Prepared> {
  const plan = uploadPlan(file)
  if (plan.kind === 'as-is') return { ok: true, file }
  if (plan.kind === 'reject') return { ok: false, error: plan.reason }
  return downscale(file)
}

/** 한 장을 읽는다. 바깥 취소 신호와 200초 시간 제한을 함께 건다 */
export async function scanFile(original: File, outer?: AbortSignal): Promise<ScanOutcome> {
  const prepared = await prepareForUpload(original)
  if (!prepared.ok) return { ok: false, error: prepared.error }
  const file = prepared.file
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; ctrl.abort() }, SCAN_TIMEOUT_MS)
  const onOuter = () => ctrl.abort()
  outer?.addEventListener('abort', onOuter)
  try {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch('/api/expense/scan', { method: 'POST', body: form, signal: ctrl.signal })
    if (!res.ok) {
      return { ok: false, error: describeScanError({ kind: 'http', status: res.status, serverError: await serverError(res) }) }
    }
    return { ok: true, data: (await res.json()) as ReceiptScanResult }
  } catch {
    return { ok: false, error: describeScanError({ kind: timedOut ? 'timeout' : 'network' }) }
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onOuter)
  }
}

export type CreateOutcome =
  | { kind: 'created'; result: SettlementCreateResult }
  | { kind: 'conflict'; conflict: SettlementConflict }
  | { kind: 'failed'; error: string | null }

export async function createSettlement(input: SettlementCreateInput): Promise<CreateOutcome> {
  try {
    const res = await fetch('/api/expense/settlements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
    if (res.status === 409) return { kind: 'conflict', conflict: (await res.json()) as SettlementConflict }
    if (!res.ok) return { kind: 'failed', error: await serverError(res) }
    return { kind: 'created', result: (await res.json()) as SettlementCreateResult }
  } catch {
    return { kind: 'failed', error: null }
  }
}

export interface ExportOutcome { ok: boolean; missingImages: number }

/** 정산서 파일을 받아 저장한다. 이름은 서버가 준 것, 없으면 넘겨받은 이름. 묶음이면 못 찾은 이미지 수를 함께 */
export async function saveExport(url: string, fallbackName: string): Promise<ExportOutcome> {
  try {
    const res = await fetch(url)
    if (!res.ok) return { ok: false, missingImages: 0 }
    const blob = await res.blob()
    const name = filenameFromDisposition(res.headers.get('Content-Disposition')) ?? fallbackName
    const href = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = href
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(href)
    return { ok: true, missingImages: missingImagesOf(res) }
  } catch {
    return { ok: false, missingImages: 0 }
  }
}
