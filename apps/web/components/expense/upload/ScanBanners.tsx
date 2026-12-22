'use client'

// 검토 표 위의 두 배너: 자동으로 뺀 중복, 처리에 실패한 파일
import { AlertTriangle, RefreshCw } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import { REVIEW } from '@/lib/terms/expense-upload'
import { isSavedDuplicate, type ScanItem } from './upload-logic'
import styles from './upload.module.css'

const SHOWN = 3

/** 중복이라 선택이 풀린 줄. 사용자가 다시 고른 줄은 배너에서 빠진다 */
export function DuplicateBanner({ items, onInclude }: { items: ScanItem[]; onInclude: () => void }) {
  const dups = items.filter((r) => !r.error && r.duplicateOf && !r.selected)
  if (dups.length === 0) return null
  return (
    <div className={`${styles.banner} ${styles.bannerWarn}`} role="status">
      <div className={styles.bannerHead}>
        <span><AlertTriangle size={14} aria-hidden /> {REVIEW.dupBanner(dups.length)}</span>
        <NbButton variant="secondary" type="button" onClick={onInclude}>{REVIEW.dupInclude}</NbButton>
      </div>
      <ul className={styles.bannerList}>
        {dups.slice(0, SHOWN).map((r) => (
          <li key={r.clientId}>
            {isSavedDuplicate(r.duplicateOf) ? REVIEW.dupSaved(r.filename) : REVIEW.dupSame(r.filename, r.duplicateOf ?? '')}
          </li>
        ))}
        {dups.length > SHOWN && <li>{REVIEW.dupMore(dups.length - SHOWN)}</li>}
      </ul>
    </div>
  )
}

interface FailureProps {
  items: ScanItem[]
  canRetry: boolean
  retrying: boolean
  onRetry: () => void
}

export function FailureBanner({ items, canRetry, retrying, onRetry }: FailureProps) {
  const failed = items.filter((r) => r.error)
  if (failed.length === 0) return null
  return (
    <div className={`${styles.banner} ${styles.bannerDanger}`} role="alert">
      <div className={styles.bannerHead}>
        <span><AlertTriangle size={14} aria-hidden /> {REVIEW.failBanner(failed.length)}</span>
        {canRetry ? (
          <NbButton variant="secondary" type="button" disabled={retrying} onClick={onRetry}>
            <RefreshCw size={14} aria-hidden className={retrying ? styles.spin : undefined} /> {retrying ? REVIEW.failRetrying : REVIEW.failRetry}
          </NbButton>
        ) : (
          <span className={styles.faint}>{REVIEW.failNoSource}</span>
        )}
      </div>
      <ul className={styles.bannerList}>
        {failed.map((r) => <li key={r.clientId}>{REVIEW.failLine(r.filename, r.error ?? '')}</li>)}
      </ul>
    </div>
  )
}
