/**
 * 영수증 올리기 화면이 부르는 창구 (P0191 I07a)
 *
 * 쓰기는 전부 /api/expense/* 를 거친다. 브라우저에서 DB 에 직접 쓰지 않는다(cli-parity).
 * 실패는 던지지 않고 값으로 돌려준다. 한 장이 실패해도 나머지 처리는 이어져야 한다.
 */
import type { ReceiptScanResult, SettlementCreateInput, SettlementCreateResult, SettlementConflict } from '@/lib/expense/types'
import { describeScanError, filenameFromDisposition, SCAN_TIMEOUT_MS } from './upload-logic'

export type ScanOutcome = { ok: true; data: ReceiptScanResult } | { ok: false; error: string }

async function serverError(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown }
    return typeof body.error === 'string' ? body.error : null
  } catch {
    return null
  }
}

/** 한 장을 읽는다. 바깥 취소 신호와 200초 시간 제한을 함께 건다 */
export async function scanFile(file: File, outer?: AbortSignal): Promise<ScanOutcome> {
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

/** 정산서 파일을 받아 저장한다. 이름은 서버가 준 것, 없으면 넘겨받은 이름 */
export async function saveExport(url: string, fallbackName: string): Promise<boolean> {
  try {
    const res = await fetch(url)
    if (!res.ok) return false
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
    return true
  } catch {
    return false
  }
}
