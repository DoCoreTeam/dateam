'use client'

// 단계 표시줄: 업로드 > OCR 검토 > 완료. 처리 중에는 화면이 숨긴다(DARA 와 같다)
import { Check, ChevronRight } from 'lucide-react'
import { UPLOAD_STEPS } from '@/lib/terms/expense-upload'
import type { Step } from './useUploadFlow'
import styles from './upload.module.css'

const ORDER = ['upload', 'review', 'done'] as const

export default function StepIndicator({ step }: { step: Step }) {
  const current = ORDER.indexOf(step === 'processing' ? 'upload' : step)
  return (
    <nav className={styles.steps} aria-label={ORDER.map((s) => UPLOAD_STEPS[s]).join(' > ')}>
      {ORDER.map((s, i) => {
        const cls = [styles.step, i === current ? styles.stepCurrent : '', i < current ? styles.stepPast : ''].filter(Boolean).join(' ')
        return (
          <span key={s} className={cls} aria-current={i === current ? 'step' : undefined}>
            <span className={styles.stepNum}>{i < current ? <Check size={14} aria-hidden /> : i + 1}</span>
            {UPLOAD_STEPS[s]}
            {i < ORDER.length - 1 && <ChevronRight size={14} aria-hidden />}
          </span>
        )
      })}
    </nav>
  )
}
