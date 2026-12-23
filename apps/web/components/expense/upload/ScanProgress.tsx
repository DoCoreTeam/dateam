'use client'

// 처리 중 카드: 지금 읽는 파일, 진행 막대, 완료 대기 오류 수, 파일별 상태
// AI 분당 한도로 멈춘 동안은 머리와 그 줄에 남은 초를 보인다 (I04f)
import { useEffect, useState } from 'react'
import { Loader2, CheckCircle2, AlertCircle, Clock, X } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import { SCAN_PROGRESS } from '@/lib/terms/expense-upload'
import { waitSecondsLeft, type ProgressItem } from './upload-logic'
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
  if (status === 'waiting') return <Clock size={14} className={styles.countPending} aria-hidden />
  return <span className={styles.dot} aria-hidden />
}

/** 기다리는 줄이 있는 동안 1초마다 다시 그려 남은 초를 줄인다 */
const TICK_MS = 1_000

function useNowWhile(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS)
    return () => window.clearInterval(id)
  }, [active])
  return now
}

export default function ScanProgress({ progress, done, compact = false, onCancel }: Props) {
  const total = progress.length
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  const count = (s: ProgressItem['status']) => progress.filter((p) => p.status === s).length
  const current = progress.find((p) => p.status === 'processing')
  const waitingRow = progress.find((p) => p.status === 'waiting')
  const now = useNowWhile(Boolean(waitingRow))
  const waitText = (p: ProgressItem) => SCAN_PROGRESS.waiting(waitSecondsLeft(p.waitUntil ?? 0, now))
  const headLine = waitingRow ? waitText(waitingRow) : current ? current.filename : SCAN_PROGRESS.preparing

  return (
    <div className={compact ? undefined : styles.card} role="status" aria-live="polite">
      {!compact && (
        <div className={styles.progressHead}>
          <div>
            <p className={styles.infoStrong}>{SCAN_PROGRESS.title}</p>
            <p className={`${styles.faint} ${styles.progressName}`}>{headLine}</p>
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
          <div className={styles.count}><strong className={styles.countPending}>{count('pending') + count('waiting')}</strong><span className={styles.faint}>{SCAN_PROGRESS.pending}</span></div>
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
            {p.status === 'waiting' && <span className={styles.faint}>{waitText(p)}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}
