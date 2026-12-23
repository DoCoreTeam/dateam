'use client'

// 영수증 원본 보기. 이미지는 /api/expense/images/{hash} 를 그대로 src 로 쓴다(내 것만 나온다)
// 형식은 파일명이 아니라 창구가 준 내용으로 고른다. 먼저 그림으로 그려 보고,
// 그림이 아니고 파일명이 PDF 면(4MB 이하 PDF 는 그대로 올라간다) 문서 틀로 띄운다
// 큰 PDF 는 JPEG 로 바뀌어 올라가 파일명이 .pdf 여도 그림으로 나온다
import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import NbModal from '@/components/ui/nb/NbModal'
import NbButton from '@/components/ui/nb/NbButton'
import { LIGHTBOX } from '@/lib/terms/expense-upload'
import { imageUrl, isPdfName } from './upload-logic'
import styles from './upload.module.css'

interface Props {
  hash: string
  filename: string
  onClose: () => void
}

export default function ReceiptLightbox({ hash, filename, onClose }: Props) {
  const [view, setView] = useState<'image' | 'pdf' | 'failed'>('image')
  const src = imageUrl(hash)
  if (!src) return null
  const failed = view === 'failed'
  const pdf = view === 'pdf'
  const onImageError = () => setView(isPdfName(filename) ? 'pdf' : 'failed')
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
      <div className={styles.lightboxBody}>
        <p className={styles.muted}>{filename}</p>
        {failed && <p role="alert" className={styles.rejected}>{LIGHTBOX.failed}</p>}
        {!failed && pdf && <iframe className={styles.lightboxPdf} src={src} title={filename} />}
        {!failed && !pdf && (
          // 원본 해상도를 그대로 보여야 해서 next/image 의 최적화를 거치지 않는다
          // eslint-disable-next-line @next/next/no-img-element
          <img className={styles.lightboxImg} src={src} alt={filename} onError={onImageError} />
        )}
      </div>
    </NbModal>
  )
}
