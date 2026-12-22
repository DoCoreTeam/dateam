'use client'

// 최근 정산 내역 (spec 9.1). 정산서는 DB 기준으로 다시 만들어 받는다
import { useState } from 'react'
import useSWR from 'swr'
import { FileArchive, FileSpreadsheet } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import ListSurface from '@/components/ui/list/ListSurface'
import type { ColumnDef } from '@/components/ui/list/types'
import { resolveListQuery } from '@/lib/ui/list-query'
import { fetcher } from '@/lib/swr-config'
import { kstDateKey } from '@/lib/datetime/kst'
import type { SettlementSummary } from '@/lib/expense/types'
import { EXPENSE_FIELD, EXPENSE_SCREEN } from '@/lib/terms/expense'
import { EXPENSE_DASHBOARD, EXPENSE_LIST } from '@/lib/terms/expense-list'
import { downloadSettlement } from '../receipts/api'
import { CardPill } from '../receipts/CardPill'
import { wonText } from '../receipts/format'
import styles from './dashboard.module.css'

export const RECENT_URL = '/api/expense/settlements?limit=10'

/** 정렬과 쪽이 없는 고정 목록이다, ListSurface 가 읽을 조건만 준다 */
const FIXED_QUERY = resolveListQuery({}, { sort: { key: 'createdAt', dir: 'desc' } })

export default function RecentSettlements() {
  const { data, error, isLoading, mutate } = useSWR<{ items: SettlementSummary[] }>(RECENT_URL, fetcher)
  const [failure, setFailure] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  async function download(s: SettlementSummary, kind: 'excel' | 'zip') {
    if (busyId) return
    setBusyId(s.id)
    setFailure(null)
    try {
      const missing = await downloadSettlement(s.id, kind, EXPENSE_LIST.downloadFail)
      if (missing > 0) setFailure(EXPENSE_LIST.missingImages(missing))
    } catch (e) {
      setFailure(e instanceof Error ? e.message : EXPENSE_LIST.downloadFail)
    } finally { setBusyId(null) }
  }

  const columns: ColumnDef<SettlementSummary>[] = [
    {
      key: 'detail', header: EXPENSE_DASHBOARD.detail, primary: true,
      cell: (s) => (
        <span className={styles.detail}>
          <span className={styles.detailMain}>
            <span className={styles.fileId}>#{s.fileId}</span>
            {s.expenseDetail || EXPENSE_DASHBOARD.noDetail}
          </span>
          <span className={styles.detailSub}>{[s.userName, s.attendees].filter(Boolean).join(' · ')}</span>
        </span>
      ),
    },
    { key: 'card', header: EXPENSE_FIELD.cardType, cell: (s) => <CardPill cardType={s.cardType} /> },
    {
      key: 'receipts', header: EXPENSE_DASHBOARD.receipts, align: 'right',
      cell: (s) => <span className={styles.num}>{s.totalReceipts}장 · {wonText(s.totalAmount)}</span>,
    },
    { key: 'createdAt', header: EXPENSE_FIELD.createdAt, hideOnCard: true, cell: (s) => <span className={styles.muted}>{kstDateKey(s.createdAt)}</span> },
    {
      key: 'redownload', header: EXPENSE_DASHBOARD.redownload, noLabel: true, align: 'right',
      cell: (s) => (
        <span className={styles.actions}>
          <NbButton variant="ghost" type="button" disabled={!s.fileId || busyId === s.id}
            onClick={() => void download(s, 'excel')} title={EXPENSE_DASHBOARD.excelAgain} aria-label={EXPENSE_DASHBOARD.excelAgain}>
            <FileSpreadsheet size={15} />
          </NbButton>
          <NbButton variant="ghost" type="button" disabled={!s.fileId || busyId === s.id}
            onClick={() => void download(s, 'zip')} title={EXPENSE_DASHBOARD.zipAgain} aria-label={EXPENSE_DASHBOARD.zipAgain}>
            <FileArchive size={15} />
          </NbButton>
        </span>
      ),
    },
  ]

  return (
    <section className={styles.recent} aria-label={EXPENSE_DASHBOARD.recentSection}>
      <div className={styles.recentHead}>
        <h2 className={styles.sectionTitle}>{EXPENSE_DASHBOARD.recentSection}</h2>
        <NbButton variant="ghost" href="/expense/receipts">{EXPENSE_DASHBOARD.seeAll}</NbButton>
      </div>
      {failure && <p className={styles.error} role="alert">{failure}</p>}
      <ListSurface
        rows={data?.items ?? []}
        columns={columns}
        query={FIXED_QUERY}
        rowKey={(s) => s.id}
        loading={isLoading}
        error={error ? { message: EXPENSE_DASHBOARD.listError, code: error instanceof Error ? error.message : undefined, onRetry: () => void mutate() } : null}
        empty={{ title: EXPENSE_DASHBOARD.emptyTitle, description: EXPENSE_DASHBOARD.emptyDesc, action: { label: EXPENSE_SCREEN.upload, href: '/expense/upload' } }}
      />
    </section>
  )
}
