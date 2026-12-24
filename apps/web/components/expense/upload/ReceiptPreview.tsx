'use client'

// 줄 편집 안에 함께 보이는 영수증 원본 (비모달). 작성하는 동안 원본을 보며 쓰게 하고, 창이 편집 칸을 덮지 않는다
// 원본은 preview-cache 가 한 번 받아 들고 있다 (다음 빈 줄은 미리 받아 둔다). 받는 동안은 골격과 글로 알린다
// 그림을 누르거나 「크게 보기」를 누르면 기존 원본 창이 열린다
import { useEffect, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import { LIGHTBOX, PREVIEW, REVIEW } from '@/lib/terms/expense-upload'
import { acquirePreview, type PreviewEntry } from './preview-cache'
import styles from './upload.module.css'

interface Props {
  hash: string | null
  filename: string
  onOpen: () => void
}

type Loaded = { status: 'loading' } | { status: 'ready'; entry: PreviewEntry } | { status: 'failed' }

export default function ReceiptPreview({ hash, filename, onOpen }: Props) {
  // 부르는 쪽이 원본마다 key 를 바꿔 다시 그리므로 처음 상태는 늘 받는 중이다
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  // 그림은 받은 뒤에도 그려질 때까지 골격을 둔다
  const [drawn, setDrawn] = useState(false)

  useEffect(() => {
    if (!hash) return
    let alive = true
    // 화면에 걸린 동안 참조를 잡아 넘칠 때도 이 주소를 놓지 않게 한다
    const { promise, release } = acquirePreview(hash, filename)
    void promise.then((entry) => {
      if (alive) setLoaded(entry ? { status: 'ready', entry } : { status: 'failed' })
    })
    return () => { alive = false; release() }
  }, [hash, filename])

  if (!hash) {
    return (
      <figure className={styles.preview} aria-label={PREVIEW.label(filename)}>
        <p className={`${styles.previewEmpty} ${styles.faint}`}>{REVIEW.noImage}</p>
      </figure>
    )
  }
  if (loaded.status === 'failed') {
    return (
      <figure className={styles.preview} aria-label={PREVIEW.label(filename)}>
        <p className={`${styles.previewEmpty} ${styles.faint}`} role="alert">{LIGHTBOX.failed}</p>
      </figure>
    )
  }

  const entry = loaded.status === 'ready' ? loaded.entry : null
  const waiting = !entry || (entry.kind === 'image' && !drawn)
  return (
    <figure className={styles.preview} aria-label={PREVIEW.label(filename)} aria-busy={waiting}>
      {waiting && (
        <div className={`skel ${styles.previewLoading}`} role="status">
          <span className={styles.faint}>{PREVIEW.loading}</span>
        </div>
      )}
      {entry?.kind === 'pdf' && <iframe className={styles.previewPdf} src={entry.url} title={PREVIEW.label(filename)} />}
      {entry?.kind === 'image' && (
        <button
          type="button"
          className={`${styles.previewImgBtn}${drawn ? '' : ` ${styles.previewHidden}`}`}
          aria-label={PREVIEW.enlargeLabel(filename)}
          onClick={onOpen}
        >
          {/* 이 탭이 받아 둔 blob 주소라 next/image 최적화 대상이 아니다 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className={styles.previewImg}
            src={entry.url}
            alt={PREVIEW.label(filename)}
            onLoad={() => setDrawn(true)}
            onError={() => setLoaded({ status: 'failed' })}
          />
        </button>
      )}
      <figcaption className={styles.previewFoot}>
        <NbButton variant="ghost" type="button" aria-label={PREVIEW.enlargeLabel(filename)} onClick={onOpen}>
          <Maximize2 size={14} aria-hidden /> {PREVIEW.enlarge}
        </NbButton>
      </figcaption>
    </figure>
  )
}
