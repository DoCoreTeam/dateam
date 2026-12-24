'use client'

// 정산 현황 카드 (spec 9.1). 법인과 개인은 영수증의 카드 구분으로 세고, 이번 달은 KST 사용일 기준이다
import Link from 'next/link'
import useSWR from 'swr'
import ErrorState from '@/components/ui/ErrorState'
import { SkelCard } from '@/components/ui/LoadingSkeleton'
import { fetcher } from '@/lib/swr-config'
import { fmtNumOr } from '@/lib/ui/number-format'
import type { ExpenseStats } from '@/lib/expense/types'
import { EXPENSE_DASHBOARD } from '@/lib/terms/expense-list'
import { wonText } from '../receipts/format'
import styles from './dashboard.module.css'
import { loadErrorView } from '../fetch-error'

export const STATS_URL = '/api/expense/stats'

interface Card { key: string; label: string; count: number; amount: number; lead?: boolean; href?: string; linkLabel?: string }

/** 정산서 미생성 영수증 목록 (목록 화면의 정산서 거르기 settle=unmade) */
export const UNSETTLED_HREF = '/expense/receipts?settle=unmade'

function cardsOf(s: ExpenseStats): Card[] {
  return [
    { key: 'month', label: EXPENSE_DASHBOARD.monthCount, count: s.monthCount, amount: s.monthAmount, lead: true },
    { key: 'total', label: EXPENSE_DASHBOARD.total, count: s.totalCount, amount: s.totalAmount },
    { key: 'corp', label: EXPENSE_DASHBOARD.corp, count: s.corpCount, amount: s.corpAmount },
    { key: 'pers', label: EXPENSE_DASHBOARD.pers, count: s.persCount, amount: s.persAmount },
    { key: 'unsettled', label: EXPENSE_DASHBOARD.unsettled, count: s.unsettledCount ?? 0, amount: s.unsettledAmount ?? 0, href: UNSETTLED_HREF, linkLabel: EXPENSE_DASHBOARD.unsettledLink },
  ]
}

export default function StatCards() {
  const { data, error, isLoading, mutate } = useSWR<ExpenseStats>(STATS_URL, fetcher)

  if (error) {
    const view = loadErrorView(error, EXPENSE_DASHBOARD.statsError)
    return <ErrorState message={view.message} code={view.code} onRetry={() => void mutate()} />
  }
  if (isLoading || !data) {
    return (
      <div className={styles.stats} aria-busy="true">
        {[0, 1, 2, 3, 4].map((i) => <SkelCard key={i} lines={2} />)}
      </div>
    )
  }
  return (
    <section className={styles.stats} aria-label={EXPENSE_DASHBOARD.monthSection}>
      {cardsOf(data).map((c) => {
        const body = (
          <>
            <span className={styles.statLabel}>{c.label}</span>
            <strong className={styles.statCount}>{fmtNumOr(c.count, '0')}건</strong>
            <span className={styles.statAmount}>{wonText(c.amount)}</span>
          </>
        )
        if (c.href) {
          return (
            <Link key={c.key} href={c.href} className={`${styles.stat} ${styles.statLink}`} aria-label={c.linkLabel} title={c.linkLabel}>
              {body}
            </Link>
          )
        }
        return <article key={c.key} className={c.lead ? `${styles.stat} ${styles.lead}` : styles.stat}>{body}</article>
      })}
    </section>
  )
}
