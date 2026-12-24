'use client'

// 영수증 원본 보기 (줄이 열리면 먼저 크게 뜬다, v0.11.118 의 흐름)
// 원본은 preview-cache 가 받아 둔 것을 쓴다(미리 받기가 끝났으면 바로 보인다). 형식은 창구가 준 내용으로 고른다
// 초점은 창 안에 둔다: 열리면 원본(닫기 단추 구실)에 초점, Tab 은 창 안에서만 돈다. aria-modal 인데 초점이 뒤 칸에 남아
// 입력과 Cmd+Enter 가 창 뒤로 갔었다. 원본을 누르거나 Esc 나 Cmd/Ctrl+Enter 를 누르면 닫기만 한다(저장하지 않는다)
import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import NbModal from '@/components/ui/nb/NbModal'
import NbButton from '@/components/ui/nb/NbButton'
import { LIGHTBOX, PREVIEW } from '@/lib/terms/expense-upload'
import { imageUrl } from './upload-logic'
import { acquirePreview, type PreviewEntry } from './preview-cache'
import styles from './upload.module.css'

interface Props {
  hash: string
  filename: string
  onClose: () => void
}

type Loaded = { status: 'loading' } | { status: 'ready'; entry: PreviewEntry } | { status: 'failed' }

const FOCUSABLE = 'button, [href], iframe, input, select, textarea, [tabindex]:not([tabindex="-1"])'

/** Tab 을 창 안에서만 돌린다 */
function trapTab(e: KeyboardEvent, root: HTMLElement | null): void {
  if (e.key !== 'Tab' || !root) return
  const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hasAttribute('disabled'))
  if (items.length === 0) return
  const first = items[0]
  const last = items[items.length - 1]
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
}

export default function ReceiptLightbox({ hash, filename, onClose }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const wrapRef = useRef<HTMLDivElement>(null)
  const src = imageUrl(hash)

  useEffect(() => {
    let alive = true
    const { promise, release } = acquirePreview(hash, filename)
    void promise.then((entry) => { if (alive) setLoaded(entry ? { status: 'ready', entry } : { status: 'failed' }) })
    return () => { alive = false; release() }
  }, [hash, filename])

  // 열리자마자, 그리고 그림에서 문서 틀로 바뀌어 닫기 자리가 바뀔 때 초점을 창 안의 닫기 자리로 (뒤 입력 칸에 남지 않게)
  const closeSpot = loaded.status === 'ready' ? loaded.entry.kind : loaded.status
  useEffect(() => {
    wrapRef.current?.querySelector<HTMLElement>('[data-viewer-close]')?.focus({ preventScroll: true })
  }, [closeSpot])

  // 창이 떠 있는 동안 문서 전체의 키를 먼저 본다 (초점이 창의 닫기 X 나 바닥 단추에 있어도 같게)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // Cmd/Ctrl + Enter 는 닫기만 한다, 아무것도 쓰지 않은 줄이 저장되고 넘어가지 않게
      if (e.key === 'Enter' && !e.isComposing && (e.metaKey || e.ctrlKey)) {
        e.preventDefault(); e.stopPropagation(); onClose(); return
      }
      trapTab(e, wrapRef.current?.closest<HTMLElement>('[role="dialog"]') ?? wrapRef.current)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  if (!src) return null
  const entry = loaded.status === 'ready' ? loaded.entry : null
  return (
    <NbModal
      title={LIGHTBOX.title}
      onClose={onClose}
      maxWidth={960}
      footer={
        <NbButton variant="ghost" href={src} target="_blank">
          <ExternalLink size={14} aria-hidden /> {LIGHTBOX.openNew}
        </NbButton>
      }
    >
      <div ref={wrapRef} className={styles.lightboxBody}>
        <p className={styles.muted}>{filename}</p>
        <p className={styles.faint}>{LIGHTBOX.closeHint}</p>
        {loaded.status === 'failed' && <p role="alert" className={styles.rejected}>{LIGHTBOX.failed}</p>}
        {entry?.kind === 'pdf' && <iframe className={styles.lightboxPdf} src={entry.url} title={filename} />}
        {entry?.kind === 'pdf' || loaded.status === 'failed'
          ? <NbButton data-viewer-close variant="secondary" type="button" onClick={onClose}>{LIGHTBOX.close}</NbButton>
          : (
            // 원본 어디를 눌러도 닫힌다. 이 단추가 창이 열릴 때 초점을 받는다
            <button data-viewer-close type="button" className={styles.lightboxClose} aria-label={LIGHTBOX.closeImage(filename)} onClick={onClose}>
              {entry
                // 이 탭이 받아 둔 blob 주소라 next/image 최적화 대상이 아니다
                // eslint-disable-next-line @next/next/no-img-element
                ? <img className={styles.lightboxImg} src={entry.url} alt={filename} onError={() => setLoaded({ status: 'failed' })} />
                : <span className={`skel ${styles.previewLoading} ${styles.lightboxLoading}`} role="status"><span className={styles.faint}>{PREVIEW.loading}</span></span>}
            </button>
          )}
      </div>
    </NbModal>
  )
}
