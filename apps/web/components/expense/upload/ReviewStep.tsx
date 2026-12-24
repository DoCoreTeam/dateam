'use client'

// OCR 검토 단계 (spec 9.2): 요약 바, 파일 추가 패널, 중복과 실패 배너, 검토 표, 아래 고정 바
// 판독 결과가 들어오면(처음 읽기, 되살리기, 파일 추가, 다시 읽기) 열린 편집이 없을 때 지출내역이 빈 첫 줄을 연다.
// 머리에는 지출내역 작성 진행과 「다음 빈 줄 작성」을 두고, 아래 바의 정산서 생성이 지출내역 때문에 꺼지면 같은 단추를 둔다
import { useMemo, useState } from 'react'
import { ArrowLeft, FilePlus2, FileSpreadsheet, Loader2, PenLine, RotateCcw, Save, X } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import EmptyState from '@/components/ui/EmptyState'
import { useAskDialog } from '@/components/ui/useAskDialog'
import { REVIEW, RESET_CONFIRM, wonText } from '@/lib/terms/expense-upload'
import type { ListQuery } from '@/lib/ui/list-query'
import { computeTotals, expenseProgress, includeDuplicates, money, nextIncompleteId, openRowState, reviewRows, type ScanItem } from './upload-logic'
import type { UploadFlowState } from './useUploadFlow'
import UploadZone from './UploadZone'
import ScanProgress from './ScanProgress'
import ScanReviewTable, { REVIEW_BASE_QUERY } from './ScanReviewTable'
import ReceiptLightbox from './ReceiptLightbox'
import { DuplicateBanner, FailureBanner } from './ScanBanners'
import styles from './upload.module.css'

function AddPanel({ flow }: { flow: UploadFlowState }) {
  return (
    <div className={styles.addPanel}>
      <div className={styles.cardHead}>
        <p className={styles.infoStrong}>{REVIEW.addTitle}</p>
        <NbButton variant="ghost" type="button" disabled={flow.isAdding} onClick={() => flow.setShowAdd(false)}>
          <X size={14} aria-hidden /> {REVIEW.addClose}
        </NbButton>
      </div>
      <UploadZone files={flow.addFiles} onChange={flow.setAddFiles} disabled={flow.isAdding} />
      {flow.isAdding && <ScanProgress progress={flow.addBatch.progress} done={flow.addBatch.done} compact />}
      {flow.addFiles.length > 0 && (
        <NbButton type="button" disabled={flow.isAdding} onClick={() => void flow.runAdd()}>
          {flow.isAdding ? REVIEW.addProgress(flow.addBatch.done, flow.addFiles.length) : REVIEW.addRun(flow.addFiles.length)}
        </NbButton>
      )}
    </div>
  )
}

/** 지출내역 작성 진행과 다음 빈 줄로 가는 단추. 빈 줄이 없으면 단추 자리에 완료 표시를 둔다 */
function ExpenseProgress({ done, total, onNext }: { done: number; total: number; onNext: () => void }) {
  if (total === 0) return null
  const pct = Math.round((done / total) * 100)
  return (
    <>
      <span className={styles.progressInline}>
        <span className={styles.bar} role="progressbar" aria-label={REVIEW.progressLabel} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
          <span className={styles.barFill} style={{ width: `${pct}%` }} />
        </span>
        {REVIEW.progress(done, total)}
      </span>
      {done < total
        ? <NbButton type="button" onClick={onNext}><PenLine size={14} aria-hidden /> {REVIEW.nextEmpty}</NbButton>
        : <span className="status-pill status-pill-ok">{REVIEW.progressDone}</span>}
    </>
  )
}

