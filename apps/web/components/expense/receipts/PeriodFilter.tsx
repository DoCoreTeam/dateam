'use client'

// 기간 거르기 (spec 9.3 「기간」). 사용일 날짜로 양끝을 포함해 거른다
import DateField from '@/components/ui/DateField'
import { EXPENSE_LIST } from '@/lib/terms/expense-list'
import styles from './receipts.module.css'

interface Props {
  from: string
  to: string
  onChange: (next: { from: string; to: string }) => void
}

export default function PeriodFilter({ from, to, onChange }: Props) {
  return (
    <span className={styles.period} role="group" aria-label={EXPENSE_LIST.period}>
      <DateField hideToday value={from} max={to || undefined} aria-label={EXPENSE_LIST.periodFrom}
        onValueChange={(v) => onChange({ from: v, to })} />
      <span className={styles.muted} aria-hidden>~</span>
      <DateField hideToday value={to} min={from || undefined} aria-label={EXPENSE_LIST.periodTo}
        onValueChange={(v) => onChange({ from, to: v })} />
    </span>
  )
}
