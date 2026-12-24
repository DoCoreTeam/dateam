'use client'

// 리뷰 모드 (spec 9.3 ReviewModal). 영수증 원본을 옆에 두고 지출내역, 참석자, 국책 세 칸만 채워 나간다
// 닫기 단추와 바깥 누르기는 리뷰를 끝내고, Esc 는 원본이 열려 있으면 원본부터 닫는다 (DARA ReviewModal 과 같은 동작)
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, Image as ImageIcon, X } from 'lucide-react'
import NbModal from '@/components/ui/nb/NbModal'
import NbButton from '@/components/ui/nb/NbButton'
import { isEnterKey } from '@/lib/ui/ime'
import type { ReceiptPatch, ReceiptRow } from '@/lib/expense/types'
import { EXPENSE_FIELD, EXPENSE_NO_NATIONAL_PROJECT } from '@/lib/terms/expense'
import { EXPENSE_EDIT, EXPENSE_LIST, EXPENSE_REVIEW } from '@/lib/terms/expense-list'
import { CardPill } from './CardPill'
import { wonText } from './format'
import styles from './review.module.css'
import { errorText } from '../fetch-error'

interface Props {
  rows: ReceiptRow[]
  onSave: (id: string, patch: ReceiptPatch) => Promise<void>
  onClose: () => void
}

interface Draft { expenseDetail: string; attendees: string; nationalProject: string }

type Original =
  | { status: 'none' }
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; url: string; isPdf: boolean }

function draftOf(r: ReceiptRow | undefined): Draft {
  return {
    expenseDetail: r?.expenseDetail ?? '',
    attendees: r?.attendees ?? '',
    nationalProject: r?.nationalProject || EXPENSE_NO_NATIONAL_PROJECT,
  }
}

function imageUrl(hash: string): string {
  return `/api/expense/images/${encodeURIComponent(hash)}`
}

// 원본은 창구에서 받아 blob 주소로 띄운다
// 창구 응답은 sandbox 머리를 달고 있어 PDF 를 그 주소 그대로 iframe 에 넣으면 안 그려진다
function useOriginal(hash: string | null): Original {
  const [state, setState] = useState<Original>({ status: hash ? 'loading' : 'none' })
  useEffect(() => {
    if (!hash) { setState({ status: 'none' }); return }
    const ctrl = new AbortController()
    let url: string | null = null
    setState({ status: 'loading' })
    fetch(imageUrl(hash), { signal: ctrl.signal, credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const mime = (res.headers.get('content-type') ?? '').toLowerCase()
        url = URL.createObjectURL(await res.blob())
        setState({ status: 'ready', url, isPdf: mime.startsWith('application/pdf') })
      })
      .catch(() => { if (!ctrl.signal.aborted) setState({ status: 'error' }) })
    return () => { ctrl.abort(); if (url) URL.revokeObjectURL(url) }
  }, [hash])
  return state
}

interface PaneProps {
  hash: string | null
  name: string
  zoom: boolean
  onZoom: () => void
  onClose: () => void
}

