'use client'

/**
 * 영수증 올리기 흐름의 상태와 동작 (P0191 I07a)
 *
 * DARA 의 ocr/page.tsx 가 화면 안에 들고 있던 상태를 한 훅으로 모았다. 화면 조각은 이 값을 받아 그리기만 한다.
 * 단계: 업로드, 처리 중, OCR 검토, 완료. 검토 중인 내용은 바뀔 때마다 브라우저에 24시간 보관한다.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DuplicateReceipt } from '@/lib/expense/types'
import { EXPENSE_NO_NATIONAL_PROJECT } from '@/lib/terms/expense'
import { SCAN_ERROR, REVIEW, CREATE, DRAFT, UPLOAD_BAR } from '@/lib/terms/expense-upload'
import {
  SCAN_CONCURRENCY, DRAFT_KEY, runPool, itemFromScan, failedItem, markDuplicates, mergeAdded, replaceRetried,
  missingExpenseCount, buildSettlementInput, deselectFiles, parseDraft, serializeDraft, selectedItems,
  type ScanItem, type ProgressItem,
} from './upload-logic'
import { scanFile, createSettlement } from './api-client'
import type { ToastKind } from './UploadToast'

export type Step = 'upload' | 'processing' | 'review' | 'done'
export interface DoneInfo { settlementId: string; excelFilename: string; zipFilename: string }

interface BatchState { progress: ProgressItem[]; done: number }
const EMPTY_BATCH: BatchState = { progress: [], done: 0 }

/** 파일 여러 장을 넷씩 읽는다. 진행은 onBatch 로 알리고 결과는 원래 순서로 돌려준다 */
async function scanBatch(files: File[], onBatch: (b: BatchState) => void, cancel: { cancelled: boolean; ctrl: AbortController }): Promise<ScanItem[]> {
  const progress: ProgressItem[] = files.map((f) => ({ filename: f.name, status: 'pending' }))
  let done = 0
  const emit = () => onBatch({ progress: [...progress], done })
  emit()
  return runPool(files, async (file) => {
    const out = await scanFile(file, cancel.ctrl.signal)
    return out.ok ? itemFromScan(file.name, out.data) : failedItem(file.name, out.error)
  }, {
    concurrency: SCAN_CONCURRENCY,
    isCancelled: () => cancel.cancelled,
    onStart: (i) => { progress[i] = { ...progress[i], status: 'processing' }; emit() },
    onDone: (i, r) => {
      progress[i] = r.error ? { ...progress[i], status: 'error', error: r.error } : { ...progress[i], status: 'done' }
      done += 1
      emit()
    },
  })
}

