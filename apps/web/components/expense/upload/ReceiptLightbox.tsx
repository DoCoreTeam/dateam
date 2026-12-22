'use client'

// 영수증 원본 보기. 이미지는 /api/expense/images/{hash} 를 그대로 src 로 쓴다(내 것만 나온다)
// PDF 는 이미지로 그릴 수 없어 문서 틀로 띄운다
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
  const [failed, setFailed] = useState(false)
  const src = imageUrl(hash)
  if (!src) return null
  const pdf = isPdfName(filename)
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
          <img className={styles.lightboxImg} src={src} alt={filename} onError={() => setFailed(true)} />
        )}
      </div>
    </NbModal>
  )
}