function OriginalPane({ hash, name, zoom, onZoom, onClose }: PaneProps) {
  const original = useOriginal(hash)
  const zoomLabel = zoom ? EXPENSE_REVIEW.imageFit : EXPENSE_REVIEW.imageZoom
  const canZoom = original.status === 'ready' && !original.isPdf
  return (
    <div className={styles.imagePane}>
      <div className={styles.imageBar}>
        <span className={styles.hint}>{canZoom ? zoomLabel : ''}</span>
        <NbButton variant="ghost" type="button" onClick={onClose} title={EXPENSE_REVIEW.imageClose}>
          <X size={14} /> {EXPENSE_REVIEW.imageClose}
        </NbButton>
      </div>
      {original.status === 'none' && <p className={styles.imageEmpty}>{EXPENSE_REVIEW.noImage}</p>}
      {original.status === 'loading' && <p className={styles.imageEmpty} role="status">{EXPENSE_REVIEW.imageLoading}</p>}
      {original.status === 'error' && hash && (
        <div className={styles.imageEmpty} role="alert">
          <p className={styles.imageMessage}>{EXPENSE_REVIEW.imageError}</p>
          {/* 같은 출처 창구라 download 로 받는다, 새 창은 창구의 sandbox 머리 때문에 PDF 를 못 그린다 */}
          <a className="btn-ghost nb-btn" href={imageUrl(hash)} download={name}>{EXPENSE_REVIEW.imageDownload}</a>
        </div>
      )}
      {original.status === 'ready' && original.isPdf && (
        <iframe className={styles.pdf} src={original.url} title={EXPENSE_REVIEW.pdfTitle(name)} />
      )}
      {canZoom && (
        <button type="button" className={zoom ? styles.imageZoomed : styles.imageFit}
          onClick={onZoom} title={zoomLabel} aria-label={zoomLabel}>
          {/* 원본은 로그인한 사람만 받는 창구에서 오므로 next/image 최적화를 거치지 않는다 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={original.url} alt={EXPENSE_REVIEW.imageAlt(name)} />
        </button>
      )}
    </div>
  )
}

export default function ReviewModal({ rows, onSave, onClose }: Props) {
  // 대상은 연 순간의 목록으로 고정한다, 저장해서 목록이 다시 그려져도 순서가 안 흔들리게
  const [targets] = useState(rows)
  const [index, setIndex] = useState(0)
  const [draft, setDraft] = useState<Draft>(() => draftOf(rows[0]))
  const [imageOpen, setImageOpen] = useState(true)
  const [zoom, setZoom] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const detailRef = useRef<HTMLInputElement>(null)
  // 단축키와 한글 조합 확정이 렌더보다 먼저 올 수 있어 최신 값을 ref 로도 든다
  const draftRef = useRef(draft)
  const imageOpenRef = useRef(imageOpen)
  const saveRef = useRef<() => Promise<void>>(async () => {})

  const row = targets[index]
  const isLast = index === targets.length - 1

  useEffect(() => { detailRef.current?.focus() }, [index])
  useEffect(() => { imageOpenRef.current = imageOpen }, [imageOpen])

  function setField(key: keyof Draft, value: string) {
    const next = { ...draftRef.current, [key]: value }
    draftRef.current = next
    setDraft(next)
  }

  function goTo(i: number) {
    const next = draftOf(targets[i])
    draftRef.current = next
    setIndex(i)
    setDraft(next)
    setImageOpen(true)
    setZoom(false)
    setError(null)
  }

  function closeImage() {
    setImageOpen(false)
    setZoom(false)
    detailRef.current?.focus()
  }

  async function saveAndNext() {
    if (!row || saving) return
    // 한글 조합 중인 마지막 글자를 지금 영수증에 확정하고 한 박자 기다린다
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const d = draftRef.current
    setSaving(true)
    setError(null)
    try {
      await onSave(row.id, {
        expenseDetail: d.expenseDetail.trim(),
        attendees: d.attendees.trim(),
        nationalProject: d.nationalProject.trim() || EXPENSE_NO_NATIONAL_PROJECT,
      })
      if (isLast) onClose()
      else goTo(index + 1)
    } catch (e) {
      setError(errorText(e, EXPENSE_LIST.saveFail))
    } finally {
      setSaving(false)
    }
  }
  useEffect(() => { saveRef.current = saveAndNext })

  // 창 어디에 포커스가 있어도 단축키가 듣는다
  // 붙잡기 단계에서 먼저 받아, 원본이 열려 있을 때의 Esc 가 공용 모달의 닫기로 넘어가지 않게 한다
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const enter = isEnterKey({ key: e.key, keyCode: e.keyCode, nativeEvent: { isComposing: e.isComposing } })
      if (enter && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        void saveRef.current()
      } else if (e.key === 'Escape' && imageOpenRef.current) {
        e.preventDefault()
        e.stopPropagation()
        setImageOpen(false)
        setZoom(false)
        detailRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  if (!row) return null
  const name = row.renamedFilename || row.originalFilename || row.vendorName
  const hash = row.imageHash && row.hasImage ? row.imageHash : null
  const progress = Math.round(((index + 1) / targets.length) * 100)

  return (
    <NbModal
      title={EXPENSE_REVIEW.title}
      ariaLabel={EXPENSE_REVIEW.title}
      maxWidth={imageOpen ? 1180 : 520}
      onClose={onClose}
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
            <span className={styles.hint}>{imageOpen ? EXPENSE_REVIEW.escCloseImage : EXPENSE_REVIEW.escEndReview}</span>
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
      <div className={imageOpen ? styles.bodyWithImage : styles.body}>
        {imageOpen && (
          <OriginalPane key={row.id} hash={hash} name={name} zoom={zoom}
            onZoom={() => setZoom((z) => !z)} onClose={closeImage} />
        )}
        <div className={styles.form}>
          <p className={styles.fileName}>{name}</p>
          {!imageOpen && (
            <NbButton variant="ghost" type="button" onClick={() => setImageOpen(true)}>
              <ImageIcon size={14} /> {EXPENSE_REVIEW.imageOpen}
            </NbButton>
          )}
          <label className={styles.field}>
            <span className="label">{EXPENSE_FIELD.expenseDetail}</span>
            <input ref={detailRef} className="input-field" value={draft.expenseDetail} placeholder={EXPENSE_EDIT.detailHint}
              onChange={(e) => setField('expenseDetail', e.target.value)} />
            <span className={styles.hint}>{EXPENSE_REVIEW.detailTabHint}</span>
          </label>
          <label className={styles.field}>
            <span className="label">{EXPENSE_FIELD.attendees}</span>
            <input className="input-field" value={draft.attendees} placeholder={EXPENSE_EDIT.attendeesHint}
              onChange={(e) => setField('attendees', e.target.value)} />
          </label>
          <label className={styles.field}>
            <span className="label">{EXPENSE_FIELD.nationalProject}</span>
            <input className="input-field" value={draft.nationalProject}
              onChange={(e) => setField('nationalProject', e.target.value)} />
          </label>
          {error && <p className={styles.error} role="alert">{error}</p>}
        </div>
      </div>
    </NbModal>
  )
}
