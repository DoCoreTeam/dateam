'use client'

// 완료 단계: 정산서만, 정산서와 영수증 ZIP 을 받고 새 정산이나 목록으로 간다
// 파일은 저장된 행으로 서버가 다시 만든다(/api/expense/settlements/{id}/excel-export, zip-export)
import { useState } from 'react'
import { CheckCircle2, FileArchive, FileSpreadsheet, Loader2 } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import { EXPENSE_SCREEN } from '@/lib/terms/expense'
import { DONE } from '@/lib/terms/expense-upload'
import { saveExport } from './api-client'
import type { DoneInfo } from './useUploadFlow'
import styles from './upload.module.css'

type Kind = 'excel' | 'zip'

interface Props {
  done: DoneInfo
  onNew: () => void
  onError: (message: string) => void
  /** 받기는 됐지만 알릴 것이 있을 때 (원본 이미지를 못 찾은 영수증) */
  onNotice: (message: string) => void
}

export default function UploadDoneStep({ done, onNew, onError, onNotice }: Props) {
  const [busy, setBusy] = useState<Kind | null>(null)

  async function download(kind: Kind) {
    if (busy) return
    setBusy(kind)
    const id = encodeURIComponent(done.settlementId)
    const out = kind === 'excel'
      ? await saveExport(`/api/expense/settlements/${id}/excel-export`, done.excelFilename)
      : await saveExport(`/api/expense/settlements/${id}/zip-export`, done.zipFilename)
    setBusy(null)
    if (!out.ok) onError(DONE.failed)
    else if (out.missingImages > 0) onNotice(DONE.missingImages(out.missingImages))
  }

  const icon = (kind: Kind) => (busy === kind
    ? <Loader2 size={16} className={styles.spin} aria-hidden />
    : kind === 'excel' ? <FileSpreadsheet size={16} aria-hidden /> : <FileArchive size={16} aria-hidden />)

  return (
    <div className={`${styles.card} ${styles.done}`}>
      <span className={styles.doneIcon}><CheckCircle2 size={32} aria-hidden /></span>
      <h2 className={styles.doneTitle}>{DONE.title}</h2>
      <p className={styles.muted}>{DONE.desc}</p>
      <div className={styles.actions}>
        <NbButton variant="secondary" type="button" disabled={busy !== null} onClick={() => void download('excel')}>
          {icon('excel')} {DONE.excel}
        </NbButton>
        <NbButton type="button" disabled={busy !== null} onClick={() => void download('zip')}>
          {icon('zip')} {DONE.zip}
        </NbButton>
      </div>
      <div className={styles.actions}>
        <NbButton variant="ghost" type="button" onClick={onNew}>{DONE.newStart}</NbButton>
        <NbButton variant="ghost" href="/expense/receipts">{DONE.toList}</NbButton>
        <NbButton variant="ghost" href="/expense">{EXPENSE_SCREEN.dashboard}</NbButton>
      </div>
    </div>
  )
}
