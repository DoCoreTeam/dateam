'use client'

// 리뷰 모드 (spec 9.3 ReviewModal). 영수증 이미지를 옆에 두고 지출내역, 참석자, 국책 세 칸만 채워 나간다
// Esc 는 이미지부터 닫고, 이미지가 닫혀 있으면 리뷰를 끝낸다
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, Image as ImageIcon } from 'lucide-react'
import NbModal from '@/components/ui/nb/NbModal'
import NbButton from '@/components/ui/nb/NbButton'
import { isEnterKey } from '@/lib/ui/ime'
import type { ReceiptPatch, ReceiptRow } from '@/lib/expense/types'
import { EXPENSE_FIELD, EXPENSE_NO_NATIONAL_PROJECT } from '@/lib/terms/expense'
import { EXPENSE_EDIT, EXPENSE_LIST, EXPENSE_REVIEW } from '@/lib/terms/expense-list'
import { CardPill } from './CardPill'
import { wonText } from './format'
import styles from './review.module.css'

interface Props {
  rows: ReceiptRow[]
  onSave: (id: string, patch: ReceiptPatch) => Promise<void>
  onClose: () => void
}

interface Draft { expenseDetail: string; attendees: string; nationalProject: string }

function draftOf(r: ReceiptRow | undefined): Draft {
  return {
    expenseDetail: r?.expenseDetail ?? '',
    attendees: r?.attendees ?? '',
    nationalProject: r?.nationalProject || EXPENSE_NO_NATIONAL_PROJECT,
  }
}

export default function ReviewModal({ rows, onSave, onClose }: Props) {
  // 대상은 연 순간의 목록으로 고정한다, 저장해서 목록이 다시 그려져도 순서가 안 흔들리게
  const [targets] = useState(rows)
  const [index, setIndex] = useState(0)
  const [draft, setDraft] = useState<Draft>(() => draftOf(rows[0]))
  const [imageOpen, setImageOpen] = useState(true)
  const [zoom, setZoom] = useState(false)
  const [imageFailed, setImageFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const detailRef = useRef<HTMLInputElement>(null)

  const row = targets[index]
  const isLast = index === targets.length - 1

  useEffect(() => { detailRef.current?.focus() }, [index])

  function goTo(i: number) {
    setIndex(i)
    setDraft(draftOf(targets[i]))
    setImageOpen(true)
    setZoom(false)
    setImageFailed(false)
    setError(null)
  }

  async function saveAndNext() {
    if (!row || saving) return
    // 한글 조합 중인 마지막 글자를 확정한다
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    setSaving(true)
    setError(null)
    try {
      await onSave(row.id, {
        expenseDetail: draft.expenseDetail.trim(),
        attendees: draft.attendees.trim(),
        nationalProject: draft.nationalProject.trim() || EXPENSE_NO_NATIONAL_PROJECT,
      })
      if (isLast) onClose()
      else goTo(index + 1)
    } catch (e) {
      setError(e instanceof Error ? e.message : EXPENSE_LIST.saveFail)
    } finally {
      setSaving(false)
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (isEnterKey(e) && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void saveAndNext() }
  }

  if (!row) return null
  const name = row.renamedFilename || row.originalFilename || row.vendorName
  const showImage = imageOpen
  const progress = Math.round(((index + 1) / targets.length) * 100)

  return (
    <NbModal
      title={EXPENSE_REVIEW.title}
      ariaLabel={EXPENSE_REVIEW.title}
      maxWidth={showImage ? 1180 : 520}
      onClose={() => (imageOpen ? setImageOpen(false) : onClose())}
      headerExtra={
        <span className={styles.head}>
          <span className={styles.counter}>{index + 1} / {targets.length}</span>
          <span className={styles.vendor}>{row.vendorName}</span>
          <span className={styles.amount}>{wonText(row.totalAmount)}</span>
          <CardPill cardType={row.cardType} />
        </span>
      }
      footer={
        <div className={styles.foot}>
          <div className={styles.progress} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label={`${index + 1} / ${targets.length}`}>
            <div className={styles.progressFill} style={{ width: `${progress}%` }} />
          </div>
          <div className={styles.footRow}>
            <span className={styles.hint}>{EXPENSE_REVIEW.escHint}</span>
            <div className={styles.footButtons}>
              {index > 0 && (
                <NbButton variant="ghost" type="button" onClick={() => goTo(index - 1)} disabled={saving}>
                  <ChevronLeft size={14} /> {EXPENSE_REVIEW.prev}
                </NbButton>
              )}
              <NbButton type="button" onClick={() => void saveAndNext()} disabled={saving}>
                {saving ? EXPENSE_EDIT.saving : `${isLast ? EXPENSE_REVIEW.finish : EXPENSE_REVIEW.next} (${EXPENSE_REVIEW.shortcut})`}
              </NbButton>
            </div>
          </div>
        </div>
      }
    >
      <div className={showImage ? styles.bodyWithImage : styles.body} onKeyDown={onKeyDown}>
        {showImage && (
          <div className={styles.imagePane}>
            {!row.imageHash || !row.hasImage ? (
              <p className={styles.imageEmpty}>{EXPENSE_REVIEW.noImage}</p>
            ) : imageFailed ? (
              <p className={styles.imageEmpty} role="alert">{EXPENSE_REVIEW.imageError}</p>
            ) : (
              <button type="button" className={zoom ? styles.imageZoomed : styles.imageFit}
                onClick={() => setZoom((z) => !z)} title={zoom ? EXPENSE_REVIEW.imageFit : EXPENSE_REVIEW.imageZoom}>
                {/* 원본은 로그인한 사람만 받는 창구에서 오므로 next/image 최적화를 거치지 않는다 */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/expense/images/${encodeURIComponent(row.imageHash)}`} alt={EXPENSE_REVIEW.imageAlt(name)}
                  onError={() => setImageFailed(true)} />
              </button>
            )}
            <span className={styles.hint}>{zoom ? EXPENSE_REVIEW.imageFit : EXPENSE_REVIEW.imageZoom}</span>
          </div>
        )}
        <div className={styles.form}>
          <p className={styles.fileName}>{name}</p>
          {!showImage && (
            <NbButton variant="ghost" type="button" onClick={() => setImageOpen(true)}>
              <ImageIcon size={14} /> {EXPENSE_REVIEW.imageOpen}
            </NbButton>
          )}
          <label className={styles.field}>
            <span className="label">{EXPENSE_FIELD.expenseDetail}</span>
            <input ref={detailRef} className="input-field" value={draft.expenseDetail} placeholder={EXPENSE_EDIT.detailHint}
              onChange={(e) => setDraft((d) => ({ ...d, expenseDetail: e.target.value }))} />
            <span className={styles.hint}>{EXPENSE_REVIEW.detailTabHint}</span>
          </label>
          <label className={styles.field}>
            <span className="label">{EXPENSE_FIELD.attendees}</span>
            <input className="input-field" value={draft.attendees} placeholder={EXPENSE_EDIT.attendeesHint}
              onChange={(e) => setDraft((d) => ({ ...d, attendees: e.target.value }))} />
          </label>
          <label className={styles.field}>
            <span className="label">{EXPENSE_FIELD.nationalProject}</span>
            <input className="input-field" value={draft.nationalProject}
              onChange={(e) => setDraft((d) => ({ ...d, nationalProject: e.target.value }))} />
          </label>
          {error && <p className={styles.error} role="alert">{error}</p>}
        </div>
      </div>
    </NbModal>
  )
}
