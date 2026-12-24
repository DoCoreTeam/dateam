'use client'

// OCR 검토 단계 (spec 9.2): 요약 바, 파일 추가 패널, 중복과 실패 배너, 검토 표, 아래 고정 바
import { useState } from 'react'
import { ArrowLeft, FilePlus2, FileSpreadsheet, Loader2, RotateCcw, Save, X } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import EmptyState from '@/components/ui/EmptyState'
import { useAskDialog } from '@/components/ui/useAskDialog'
import { REVIEW, RESET_CONFIRM, wonText } from '@/lib/terms/expense-upload'
import { computeTotals, includeDuplicates, money, type ScanItem } from './upload-logic'
import type { UploadFlowState } from './useUploadFlow'
import UploadZone from './UploadZone'
import ScanProgress from './ScanProgress'
import ScanReviewTable from './ScanReviewTable'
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

export default function ReviewStep({ flow }: { flow: UploadFlowState }) {
  const { ask, dialog } = useAskDialog()
  const [preview, setPreview] = useState<ScanItem | null>(null)
  const totals = computeTotals(flow.items)
  const hasOk = totals.okCount > 0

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
          <h2 className={styles.cardTitle}>{REVIEW.title}</h2>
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
            ? <ScanReviewTable items={flow.items} onChange={flow.setItems} onOpenImage={setPreview} imageOpen={Boolean(preview?.imageHash)} rescan={flow.rescan} />
            : <EmptyState title={REVIEW.emptyTitle} description={REVIEW.emptyDesc} />}
        </div>
      </div>

      <div className={styles.stickyBar}>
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
        <NbButton type="button" disabled={flow.busy || totals.count === 0} onClick={() => void flow.create()}>
          {flow.creating ? <Loader2 size={14} className={styles.spin} aria-hidden /> : <FileSpreadsheet size={14} aria-hidden />}
          {' '}{flow.creating ? REVIEW.creating : REVIEW.create(totals.count)}
        </NbButton>
      </div>

      {preview?.imageHash && <ReceiptLightbox hash={preview.imageHash} filename={preview.filename} onClose={() => setPreview(null)} />}
      {dialog}
    </div>
  )
}
