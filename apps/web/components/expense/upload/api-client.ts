/**
 * 영수증 올리기 화면이 부르는 창구 (P0191 I07a)
 *
 * 쓰기는 전부 /api/expense/* 를 거친다. 브라우저에서 DB 에 직접 쓰지 않는다(cli-parity).
 * 실패는 던지지 않고 값으로 돌려준다. 한 장이 실패해도 나머지 처리는 이어져야 한다.
 */
import type {
  ReceiptSaveInput, ReceiptSaveResult, ReceiptScanResult, SettlementCreateInput, SettlementCreateResult, SettlementConflict,
} from '@/lib/expense/types'
import { UPLOAD_LIMIT } from '@/lib/terms/expense-upload'
import {
  describeScanError, budgetDenialOf, nextBudgetHold, filenameFromDisposition, scanEndpoint, fitWithin, fitWidth, jpgName, uploadPlan, pdfPageScale, stackedSize,
  DOWNSCALE_QUALITIES, HEIC_CONVERT_TIMEOUT_MS, HEIC_JPEG_QUALITY, PDF_MAX_PAGES, SCAN_TIMEOUT_MS, UPLOAD_BODY_LIMIT_BYTES,
  withTimeout, type BudgetDenial, type ScanHold,
} from './upload-logic'
import { missingImagesOf } from '../receipts/api'

/** budget: AI 한도 거절이면 그 사유와 풀리는 시각 (I04f) */
export type ScanOutcome = { ok: true; data: ReceiptScanResult } | { ok: false; error: string; budget?: BudgetDenial | null }

async function readBody(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

function errorOf(body: unknown): string | null {
  const e = (body as { error?: unknown } | null)?.error
  return typeof e === 'string' ? e : null
}

async function serverError(res: Response): Promise<string | null> {
  return errorOf(await readBody(res))
}

type Prepared = { ok: true; file: File } | { ok: false; error: string }

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

type Fit = (width: number, height: number) => { width: number; height: number }

function jpegFile(blob: Blob, from: File): File {
  return new File([blob], jpgName(from.name), { type: 'image/jpeg', lastModified: from.lastModified })
}

/** 흰 바탕을 칠한 그림판. 투명한 PNG 가 JPEG 에서 검게 되지 않게 한다 */
function whiteCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, width, height)
  return { canvas, ctx }
}

/** 큰 그림을 JPEG 로 줄인다. 4MB 아래가 될 때까지 품질을 낮춘다. 사진은 긴 변 2400px, 이어 붙인 PDF 는 폭 기준 */
async function downscale(file: File, fit: Fit = fitWithin, failure: string = UPLOAD_LIMIT.shrinkFailed): Promise<Prepared> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return { ok: false, error: failure }
  }
  try {
    const size = fit(bitmap.width, bitmap.height)
    const board = whiteCanvas(size.width, size.height)
    if (!board) return { ok: false, error: failure }
    board.ctx.drawImage(bitmap, 0, 0, size.width, size.height)
    for (const q of DOWNSCALE_QUALITIES) {
      const blob = await canvasBlob(board.canvas, q)
      if (blob && blob.size <= UPLOAD_BODY_LIMIT_BYTES) return { ok: true, file: jpegFile(blob, file) }
    }
    return { ok: false, error: failure }
  } finally {
    bitmap.close()
  }
}

/** HEIC 를 JPEG 으로. Chrome 은 HEIC 를 그리지 못해 썸네일과 원본 보기가 깨진다. 바꾼 뒤에도 4MB 넘으면 줄인다 */
async function convertHeic(file: File): Promise<Blob> {
  // 무거운 변환기는 HEIC 를 올릴 때만 불러온다, 첫 화면 꾸러미에 넣지 않는다
  // csp 판은 eval 과 new Function 없이 돈다. 기본 판과 예전 변환기는 운영 CSP 에 막혀 끝나지 않았다 (I04g)
  const { heicTo } = await import('heic-to/csp')
  return heicTo({ blob: file, type: 'image/jpeg', quality: HEIC_JPEG_QUALITY })
}

async function heicToJpeg(file: File): Promise<Prepared> {
  try {
    // 변환이 멈추면 그 줄이 «분석 중» 에 묶이고 같은 자리를 기다리는 줄도 막힌다, 그래서 시간을 건다
    const blob = await withTimeout<Blob | null>(convertHeic(file), HEIC_CONVERT_TIMEOUT_MS, null)
    if (!blob) return { ok: false, error: UPLOAD_LIMIT.heicFailed }
    const jpg = jpegFile(blob, file)
    return jpg.size <= UPLOAD_BODY_LIMIT_BYTES ? { ok: true, file: jpg } : downscale(jpg)
  } catch {
    return { ok: false, error: UPLOAD_LIMIT.heicFailed }
  }
}

type PdfDoc = Awaited<ReturnType<typeof import('pdfjs-dist')['getDocument']>['promise']>

/** PDF 의 모든 쪽을 그려 세로로 이어 붙인다 (DARA 의 pdf_to_png 와 같은 방식, 배율 2배) */
async function stackPdfPages(doc: PdfDoc): Promise<HTMLCanvasElement | null> {
  const pages = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)))
  const viewports = pages.map((p) => p.getViewport({ scale: pdfPageScale(p.getViewport({ scale: 1 }).width) }))
  const size = stackedSize(viewports)
  const board = whiteCanvas(size.width, size.height)
  if (!board) return null
  let y = 0
  for (const [i, page] of pages.entries()) {
    const vp = viewports[i]
    const one = whiteCanvas(Math.round(vp.width), Math.round(vp.height))
    if (!one) return null
    await page.render({ canvas: one.canvas, canvasContext: one.ctx, viewport: vp }).promise
    board.ctx.drawImage(one.canvas, 0, y)
    y += one.canvas.height
    one.canvas.width = 0
  }
  return board.canvas
}

