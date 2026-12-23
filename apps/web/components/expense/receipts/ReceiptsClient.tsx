'use client'

// 영수증 목록 (spec 9.3). 내 영수증 전체를 한 번 받아 탭, 검색, 기간, 정렬, 쪽을 화면에서 적용한다(DARA 와 같다)
// 거르기 조건은 주소에 남는다(useListQuery), 새로고침하거나 링크를 나눠도 같은 목록이 보인다
import { useCallback, useMemo, useState } from 'react'
import useSWR from 'swr'
import { ClipboardCheck, FileArchive, FileSpreadsheet, RefreshCw, Trash2 } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import SegmentedTabs from '@/components/ui/SegmentedTabs'
import ListToolbar from '@/components/ui/list/ListToolbar'
import ListSurface from '@/components/ui/list/ListSurface'
import ListPager from '@/components/ui/list/ListPager'
import BulkResultPanel from '@/components/ui/list/BulkResultPanel'
import { useAskDialog } from '@/components/ui/useAskDialog'
import { useRowSelection } from '@/hooks/useRowSelection'
import { useListQuery } from '@/lib/ui/use-list-query'
import type { ListDefaults } from '@/lib/ui/list-query'
import { useBulkAction } from '@/lib/ui/use-bulk-action'
import { fetcher } from '@/lib/swr-config'
import type { ReceiptPatch, ReceiptRow } from '@/lib/expense/types'
import { EXPENSE_CARD_TYPES, EXPENSE_SCREEN } from '@/lib/terms/expense'
import { EXPENSE_LIST } from '@/lib/terms/expense-list'
import { RECEIPTS_URL, deleteReceipt, downloadSelected, downloadSettlement, patchReceipt } from './api'
import { asCardTab, asSortKey, countByTab, filterReceipts, hasCondition, pageSlice, sortReceipts, type CardTabId } from './receipt-filter'
import { receiptColumns } from './receipt-columns'
import ReceiptEditForm from './ReceiptEditForm'
import ReviewModal from './ReviewModal'
import PeriodFilter from './PeriodFilter'
import styles from './receipts.module.css'

const LIST_DEFAULTS: ListDefaults = {
  sort: { key: 'useDate', dir: 'desc' },
  view: 'table',
  size: 50,
  mode: 'pages',
  filterKeys: ['card', 'from', 'to'],
}

const getId = (r: ReceiptRow) => r.id

