'use client'

// 영수증 올리기 화면 (spec 9.2): 업로드, 처리 중, OCR 검토, 완료 네 단계를 주소 하나에서 넘긴다
// 상태와 동작은 useUploadFlow 가 들고, 이 파일은 단계마다 조각을 고르기만 한다
import { useEffect } from 'react'
import { Lock, Play, RotateCcw } from 'lucide-react'
import EmptyState from '@/components/ui/EmptyState'
import NbButton from '@/components/ui/nb/NbButton'
import { UPLOAD_BAR, UPLOAD_ZONE } from '@/lib/terms/expense-upload'
import { EXPENSE_LIST } from '@/lib/terms/expense-list'
import { totalMegabytes } from './upload-logic'
import { clearPreviewCache } from './preview-store'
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

interface UploadClientProps {
  /** 서버 컴포넌트가 canWrite('/expense') 로 읽어 넘긴다. 화면은 올리기를 끄고, 막는 것은 창구다 */
  canWrite: boolean
}

export default function UploadClient({ canWrite }: UploadClientProps) {
  const { show, toast } = useUploadToast()
  const flow = useUploadFlow(show)
  // 올리기 화면을 떠나면 받아 둔 영수증 원본을 이 탭에서 놓는다
  useEffect(() => () => clearPreviewCache(), [])

  if (!canWrite) {
    return (
      <EmptyState
        title={EXPENSE_LIST.readOnlyUploadTitle}
        description={EXPENSE_LIST.readOnlyNote}
        icon={<Lock size={28} />}
        action={{ label: EXPENSE_LIST.readOnlyUploadAction, href: '/expense/receipts' }}
      />
    )
  }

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
          busy={flow.busy}
          onCancel={() => flow.setConflicts(null)}
          onCreateAnyway={flow.proceedAnyway}
          onExclude={flow.excludeAndCreate}
        />
      )}
      {toast}
    </div>
  )
}
