'use client'

// 오른쪽 아래에 4초 뜨는 알림. DARA 와 같은 세 색(성공, 오류, 안내)을 토큰으로 그린다.
// 이 화면은 단계가 넘어가도 주소가 안 바뀌어 QueryToast(주소 신호)를 쓸 수 없다.

import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, AlertCircle, Info } from 'lucide-react'
import styles from './upload.module.css'

export type ToastKind = 'success' | 'error' | 'info'
interface ToastState { kind: ToastKind; message: string; id: number }

const TOAST_MS = 4000

export function useUploadToast(): { show: (kind: ToastKind, message: string) => void; toast: React.ReactNode } {
  const [state, setState] = useState<ToastState | null>(null)
  const seq = useRef(0)

  const show = useCallback((kind: ToastKind, message: string) => {
    seq.current += 1
    setState({ kind, message, id: seq.current })
  }, [])

  useEffect(() => {
    if (!state) return
    const t = setTimeout(() => setState(null), TOAST_MS)
    return () => clearTimeout(t)
  }, [state])

  const cls = state?.kind === 'success' ? styles.toastSuccess : state?.kind === 'error' ? styles.toastError : styles.toastInfo
  const Icon = state?.kind === 'success' ? CheckCircle2 : state?.kind === 'error' ? AlertCircle : Info
  const toast = state ? (
    <div key={state.id} role={state.kind === 'error' ? 'alert' : 'status'} aria-live="polite" className={`${styles.toast} ${cls}`}>
      <Icon size={16} aria-hidden />
      <span>{state.message}</span>
    </div>
  ) : null

  return { show, toast }
}
