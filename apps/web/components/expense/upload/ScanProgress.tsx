'use client'

// 처리 중 카드: 지금 읽는 파일, 진행 막대, 완료 대기 오류 수, 파일별 상태
import { Loader2, CheckCircle2, AlertCircle, X } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import { SCAN_PROGRESS } from '@/lib/terms/expense-upload'
import type { ProgressItem } from './upload-logic'
import styles from './upload.module.css'

interface Props {
  progress: ProgressItem[]
  done: number
  /** 추가 패널 안에서는 머리와 개수 칸을 뺀다 */
  compact?: boolean
  onCancel?: () => void
}

function StatusIcon({ status }: { status: ProgressItem['status'] }) {
  if (status === 'processing') return <Loader2 size={14} className={styles.spin} aria-hidden />
  if (status === 'done') return <CheckCircle2 size={14} className={styles.countDone} aria-hidden />
  if (status === 'error') return <AlertCircle size={14} className={styles.countError} aria-hidden />
  return <span className={styles.dot} aria-hidden />
}

export default function ScanProgress({ progress, done, compact = false, onCancel }: Props) {
  const total = progress.length
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  const count = (s: ProgressItem['status']) => progress.filter((p) => p.status === s).length
  const current = progress.find((p) => p.status === 'processing')

  return (
    <div className={compact ? undefined : styles.card} role="status" aria-live="polite">
      {!compact && (
        <div className={styles.progressHead}>
          <div>
            <p className={styles.infoStrong}>{SCAN_PROGRESS.title}</p>
            <p className={`${styles.faint} ${styles.progressName}`}>{current ? current.filename : SCAN_PROGRESS.preparing}</p>
          </div>
          {onCancel && (
            <NbButton variant="ghost" onClick={onCancel}>
              <X size={14} aria-hidden /> {SCAN_PROGRESS.cancel}
            </NbButton>
          )}
        </div>
      )}
      <div className={styles.barMeta}>
        <span>{SCAN_PROGRESS.count(done, total)}</span>
        <span>{pct}%</span>
      </div>
      <div className={styles.bar}><div className={styles.barFill} style={{ width: `${pct}%` }} /></div>
      {!compact && (
        <div className={styles.counts}>
          <div className={styles.count}><strong className={styles.countDone}>{count('done')}</strong><span className={styles.faint}>{SCAN_PROGRESS.done}</span></div>
          <div className={styles.count}><strong className={styles.countPending}>{count('pending')}</strong><span className={styles.faint}>{SCAN_PROGRESS.pending}</span></div>
          <div className={styles.count}><strong className={styles.countError}>{count('error')}</strong><span className={styles.faint}>{SCAN_PROGRESS.error}</span></div>
        </div>
      )}
      <ul className={styles.progressList}>
        {progress.map((p, i) => (
          <li key={`${p.filename}-${i}`} className={`${styles.progressRow}${p.status === 'processing' ? ` ${styles.progressRowActive}` : ''}`}>
            <StatusIcon status={p.status} />
            <span className={styles.fileName}>{p.filename}</span>
            {p.status === 'error' && p.error && <span className={styles.rowError} title={p.error}>{p.error}</span>}
            {p.status === 'processing' && <span className={styles.faint}>{SCAN_PROGRESS.analyzing}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}
