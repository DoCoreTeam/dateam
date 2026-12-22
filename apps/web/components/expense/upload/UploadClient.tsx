'use client'

// 영수증 올리기 화면 (spec 9.2): 업로드, 처리 중, OCR 검토, 완료 네 단계를 주소 하나에서 넘긴다
// 상태와 동작은 useUploadFlow 가 들고, 이 파일은 단계마다 조각을 고르기만 한다
import { Play, RotateCcw } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import { UPLOAD_BAR, UPLOAD_ZONE } from '@/lib/terms/expense-upload'
import { totalMegabytes } from './upload-logic'
import { useUploadFlow, type UploadFlowState } from './useUploadFlow'
import { useUploadToast } from './UploadToast'
import StepIndicator from './StepIndicator'
import UploadZone from './UploadZone'
import ScanProgress from './ScanProgress'
import ReviewStep from './ReviewStep'
import UploadDoneStep from './UploadDoneStep'
import DuplicateConflictModal from './DuplicateConflictModal'
import styles from './upload.module.css'

function PickStep({ flow }: { flow: UploadFlowState }) {
  const n = flow.files.length
  return (
    <div className={styles.stack}>
      <div className={styles.card}>
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>{UPLOAD_ZONE.cardTitle}</h2>
        </div>
        <UploadZone files={flow.files} onChange={flow.setFiles} />
      </div>
      {n > 0 && (
        <div className={styles.infoBar}>
          <div>
            <p className={styles.infoStrong}>{UPLOAD_BAR.selected(n)}</p>
            <p className={styles.faint}>{UPLOAD_BAR.totalSize(totalMegabytes(flow.files))}</p>
          </div>
          <div className={styles.actions}>
            <NbButton variant="ghost" type="button" onClick={() => flow.setFiles([])}>
              <RotateCcw size={14} aria-hidden /> {UPLOAD_BAR.reset}
            </NbButton>
            <NbButton type="button" onClick={() => void flow.startScan()}>
              <Play size={14} aria-hidden /> {UPLOAD_BAR.startWithCount(n)}
            </NbButton>
          </div>
        </div>
      )}
    </div>
  )
}

export default function UploadClient() {
  const { show, toast } = useUploadToast()
  const flow = useUploadFlow(show)

  return (
    <div className={styles.stack}>
      {flow.step !== 'processing' && <StepIndicator step={flow.step} />}
      {flow.step === 'upload' && <PickStep flow={flow} />}
      {flow.step === 'processing' && <ScanProgress progress={flow.batch.progress} done={flow.batch.done} onCancel={flow.cancelScan} />}
      {flow.step === 'review' && <ReviewStep flow={flow} />}
      {flow.step === 'done' && flow.done && (
        <UploadDoneStep done={flow.done} onNew={flow.reset} onError={(m) => show('error', m)} onNotice={(m) => show('info', m)} />
      )}
      {flow.conflicts && flow.conflicts.length > 0 && (
        <DuplicateConflictModal
          duplicates={flow.conflicts}
          busy={flow.creating}
          onCancel={() => flow.setConflicts(null)}
          onCreateAnyway={() => void flow.create(true)}
          onExclude={flow.excludeAndCreate}
        />
      )}
      {toast}
    </div>
  )
}