export function useUploadFlow(show: (kind: ToastKind, message: string) => void) {
  const [step, setStep] = useState<Step>('upload')
  const [files, setFiles] = useState<File[]>([])
  const [items, setItems] = useState<ScanItem[]>([])
  const [batch, setBatch] = useState<BatchState>(EMPTY_BATCH)
  const [addFiles, setAddFiles] = useState<File[]>([])
  const [addBatch, setAddBatch] = useState<BatchState>(EMPTY_BATCH)
  const [isAdding, setIsAdding] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [isRetrying, setIsRetrying] = useState(false)
  const [conflicts, setConflicts] = useState<DuplicateReceipt[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [done, setDone] = useState<DoneInfo | null>(null)
  const cancelRef = useRef({ cancelled: false, ctrl: new AbortController() })

  // 다른 화면에 갔다 와도 검토하던 내용을 되살린다. 첫 그림은 서버와 같아야 해서 붙은 뒤에 읽는다
  useEffect(() => {
    const restored = parseDraft(window.localStorage.getItem(DRAFT_KEY), Date.now())
    if (!restored) { window.localStorage.removeItem(DRAFT_KEY); return }
    setItems(restored)
    setStep('review')
    show('info', DRAFT.restored)
  }, [show])

  useEffect(() => {
    if (step !== 'review' || items.length === 0) return
    try { window.localStorage.setItem(DRAFT_KEY, serializeDraft(items, Date.now())) } catch { /* 용량이 차도 작업은 이어간다 */ }
  }, [items, step])

  const clearDraft = useCallback(() => { window.localStorage.removeItem(DRAFT_KEY) }, [])

  const startScan = useCallback(async () => {
    if (files.length === 0) { show('error', UPLOAD_BAR.noFiles); return }
    cancelRef.current = { cancelled: false, ctrl: new AbortController() }
    const cancel = cancelRef.current
    setStep('processing')
    const results = await scanBatch(files, setBatch, cancel)
    if (cancel.cancelled) return
    const marked = markDuplicates(results)
    setItems(marked)
    setStep('review')
    if (marked.length > 0 && marked.every((r) => r.error)) show('error', SCAN_ERROR.allFailed)
  }, [files, show])

  const cancelScan = useCallback(() => {
    cancelRef.current.cancelled = true
    cancelRef.current.ctrl.abort()
    setBatch(EMPTY_BATCH)
    setStep('upload')
  }, [])

  const runAdd = useCallback(async () => {
    if (addFiles.length === 0) return
    setIsAdding(true)
    const results = await scanBatch(addFiles, setAddBatch, { cancelled: false, ctrl: new AbortController() })
    setItems((prev) => mergeAdded(prev, results))
    setFiles((prev) => [...prev, ...addFiles.filter((f) => !prev.some((p) => p.name === f.name))])
    setAddFiles([])
    setAddBatch(EMPTY_BATCH)
    setShowAdd(false)
    setIsAdding(false)
    show('success', REVIEW.addDone(results.length))
  }, [addFiles, show])

  const failedNames = items.filter((r) => r.error).map((r) => r.filename)
  const retrySources = files.filter((f) => failedNames.includes(f.name))

  const retryFailed = useCallback(async () => {
    if (retrySources.length === 0) return
    setIsRetrying(true)
    try {
      const results = await scanBatch(retrySources, () => {}, { cancelled: false, ctrl: new AbortController() })
      setItems((prev) => replaceRetried(prev, results))
      const ok = results.filter((r) => !r.error).length
      if (ok > 0) show('success', REVIEW.retryDone(ok))
      else show('error', REVIEW.retryAllFailed)
    } catch {
      show('error', REVIEW.retryError)
    } finally {
      setIsRetrying(false)
    }
  }, [retrySources, show])

  const create = useCallback(async (allowDuplicates = false, override?: ScanItem[]) => {
    const working = override ?? items
    const missing = missingExpenseCount(working)
    if (missing > 0) { show('error', CREATE.missingExpense(missing)); return }
    if (selectedItems(working).length === 0) return
    setConflicts(null)
    setCreating(true)
    const out = await createSettlement(buildSettlementInput(working, allowDuplicates, EXPENSE_NO_NATIONAL_PROJECT))
    setCreating(false)
    if (out.kind === 'created') {
      const r = out.result
      setDone({ settlementId: r.settlementId, excelFilename: r.excelFilename, zipFilename: r.zipFilename })
      clearDraft()
      show('success', CREATE.success)
      setStep('done')
      return
    }
    if (out.kind === 'conflict') {
      const c = out.conflict
      if (c.code === 'DUPLICATE_RECEIPTS' && c.duplicates.length > 0) { setConflicts(c.duplicates); return }
      if (c.code === 'DUPLICATE_SETTLEMENT') {
        setDone({ settlementId: c.settlementId, excelFilename: c.excelFilename, zipFilename: c.zipFilename })
        clearDraft()
        show('error', CREATE.existing)
        setStep('done')
        return
      }
    }
    show('error', out.kind === 'failed' && out.error ? out.error : CREATE.failed)
  }, [items, show, clearDraft])

  /** 중복으로 지목된 영수증의 선택을 풀고 바로 다시 만든다 */
  const excludeAndCreate = useCallback(() => {
    const next = deselectFiles(items, (conflicts ?? []).map((d) => d.filename))
    setItems(next)
    setConflicts(null)
    void create(false, next)
  }, [items, conflicts, create])

  const reset = useCallback(() => {
    clearDraft()
    setFiles([])
    setItems([])
    setBatch(EMPTY_BATCH)
    setAddFiles([])
    setAddBatch(EMPTY_BATCH)
    setShowAdd(false)
    setConflicts(null)
    setDone(null)
    setStep('upload')
  }, [clearDraft])

  return {
    step, setStep, files, setFiles, items, setItems, batch, startScan, cancelScan,
    addFiles, setAddFiles, addBatch, isAdding, showAdd, setShowAdd, runAdd,
    isRetrying, canRetry: retrySources.length > 0, retryFailed,
    conflicts, setConflicts, creating, create, excludeAndCreate, done, reset,
  }
}

export type UploadFlowState = ReturnType<typeof useUploadFlow>
