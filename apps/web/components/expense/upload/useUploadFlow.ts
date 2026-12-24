'use client'

/**
 * 영수증 올리기 흐름의 상태와 동작 (P0191 I07a)
 *
 * DARA 의 ocr/page.tsx 가 화면 안에 들고 있던 상태를 한 훅으로 모았다. 화면 조각은 이 값을 받아 그리기만 한다.
 * 단계: 업로드, 처리 중, OCR 검토, 완료. 검토 중인 내용은 바뀔 때마다 브라우저에 24시간 보관한다.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DuplicateReceipt } from '@/lib/expense/types'
import { createClient } from '@/lib/supabase/client'
import { EXPENSE_NO_NATIONAL_PROJECT } from '@/lib/terms/expense'
import { SCAN_ERROR, REVIEW, CREATE, DRAFT, UPLOAD_BAR, RESCAN, SAVE } from '@/lib/terms/expense-upload'
import {
  SCAN_CONCURRENCY, DRAFT_KEY, runPool, itemFromScan, failedItem, markDuplicates, mergeAdded, replaceRetried,
  missingExpenseCount, buildSettlementInput, deselectFiles, conflictClientIds, parseDraft, serializeDraft, selectedItems,
  draftKeyFor, fileKey, rescanSource, applyRescan, createScanHold, retimeWaiting,
  type ScanItem, type ProgressItem,
} from './upload-logic'
import { scanFile, scanFileWithHold, createSettlement, saveReceipts } from './api-client'
import type { ToastKind } from './UploadToast'

export type Step = 'upload' | 'processing' | 'review' | 'done'
/** 완료 단계: 정산서를 만들었거나(받기 단추) 정산서 없이 저장했다(목록으로 가는 길) */
export type DoneInfo =
  | { kind: 'settlement'; settlementId: string; excelFilename: string; zipFilename: string }
  | { kind: 'saved'; receiptCount: number; totalAmount: number }
/** 중복 안내 창에서 「그대로 진행」 「중복 제외」가 다시 부를 동작 */
export type ConflictAction = 'create' | 'save'

interface BatchState { progress: ProgressItem[]; done: number }
const EMPTY_BATCH: BatchState = { progress: [], done: 0 }

/**
 * 파일 여러 장을 넷씩 읽는다. 진행은 onBatch 로 알리고 결과는 원래 순서로 돌려준다.
 * AI 분당 한도에 걸리면 흐름 전체가 한 멈춤을 따라 기다렸다 다시 보낸다 (I04f)
 */