export default function ReviewStep({ flow }: { flow: UploadFlowState }) {
  const { ask, dialog } = useAskDialog()
  const [preview, setPreview] = useState<ScanItem | null>(null)
  const [query, setQuery] = useState<ListQuery>(REVIEW_BASE_QUERY)
  const [editing, setEditing] = useState<string | null>(null)
  // 마지막으로 반영한 판독 횟수. 처음 그릴 때와 판독 결과가 새로 들어올 때 한 번씩만 빈 줄을 연다
  const [seenSeq, setSeenSeq] = useState<number | null>(null)
  const totals = computeTotals(flow.items)
  const hasOk = totals.okCount > 0
  const rows = useMemo(() => reviewRows(flow.items, query.sort.key, query.sort.dir), [flow.items, query.sort.key, query.sort.dir])
  const progress = expenseProgress(flow.items)
  const missing = progress.total - progress.done

  /**
   * 줄을 연다 (판독 직후 첫 빈 줄, 저장하고 다음, 다음 빈 줄 작성, 줄 누름 모두 여기로).
   * 원본이 있으면 원본 창이 먼저 크게 뜨고, 닫으면 그 줄의 지출내역 칸에 커서가 간다 (v0.11.118 의 흐름)
   */
  function openRow(id: string | null) {
    const row = id ? flow.items.find((r) => r.clientId === id) ?? null : null
    const next = openRowState(row)
    setEditing(next.editing)
    setPreview(next.viewer ? row : null)
  }

  // 그리는 중에 상태를 맞추는 React 의 방식(효과를 쓰지 않음). 열린 편집이 있으면 그대로 둔다
  if (seenSeq !== flow.scanSeq) {
    setSeenSeq(flow.scanSeq)
    if (editing === null) openRow(nextIncompleteId(rows, null))
  }

  /** 지금 열린 줄 다음의 빈 줄을 연다 (없으면 처음부터) */
  function openNextEmpty() {
    const id = nextIncompleteId(rows, editing)
    if (id) openRow(id)
  }

  async function reset() {
    const ok = await ask.confirm({
      title: RESET_CONFIRM.title,
      body: RESET_CONFIRM.body(flow.items.length),
      confirmLabel: RESET_CONFIRM.confirm,
      danger: true,
    })
    if (ok) flow.reset()
  }

  return (
    <div className={styles.stack}>
      <div className={styles.infoBar}>
        <div>
          <p className={styles.infoStrong}>{REVIEW.summaryHead(totals.count, totals.okCount)}</p>
          <p className={styles.faint}>{REVIEW.hint}</p>
        </div>
        <div className={styles.right}>
          <p className={styles.bigTotal}>
            {wonText(money(totals.total))}
            <small>{REVIEW.summarySelected(totals.count)}</small>
          </p>
          <p className={styles.faint}>
            {REVIEW.summaryBreakdown(money(totals.supply), money(totals.vat))}
            {totals.service > 0 && REVIEW.summaryService(money(totals.service))}
          </p>
        </div>
      </div>

      <div className={styles.card}>
        <div className={styles.cardHead}>
          <div className={styles.titleGroup}>
            <h2 className={styles.cardTitle}>{REVIEW.title}</h2>
            {hasOk && <ExpenseProgress done={progress.done} total={progress.total} onNext={openNextEmpty} />}
          </div>
          {!flow.showAdd && (
            <NbButton variant="secondary" type="button" onClick={() => flow.setShowAdd(true)}>
              <FilePlus2 size={14} aria-hidden /> {REVIEW.addToggle}
            </NbButton>
          )}
        </div>
        {flow.showAdd && <AddPanel flow={flow} />}
        <div className={styles.stack}>
          <DuplicateBanner items={flow.items} onInclude={() => flow.setItems(includeDuplicates(flow.items))} />
          <FailureBanner items={flow.items} canRetry={flow.canRetry} retrying={flow.isRetrying} onRetry={() => void flow.retryFailed()} />
          {hasOk
            ? (
              <ScanReviewTable
                items={flow.items}
                onChange={flow.setItems}
                onOpenImage={setPreview}
                imageOpen={Boolean(preview?.imageHash)}
                rescan={flow.rescan}
                query={query}
                onQueryChange={(patch) => setQuery((q) => ({ ...q, ...patch }))}
                editing={editing}
                onEdit={openRow}
              />
            )
            : <EmptyState title={REVIEW.emptyTitle} description={REVIEW.emptyDesc} />}
        </div>
      </div>

      <div className={styles.stickyBar}>
        {missing > 0 && (
          <>
            <span className={styles.blockedReason}>{REVIEW.createBlocked(missing)}</span>
            <NbButton variant="secondary" type="button" onClick={openNextEmpty}>
              <PenLine size={14} aria-hidden /> {REVIEW.nextEmpty}
            </NbButton>
          </>
        )}
        <NbButton variant="ghost" type="button" disabled={flow.busy} onClick={() => void reset()}>
          <RotateCcw size={14} aria-hidden /> {REVIEW.reset}
        </NbButton>
        <NbButton variant="secondary" type="button" disabled={flow.busy} onClick={() => flow.setStep('upload')}>
          <ArrowLeft size={14} aria-hidden /> {REVIEW.back}
        </NbButton>
        <NbButton variant="secondary" type="button" disabled={flow.busy || totals.count === 0} title={REVIEW.saveHint} onClick={() => void flow.save()}>
          {flow.saving ? <Loader2 size={14} className={styles.spin} aria-hidden /> : <Save size={14} aria-hidden />}
          {' '}{flow.saving ? REVIEW.saving : REVIEW.save(totals.count)}
        </NbButton>
        <NbButton
          type="button"
          disabled={flow.busy || totals.count === 0 || missing > 0}
          title={missing > 0 ? REVIEW.createBlocked(missing) : undefined}
          onClick={() => void flow.create()}
        >
          {flow.creating ? <Loader2 size={14} className={styles.spin} aria-hidden /> : <FileSpreadsheet size={14} aria-hidden />}
          {' '}{flow.creating ? REVIEW.creating : REVIEW.create(totals.count)}
        </NbButton>
      </div>

      {preview?.imageHash && <ReceiptLightbox hash={preview.imageHash} filename={preview.filename} onClose={() => setPreview(null)} />}
      {dialog}
    </div>
  )
}
