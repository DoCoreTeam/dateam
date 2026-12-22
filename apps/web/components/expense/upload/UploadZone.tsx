'use client'

// 영수증 놓는 자리. 여러 장을 받고, 같은 이름과 크기의 파일은 다시 넣지 않는다.
// 공용 FileDropZone 은 한 장짜리라 여러 장 목록과 빼기 단추를 그릴 자리가 없다.
// 받는 형식 거름은 화면 편의다. 서버 창구(/api/expense/scan)의 검사가 진짜 관문이다.

import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { FileUp, X } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import { UPLOAD_ZONE } from '@/lib/terms/expense-upload'
import { isEnterKey } from '@/lib/ui/ime'
import { ACCEPT_ATTR, mergeFiles, totalMegabytes } from './upload-logic'
import styles from './upload.module.css'

interface Props {
  files: File[]
  onChange: (files: File[]) => void
  disabled?: boolean
}

export default function UploadZone({ files, onChange, disabled = false }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [rejected, setRejected] = useState<string[]>([])

  const take = (list: FileList | null) => {
    if (!list || disabled) return
    const r = mergeFiles(files, Array.from(list))
    setRejected(r.rejected)
    onChange(r.files)
  }
  const pick = () => { if (!disabled) inputRef.current?.click() }
  const onKey = (e: KeyboardEvent) => {
    if (isEnterKey(e) || e.key === ' ') { e.preventDefault(); pick() }
  }
  const onDrop = (e: DragEvent) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files) }

  const cls = [styles.zone, over ? styles.zoneOver : '', disabled ? styles.zoneDisabled : ''].filter(Boolean).join(' ')
  return (
    <div>
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        className={cls}
        onClick={pick}
        onKeyDown={onKey}
        onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <FileUp size={22} aria-hidden />
        <span className={styles.zonePrompt}>{over ? UPLOAD_ZONE.over : UPLOAD_ZONE.prompt}</span>
        <span className={styles.faint}>{UPLOAD_ZONE.accepts}</span>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT_ATTR}
          style={{ display: 'none' }}
          disabled={disabled}
          onChange={(e) => { take(e.target.files); e.target.value = '' }}
        />
      </div>
      {rejected.map((r) => <p key={r} role="alert" className={styles.rejected}>{r}</p>)}
      {files.length > 0 && (
        <>
          <div className={styles.fileListHead}>
            <span className={styles.muted}>{UPLOAD_ZONE.selectedHead(files.length)}</span>
            <NbButton variant="ghost" onClick={pick} disabled={disabled}>{UPLOAD_ZONE.addMore}</NbButton>
          </div>
          <ul className={styles.fileList}>
            {files.map((f) => (
              <li key={`${f.name}::${f.size}`} className={styles.fileRow}>
                <span className={styles.fileName} title={f.name}>{f.name}</span>
                <span className={styles.faint}>{totalMegabytes([f])}MB</span>
                <button
                  type="button"
                  className={styles.iconBtn}
                  aria-label={UPLOAD_ZONE.removeFile(f.name)}
                  disabled={disabled}
                  onClick={() => onChange(files.filter((x) => x !== f))}
                >
                  <X size={14} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