async function scanBatch(files: File[], onBatch: (b: BatchState) => void, cancel: { cancelled: boolean; ctrl: AbortController }): Promise<ScanItem[]> {
  let progress: ProgressItem[] = files.map((f) => ({ filename: f.name, status: 'pending' }))
  let done = 0
  const emit = () => onBatch({ progress: [...progress], done })
  const hold = createScanHold((until) => { progress = retimeWaiting(progress, until); emit() })
  emit()
  return runPool(files, async (file, i) => {
    const out = await scanFileWithHold(file, cancel.ctrl.signal, hold, (waiting) => {
      progress[i] = waiting
        ? { ...progress[i], status: 'waiting', waitUntil: hold.until() }
        : { ...progress[i], status: 'processing', waitUntil: undefined }
      emit()
    })
    return out.ok ? itemFromScan(file.name, out.data, fileKey(file)) : failedItem(file.name, out.error, fileKey(file))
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
  const [conflictAction, setConflictAction] = useState<ConflictAction>('create')
  const [creating, setCreating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState<DoneInfo | null>(null)
  // 다시 읽는 줄과 그 줄의 실패 사유. 실패해도 줄은 실패 배너로 옮기지 않고 있던 값을 남긴다
  const [rescanning, setRescanning] = useState<ReadonlySet<string>>(() => new Set())
  const [rescanErrors, setRescanErrors] = useState<Readonly<Record<string, string>>>({})
  // 판독 결과가 새로 들어온 횟수(처음 읽기, 되살리기, 파일 추가, 실패 다시 시도, 다시 읽기).
  // 검토 단계는 이 값이 바뀌면 열린 편집이 없을 때 지출내역이 빈 첫 줄을 연다
  const [scanSeq, setScanSeq] = useState(0)
  const bumpScan = useCallback(() => setScanSeq((n) => n + 1), [])
  const cancelRef = useRef({ cancelled: false, ctrl: new AbortController() })
  // 초안 키는 사용자 id 를 붙인다. 세션은 쿠키에서 읽으므로 네트워크를 안 탄다. 모르면 초안을 쓰지 않는다
  // 초안의 주인(지금 사용자 id). 키에도 붙고 초안 안에도 적어, 다른 사람의 초안은 되살리지 않는다
  const [draftOwner, setDraftOwner] = useState<string | null>(null)
  const draftKey = draftKeyFor(draftOwner)

  // 다른 화면에 갔다 와도 검토하던 내용을 되살린다. 첫 그림은 서버와 같아야 해서 붙은 뒤에 읽는다
  useEffect(() => {
    let alive = true
    // 사용자 구분이 없던 옛 키는 누구 것인지 모르므로 지운다
    window.localStorage.removeItem(DRAFT_KEY)
    void createClient().auth.getSession().then(({ data }) => {
      const owner = data.session?.user.id ?? null
      const key = draftKeyFor(owner)
      if (!alive || !owner || !key) return
      setDraftOwner(owner)
      const restored = parseDraft(window.localStorage.getItem(key), Date.now(), owner)
      if (!restored) { window.localStorage.removeItem(key); return }
      setItems(restored)
      setScanSeq((n) => n + 1)
      setStep('review')
      show('info', DRAFT.restored)
    }).catch(() => { /* 세션을 못 읽으면 초안 없이 간다 */ })
    return () => { alive = false }
  }, [show])

  useEffect(() => {
    if (!draftKey || !draftOwner || step !== 'review' || items.length === 0) return
    try { window.localStorage.setItem(draftKey, serializeDraft(items, Date.now(), draftOwner)) } catch { /* 용량이 차도 작업은 이어간다 */ }
  }, [items, step, draftKey, draftOwner])

  const clearDraft = useCallback(() => { if (draftKey) window.localStorage.removeItem(draftKey) }, [draftKey])

  const startScan = useCallback(async () => {
    if (files.length === 0) { show('error', UPLOAD_BAR.noFiles); return }
    cancelRef.current = { cancelled: false, ctrl: new AbortController() }
    const cancel = cancelRef.current
    setStep('processing')
    const results = await scanBatch(files, setBatch, cancel)
    if (cancel.cancelled) return
    const marked = markDuplicates(results)
    setItems(marked)
    bumpScan()
    setStep('review')
    if (marked.length > 0 && marked.every((r) => r.error)) show('error', SCAN_ERROR.allFailed)
  }, [files, show, bumpScan])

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
    bumpScan()
    setFiles((prev) => [...prev, ...addFiles.filter((f) => !prev.some((p) => fileKey(p) === fileKey(f)))])
    setAddFiles([])
    setAddBatch(EMPTY_BATCH)
    setShowAdd(false)
    setIsAdding(false)
    show('success', REVIEW.addDone(results.length))
  }, [addFiles, show, bumpScan])

  const failedIds = new Set(items.filter((r) => r.error).map((r) => r.clientId))
  const retrySources = files.filter((f) => failedIds.has(fileKey(f)))

  const retryFailed = useCallback(async () => {
    if (retrySources.length === 0) return
    setIsRetrying(true)
    try {
      const results = await scanBatch(retrySources, () => {}, { cancelled: false, ctrl: new AbortController() })
      setItems((prev) => replaceRetried(prev, results))
      const ok = results.filter((r) => !r.error).length
      if (ok > 0) bumpScan()
      if (ok > 0) show('success', REVIEW.retryDone(ok))
      else show('error', REVIEW.retryAllFailed)
    } catch {
      show('error', REVIEW.retryError)
    } finally {
      setIsRetrying(false)
    }
  }, [retrySources, show, bumpScan])

  const canRescan = useCallback((clientId: string) => rescanSource(files, clientId) !== null, [files])

  /** 한 줄을 원래 파일로 다시 읽는다 (?fresh=1, 저장된 판독을 건너뜀) */
  const rescanRow = useCallback(async (clientId: string) => {
    const source = rescanSource(files, clientId)
    if (!source) return
    setRescanning((prev) => new Set([...prev, clientId]))
    setRescanErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== clientId)))
    try {
      const out = await scanFile(source, undefined, { fresh: true })
      if (out.ok) {
        setItems((prev) => applyRescan(prev, clientId, itemFromScan(source.name, out.data, clientId)))
        bumpScan()
        show('success', RESCAN.done(out.data.vendorName || source.name))
      } else {
        setRescanErrors((prev) => ({ ...prev, [clientId]: out.error }))
      }
    } catch {
      setRescanErrors((prev) => ({ ...prev, [clientId]: SCAN_ERROR.other(0) }))
    } finally {
      setRescanning((prev) => new Set([...prev].filter((id) => id !== clientId)))
    }
  }, [files, show, bumpScan])

  const create = useCallback(async (allowDuplicates = false, override?: ScanItem[]) => {
    const working = override ?? items
    const missing = missingExpenseCount(working)
    if (missing > 0) { show('error', CREATE.missingExpense(missing)); return }
    if (selectedItems(working).length === 0) { show('error', CREATE.noneSelected); return }
    setConflicts(null)
    setCreating(true)
    const out = await createSettlement(buildSettlementInput(working, allowDuplicates, EXPENSE_NO_NATIONAL_PROJECT))
    setCreating(false)
    if (out.kind === 'created') {
      const r = out.result
      setDone({ kind: 'settlement', settlementId: r.settlementId, excelFilename: r.excelFilename, zipFilename: r.zipFilename })
      clearDraft()
      show('success', CREATE.success)
      setStep('done')
      return
    }
    if (out.kind === 'conflict') {
      const c = out.conflict
      if (c.code === 'DUPLICATE_RECEIPTS' && c.duplicates.length > 0) { setConflictAction('create'); setConflicts(c.duplicates); return }
      if (c.code === 'DUPLICATE_SETTLEMENT') {
        setDone({ kind: 'settlement', settlementId: c.settlementId, excelFilename: c.excelFilename, zipFilename: c.zipFilename })
        clearDraft()
        show('error', CREATE.existing)
        setStep('done')
        return
      }
    }
    show('error', out.kind === 'failed' && out.error ? out.error : CREATE.failed)
  }, [items, show, clearDraft])

  /** 정산서 없이 영수증만 저장한다. 지출내역은 비어도 된다, 정산서를 만들 때 목록에서 채운다 */
  const save = useCallback(async (allowDuplicates = false, override?: ScanItem[]) => {
    const working = override ?? items
    if (selectedItems(working).length === 0) { show('error', CREATE.noneSelected); return }
    setConflicts(null)
    setSaving(true)
    const out = await saveReceipts(buildSettlementInput(working, allowDuplicates, EXPENSE_NO_NATIONAL_PROJECT))
    setSaving(false)
    if (out.kind === 'saved') {
      setDone({ kind: 'saved', receiptCount: out.result.receiptCount, totalAmount: out.result.totalAmount })
      clearDraft()
      show('success', SAVE.success)
      setStep('done')
      return
    }
    if (out.kind === 'conflict' && out.conflict.code === 'DUPLICATE_RECEIPTS' && out.conflict.duplicates.length > 0) {
      setConflictAction('save')
      setConflicts(out.conflict.duplicates)
      return
    }
    show('error', out.kind === 'failed' && out.error ? out.error : SAVE.failed)
  }, [items, show, clearDraft])

  /** 중복 안내 창의 「그대로 진행」: 원래 누른 동작(만들기 또는 저장)을 중복 허용으로 다시 부른다 */
  const proceedAnyway = useCallback(() => {
    void (conflictAction === 'save' ? save(true) : create(true))
  }, [conflictAction, save, create])

  /** 중복으로 지목된 영수증의 선택을 풀고 원래 누른 동작을 바로 다시 부른다 */
  const excludeAndCreate = useCallback(() => {
    const next = deselectFiles(items, conflictClientIds(items, conflicts ?? []))
    setItems(next)
    setConflicts(null)
    if (selectedItems(next).length === 0) { show('error', CREATE.noneLeftAfterExclude); return }
    void (conflictAction === 'save' ? save(false, next) : create(false, next))
  }, [items, conflicts, conflictAction, save, create, show])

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
    setRescanErrors({})
    setStep('upload')
  }, [clearDraft])

  return {
    step, setStep, files, setFiles, items, setItems, batch, startScan, cancelScan,
    addFiles, setAddFiles, addBatch, isAdding, showAdd, setShowAdd, runAdd,
    isRetrying, canRetry: retrySources.length > 0, retryFailed,
    rescan: { canRun: canRescan, running: rescanning, errors: rescanErrors, run: rescanRow },
    /** 판독 결과가 새로 들어온 횟수. 검토 단계가 빈 줄 편집을 자동으로 여는 신호 */
    scanSeq,
    conflicts, setConflicts, creating, create, saving, save, proceedAnyway, excludeAndCreate, done, reset,
    /** 만들기나 저장이 도는 중, 아래 바의 단추를 함께 끈다 */
    busy: creating || saving,
  }
}

export type UploadFlowState = ReturnType<typeof useUploadFlow>
