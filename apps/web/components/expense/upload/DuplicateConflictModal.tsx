'use client'

// 정산서를 만들거나 정산서 없이 저장할 때 서버가 409 DUPLICATE_RECEIPTS 로 돌려준 중복 목록. 취소, 그대로 진행, 중복 제외 셋 중 고른다
import NbModal from '@/components/ui/nb/NbModal'
import NbButton from '@/components/ui/nb/NbButton'
import type { DuplicateReceipt } from '@/lib/expense/types'
import { DUP_MODAL } from '@/lib/terms/expense-upload'
import styles from './upload.module.css'

interface Props {
  duplicates: DuplicateReceipt[]
  busy: boolean
  onCancel: () => void
  onCreateAnyway: () => void
  onExclude: () => void
}

export default function DuplicateConflictModal({ duplicates, busy, onCancel, onCreateAnyway, onExclude }: Props) {
  return (
    <NbModal
      title={DUP_MODAL.title(duplicates.length)}
      onClose={onCancel}
      disableClose={busy}
      footer={
        <>
          <NbButton variant="ghost" type="button" disabled={busy} onClick={onCancel}>{DUP_MODAL.cancel}</NbButton>
          <NbButton variant="secondary" type="button" disabled={busy} onClick={onCreateAnyway}>{DUP_MODAL.createAnyway}</NbButton>
          <NbButton type="button" disabled={busy} onClick={onExclude}>{DUP_MODAL.exclude}</NbButton>
        </>
      }
    >
      <p className={styles.muted}>{DUP_MODAL.subtitle}</p>
      <ul className={styles.dupList}>
        {duplicates.map((d) => (
          <li key={`${d.index}-${d.filename}`} className={styles.dupItem}>
            <p className={styles.infoStrong} title={d.filename}>{d.vendorName || d.filename}</p>
            <p className={styles.faint}>
              {d.reason === 'already_saved' ? DUP_MODAL.saved : DUP_MODAL.same(d.duplicateOf)}
              {d.matchedBy === 'content' && <span className={styles.dupContent}>{DUP_MODAL.byContent}</span>}
            </p>
          </li>
        ))}
      </ul>
    </NbModal>
  )
}