/** 4MB 넘는 PDF 를 쪽을 이어 붙인 JPEG 하나로. 바꾼 뒤에도 넘으면 폭을 줄인다 */
async function pdfToJpeg(file: File): Promise<Prepared> {
  try {
    // 그리기 도구는 큰 PDF 를 올릴 때만 불러온다. 일꾼 주소는 lib/crm/ui/quote-snapshot.ts 와 같이 꾸러미가 넣어 준다
    const pdfjs = await import('pdfjs-dist')
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
    const doc = await task.promise
    try {
      if (doc.numPages > PDF_MAX_PAGES) return { ok: false, error: UPLOAD_LIMIT.pdfTooManyPages(PDF_MAX_PAGES) }
      const canvas = await stackPdfPages(doc)
      const blob = canvas ? await canvasBlob(canvas, DOWNSCALE_QUALITIES[0]) : null
      if (!blob) return { ok: false, error: UPLOAD_LIMIT.pdfFailed }
      const jpg = jpegFile(blob, file)
      return jpg.size <= UPLOAD_BODY_LIMIT_BYTES ? { ok: true, file: jpg } : downscale(jpg, fitWidth, UPLOAD_LIMIT.pdfShrinkFailed)
    } finally {
      // 6판에서는 문서가 아니라 불러오기 작업이 일꾼과 문서를 함께 닫는다
      void task.destroy()
    }
  } catch {
    return { ok: false, error: UPLOAD_LIMIT.pdfFailed }
  }
}

/** 올릴 수 있는 꼴로. HEIC 는 JPEG 으로, 4MB 이하는 그대로, 넘는 PDF 는 JPEG 으로, 넘는 사진은 줄인다 */
export async function prepareForUpload(file: File): Promise<Prepared> {
  const plan = uploadPlan(file)
  if (plan.kind === 'as-is') return { ok: true, file }
  if (plan.kind === 'reject') return { ok: false, error: plan.reason }
  if (plan.kind === 'heic-to-jpeg') return heicToJpeg(file)
  if (plan.kind === 'pdf-to-jpeg') return pdfToJpeg(file)
  return downscale(file)
}

/** 한 장을 읽는다. 바깥 취소 신호와 200초 시간 제한을 함께 건다. fresh 면 저장된 판독을 건너뛰고 다시 읽는다 */
export async function scanFile(original: File, outer?: AbortSignal, opts: { fresh?: boolean } = {}): Promise<ScanOutcome> {
  const prepared = await prepareForUpload(original)
  if (!prepared.ok) return { ok: false, error: prepared.error }
  return sendScan(prepared.file, outer, opts)
}

/**
 * 여러 장을 읽는 흐름의 한 장. AI 분당 한도에 걸리면 실패로 두지 않고 흐름 전체의 멈춤(hold)에
 * 풀리는 시각을 걸고, 풀리면 다시 보낸다. 변환(HEIC PDF 줄이기)은 한 번만 한다 (I04f)
 * onWait(true) 는 이 줄이 기다리기 시작할 때, onWait(false) 는 다시 보낼 때
 */
export async function scanFileWithHold(
  original: File, outer: AbortSignal | undefined, hold: ScanHold, onWait: (waiting: boolean) => void,
): Promise<ScanOutcome> {
  const prepared = await prepareForUpload(original)
  if (!prepared.ok) return { ok: false, error: prepared.error }
  for (let waits = 0; ; waits++) {
    if (hold.until() > Date.now() && !outer?.aborted) {
      onWait(true)
      await hold.wait(outer)
      onWait(false)
    }
    const out = await sendScan(prepared.file, outer)
    if (out.ok || outer?.aborted) return out
    const until = nextBudgetHold(out.budget, waits, Date.now())
    if (until === null) return out
    hold.hold(until)
  }
}

async function sendScan(file: File, outer?: AbortSignal, opts: { fresh?: boolean } = {}): Promise<ScanOutcome> {
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; ctrl.abort() }, SCAN_TIMEOUT_MS)
  const onOuter = () => ctrl.abort()
  outer?.addEventListener('abort', onOuter)
  try {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(scanEndpoint(opts.fresh), { method: 'POST', body: form, signal: ctrl.signal })
    if (!res.ok) {
      const body = await readBody(res)
      return {
        ok: false,
        error: describeScanError({ kind: 'http', status: res.status, serverError: errorOf(body) }),
        budget: budgetDenialOf(res.status, body),
      }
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

export type SaveOutcome =
  | { kind: 'saved'; result: ReceiptSaveResult }
  | { kind: 'conflict'; conflict: SettlementConflict }
  | { kind: 'failed'; error: string | null }

/** 정산서 없이 영수증만 저장한다. 본문은 정산서 만들기와 같고, 중복이면 409 DUPLICATE_RECEIPTS */
export async function saveReceipts(input: ReceiptSaveInput): Promise<SaveOutcome> {
  try {
    const res = await fetch('/api/expense/receipts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
    if (res.status === 409) return { kind: 'conflict', conflict: (await res.json()) as SettlementConflict }
    if (!res.ok) return { kind: 'failed', error: await serverError(res) }
    return { kind: 'saved', result: (await res.json()) as ReceiptSaveResult }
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