export default function ReceiptsClient() {
  const { query, set } = useListQuery(LIST_DEFAULTS, { persistKey: '/expense/receipts' })
  const { data, error, isLoading, mutate } = useSWR<{ items: ReceiptRow[] }>(RECEIPTS_URL, fetcher)
  const { ask, dialog } = useAskDialog()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [review, setReview] = useState<ReceiptRow[] | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [downloading, setDownloading] = useState(false)

  const all = useMemo(() => data?.items ?? [], [data])
  const filter = {
    tab: asCardTab(query.filters.card),
    q: query.q,
    from: query.filters.from ?? '',
    to: query.filters.to ?? '',
  }
  const counts = countByTab(all)
  const filtered = useMemo(
    () => sortReceipts(filterReceipts(all, filter), asSortKey(query.sort.key), query.sort.dir),
    // filter 는 아래 원시값으로만 정해진다
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, filter.tab, filter.q, filter.from, filter.to, query.sort.key, query.sort.dir],
  )
  const pageRows = pageSlice(filtered, query.page, query.size)
  const selection = useRowSelection(pageRows, getId)
  const selectedRows = pageRows.filter((r) => selection.isSelected(r.id))

  const byId = useMemo(() => new Map(all.map((r) => [r.id, r])), [all])
  const bulkDelete = useBulkAction({
    run: (id) => deleteReceipt(id, EXPENSE_LIST.bulkDeleteFail),
    labelOf: (id) => byId.get(id)?.vendorName ?? id,
    fallbackMessage: EXPENSE_LIST.bulkDeleteFail,
    onDone: () => { selection.clear(); void mutate() },
  })

  const saveRow = useCallback(async (id: string, patch: ReceiptPatch) => {
    const updated = await patchReceipt(id, patch, EXPENSE_LIST.saveFail)
    await mutate((cur) => cur && { items: cur.items.map((r) => (r.id === id ? { ...r, ...updated } : r)) }, { revalidate: false })
  }, [mutate])

  async function removeRow(row: ReceiptRow) {
    if (!await ask.confirm({ title: EXPENSE_LIST.deleteConfirm, body: `${row.vendorName}. ${EXPENSE_LIST.deleteBody}`, confirmLabel: EXPENSE_LIST.remove, danger: true })) return
    try {
      await deleteReceipt(row.id, EXPENSE_LIST.bulkDeleteFail)
      setEditingId(null)
      setStatus({ kind: 'ok', text: EXPENSE_LIST.deleted })
      await mutate()
    } catch (e) {
      setStatus({ kind: 'error', text: e instanceof Error ? e.message : EXPENSE_LIST.bulkDeleteFail })
    }
  }

  async function removeSelected() {
    const ids = selection.selectedIds
    if (ids.length === 0) return
    if (!await ask.confirm({ title: EXPENSE_LIST.bulkDeleteConfirm(ids.length), body: EXPENSE_LIST.deleteBody, confirmLabel: EXPENSE_LIST.remove, danger: true })) return
    await bulkDelete.start(ids)
  }

  async function runDownload(job: () => Promise<number>) {
    if (downloading) return
    setDownloading(true)
    setStatus(null)
    try {
      const missing = await job()
      if (missing > 0) setStatus({ kind: 'error', text: EXPENSE_LIST.missingImages(missing) })
    } catch (e) {
      setStatus({ kind: 'error', text: e instanceof Error ? e.message : EXPENSE_LIST.downloadFail })
    } finally { setDownloading(false) }
  }

  const columns = receiptColumns({
    onEdit: (r) => setEditingId((cur) => (cur === r.id ? null : r.id)),
    onDelete: (r) => void removeRow(r),
    onDownload: (r, kind) => void runDownload(() => downloadSettlement(r.settlementId, kind, EXPENSE_LIST.downloadFail)),
  })

  function selectTab(id: string) {
    selection.clear()
    setEditingId(null)
    set({ filters: { card: id === 'all' ? '' : id } })
  }

  const tabs: { id: CardTabId; label: string }[] = [
    { id: 'all', label: `${EXPENSE_LIST.tabAll} ${counts.all}` },
    { id: 'corp', label: `${EXPENSE_CARD_TYPES[0]} ${counts.corp}` },
    { id: 'pers', label: `${EXPENSE_CARD_TYPES[1]} ${counts.pers}` },
  ]

  return (
    <div className={styles.screen}>
      <div className={styles.tabRow}>
        <SegmentedTabs tabs={tabs} ariaLabel={EXPENSE_LIST.tabAll} activeId={filter.tab} onSelect={selectTab} />
      </div>

      <ListToolbar
        query={query}
        onChange={set}
        searchPlaceholder={EXPENSE_LIST.search}
        views={['table']}
        total={filtered.length}
        selection={{
          count: selection.count,
          onClear: selection.clear,
          actions: (
            <>
              <NbButton variant="secondary" type="button" onClick={() => setReview(selectedRows)} title={EXPENSE_LIST.reviewSelectedHint}>
                <ClipboardCheck size={15} /> {EXPENSE_LIST.reviewSelected}
              </NbButton>
              <NbButton variant="secondary" type="button" disabled={downloading}
                onClick={() => void runDownload(() => downloadSelected(selection.selectedIds, 'excel', EXPENSE_LIST.downloadFail))}>
                <FileSpreadsheet size={15} /> {EXPENSE_LIST.excelSelected}
              </NbButton>
              <NbButton variant="secondary" type="button" disabled={downloading}
                onClick={() => void runDownload(() => downloadSelected(selection.selectedIds, 'zip', EXPENSE_LIST.downloadFail))}>
                <FileArchive size={15} /> {EXPENSE_LIST.zipSelected}
              </NbButton>
              <NbButton variant="danger" type="button" disabled={bulkDelete.busy} onClick={() => void removeSelected()}>
                <Trash2 size={15} /> {bulkDelete.busy ? `${bulkDelete.progress.done}/${bulkDelete.progress.total}` : EXPENSE_LIST.deleteSelected}
              </NbButton>
            </>
          ),
        }}
        actions={
          <>
            <PeriodFilter
              from={filter.from}
              to={filter.to}
              onChange={(next) => set({ filters: next })}
            />
            {hasCondition(filter) && (
              <NbButton variant="ghost" type="button" onClick={() => set({ q: '', filters: { from: '', to: '' } })}>
                {EXPENSE_LIST.resetFilters}
              </NbButton>
            )}
            {filtered.length > 0 && (
              <NbButton variant="secondary" type="button" onClick={() => setReview(filtered)} title={EXPENSE_LIST.reviewHint}>
                <ClipboardCheck size={15} /> {EXPENSE_LIST.review}
              </NbButton>
            )}
            <NbButton variant="ghost" type="button" onClick={() => void mutate()} aria-label={EXPENSE_LIST.refresh} title={EXPENSE_LIST.refresh}>
              <RefreshCw size={15} />
            </NbButton>
          </>
        }
      />

      {status && (
        <p className={status.kind === 'error' ? styles.error : styles.status} role={status.kind === 'error' ? 'alert' : 'status'}>
          {status.text}
        </p>
      )}

      {bulkDelete.result && bulkDelete.result.failed.length > 0 && (
        <BulkResultPanel
          headline={EXPENSE_LIST.bulkDeleteDone(bulkDelete.result.ok)}
          failures={bulkDelete.result.failed}
          onClose={bulkDelete.clearResult}
        />
      )}

      <ListSurface
        rows={pageRows}
        columns={columns}
        query={query}
        rowKey={getId}
        onChange={set}
        loading={isLoading}
        error={error ? { message: `${EXPENSE_LIST.loadError} ${error instanceof Error ? error.message : ''}`.trim(), onRetry: () => void mutate() } : null}
        empty={
          all.length === 0
            ? { title: EXPENSE_LIST.emptyTitle, description: EXPENSE_LIST.emptyDesc, action: { label: EXPENSE_SCREEN.upload, href: '/expense/upload' } }
            : { title: EXPENSE_LIST.emptyFiltered }
        }
        onRowClick={(r) => setEditingId((cur) => (cur === r.id ? null : r.id))}
        renderExpanded={(r) => (r.id === editingId ? (
          <ReceiptEditForm
            key={r.id}
            row={r}
            onCancel={() => setEditingId(null)}
            onDelete={() => void removeRow(r)}
            onSave={async (patch) => {
              await saveRow(r.id, patch)
              setEditingId(null)
              setStatus({ kind: 'ok', text: EXPENSE_LIST.saved })
            }}
          />
        ) : null)}
        selection={{
          selected: new Set(selection.selectedIds),
          onToggle: selection.toggle,
          onToggleAll: selection.toggleAll,
          allSelected: selection.allSelected,
          someSelected: selection.someSelected,
          rowLabel: (r) => `${r.vendorName} 선택`,
        }}
      />

      {!error && filtered.length > 0 && <ListPager query={query} total={filtered.length} onChange={set} />}

      {review && review.length > 0 && (
        <ReviewModal
          rows={review}
          onSave={saveRow}
          onClose={() => { setReview(null); void mutate() }}
        />
      )}
      {dialog}
    </div>
  )
}
