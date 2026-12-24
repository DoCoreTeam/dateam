'use client'

// 영수증 목록 (spec 9.3). 내 영수증 전체를 한 번 받아 탭, 검색, 기간, 정렬, 쪽을 화면에서 적용한다(DARA 와 같다)
// 거르기 조건은 주소에 남는다(useListQuery), 새로고침하거나 링크를 나눠도 같은 목록이 보인다
import { useCallback, useMemo, useState } from 'react'
import { EXPORT_DENIED } from '@/lib/terms/access'
import useSWR from 'swr'
import { ClipboardCheck, FileArchive, FilePlus2, FileSpreadsheet, RefreshCw, Trash2 } from 'lucide-react'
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
import type { ReceiptPatch, ReceiptRow, SettlementCreateResult } from '@/lib/expense/types'
import { MAX_RECEIPTS_PER_SETTLEMENT } from '@/lib/expense/service-shape'
import { EXPENSE_CARD_TYPES, EXPENSE_SCREEN } from '@/lib/terms/expense'
import { EXPENSE_LIST } from '@/lib/terms/expense-list'
import { errorText, loadErrorView } from '../fetch-error'

import { RECEIPTS_URL, createSettlementFromSaved, deleteReceipt, downloadSelected, downloadSettlement, patchReceipt } from './api'
import {
  asCardTab, asSettleTab, asSortKey, countByTab, countBySettle, filterReceipts, hasCondition, pageSlice, settleBlock, sortReceipts, sumAmount,
  type CardTabId, type SettleBlock, type SettleTabId,
} from './receipt-filter'
import { wonText } from './format'
import { receiptColumns } from './receipt-columns'
import ReceiptEditForm from './ReceiptEditForm'
import ReviewModal from './ReviewModal'
import PeriodFilter from './PeriodFilter'
import styles from './receipts.module.css'

/** 목록 불러오기 실패 판의 글. 서버 문장은 예전처럼 머리 문장 뒤에 잇고, 연결 실패는 용어집 문구만 */
function listLoadError(e: unknown): { message: string } {
  const view = loadErrorView(e, EXPENSE_LIST.loadError)
  return { message: view.code ? `${view.message} ${view.code}` : view.message }
}

const LIST_DEFAULTS: ListDefaults = {
  sort: { key: 'useDate', dir: 'desc' },
  view: 'table',
  size: 50,
  mode: 'pages',
  filterKeys: ['card', 'settle', 'from', 'to'],
}

const getId = (r: ReceiptRow) => r.id

/** 「선택 정산서 만들기」가 꺼진 이유를 단추 title 로 */
function settleBlockTitle(b: SettleBlock | null): string {
  if (!b) return EXPENSE_LIST.settleSelectedHint
  if (b.kind === 'readOnly') return EXPENSE_LIST.readOnlyNote
  if (b.kind === 'tooMany') return EXPENSE_LIST.tooManyToDownload(b.max)
  if (b.kind === 'settled') return EXPENSE_LIST.settleBlockedSettled(b.count)
  if (b.kind === 'missingExpense') return EXPENSE_LIST.settleBlockedMissing(b.count)
  return EXPENSE_LIST.settleSelectedHint
}

interface ReceiptsClientProps {
  /** 서버 컴포넌트가 canWrite('/expense') 로 읽어 넘긴다. 화면은 단추만 끄고, 막는 것은 창구다 */
  canWrite: boolean
  /** 서버 컴포넌트가 canExport('/expense') 로 읽어 넘긴다. 없으면 받기 단추를 끈다 */
  canExport: boolean
}

export default function ReceiptsClient({ canWrite, canExport }: ReceiptsClientProps) {
  const { query, set } = useListQuery(LIST_DEFAULTS, { persistKey: '/expense/receipts' })
  const { data, error, isLoading, mutate } = useSWR<{ items: ReceiptRow[] }>(RECEIPTS_URL, fetcher)
  const { ask, dialog } = useAskDialog()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [review, setReview] = useState<ReceiptRow[] | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [settling, setSettling] = useState(false)
  // 방금 만든 정산서, 알림 줄에 받기 단추를 단다
  const [made, setMade] = useState<SettlementCreateResult | null>(null)
  // 「거른 결과 모두 고르기」를 누른 조건. 쪽 단위 선택을 넘어 거른 결과 전체를 고른다
  const [wholeKey, setWholeKey] = useState<string | null>(null)

  const all = useMemo(() => data?.items ?? [], [data])
  const filter = {
    tab: asCardTab(query.filters.card),
    settle: asSettleTab(query.filters.settle),
    q: query.q,
    from: query.filters.from ?? '',
    to: query.filters.to ?? '',
  }
  const counts = countByTab(all)
  const settleCounts = countBySettle(all)
  const filtered = useMemo(
    () => sortReceipts(filterReceipts(all, filter), asSortKey(query.sort.key), query.sort.dir),
    // filter 는 아래 원시값으로만 정해진다
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, filter.tab, filter.settle, filter.q, filter.from, filter.to, query.sort.key, query.sort.dir],
  )
  const pageRows = pageSlice(filtered, query.page, query.size)
  const selection = useRowSelection(pageRows, getId)
  const selectedRows = pageRows.filter((r) => selection.isSelected(r.id))
  const filterKey = `${filter.tab}|${filter.settle}|${filter.q}|${filter.from}|${filter.to}`
  // 쪽의 줄을 하나라도 풀면 전체 고르기도 풀린다
  const isWhole = wholeKey === filterKey && selection.allSelected
  const chosenRows = isWhole ? filtered : selectedRows
  const chosenIds = chosenRows.map(getId)
  const settleBlocked = settleBlock(chosenRows, canWrite, MAX_RECEIPTS_PER_SETTLEMENT)
  const canOfferWhole = selection.allSelected && !isWhole && filtered.length > pageRows.length

  function clearSelection() {
    setWholeKey(null)
    selection.clear()
  }
  function changeQuery(patch: Parameters<typeof set>[0]) {
    setWholeKey(null)
    set(patch)
  }

  const byId = useMemo(() => new Map(all.map((r) => [r.id, r])), [all])
  const bulkDelete = useBulkAction({
    run: (id) => deleteReceipt(id, EXPENSE_LIST.bulkDeleteFail),
    labelOf: (id) => byId.get(id)?.vendorName ?? id,
    fallbackMessage: EXPENSE_LIST.bulkDeleteFail,
    onDone: () => { clearSelection(); void mutate() },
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
      say({ kind: 'ok', text: EXPENSE_LIST.deleted })
      await mutate()
    } catch (e) {
      const text = errorText(e, EXPENSE_LIST.bulkDeleteFail)
      if (text) say({ kind: 'error', text })
    }
  }

  // 선택 삭제가 다 되면 한 건 삭제와 같은 알림 줄에 건수를 말한다. 실패가 있으면 아래 결과 판이 맡는다
  const bulkDone = bulkDelete.result && bulkDelete.result.failed.length === 0 ? bulkDelete.result.ok : null
  const shownStatus = status ?? (bulkDone !== null ? { kind: 'ok' as const, text: EXPENSE_LIST.bulkDeleteDone(bulkDone) } : null)
  // 다른 알림이 나오면 지난 선택 삭제 알림은 걷는다 (실패 결과 판은 사용자가 닫을 때까지 둔다)
  function say(next: typeof status) {
    setStatus(next)
    setMade(null)
    if (bulkDone !== null) bulkDelete.clearResult()
  }

  async function removeSelected() {
    if (!canWrite) return
    const ids = chosenIds
    if (ids.length === 0) return
    if (!await ask.confirm({ title: EXPENSE_LIST.bulkDeleteConfirm(ids.length), body: EXPENSE_LIST.deleteBody, confirmLabel: EXPENSE_LIST.remove, danger: true })) return
    say(null)
    await bulkDelete.start(ids)
  }

  async function settleChosen() {
    if (settleBlocked || settling) return
    const ids = chosenIds
    const won = wonText(sumAmount(chosenRows))
    if (!await ask.confirm({ title: EXPENSE_LIST.settleConfirm(ids.length), body: EXPENSE_LIST.settleConfirmBody(won), confirmLabel: EXPENSE_LIST.settleRun })) return
    setSettling(true)
    say(null)
    try {
      const result = await createSettlementFromSaved(ids, EXPENSE_LIST.settleFail)
      clearSelection()
      await mutate()
      setStatus({ kind: 'ok', text: EXPENSE_LIST.settleDone(result.receiptCount, wonText(result.totalAmount)) })
      setMade(result)
    } catch (e) {
      const text = errorText(e, EXPENSE_LIST.settleFail)
      if (text) say({ kind: 'error', text })
      // 그사이 다른 곳에서 붙었을 수 있다 (409), 목록을 새로 읽는다
      void mutate()
    } finally { setSettling(false) }
  }

  function downloadChosen(format: 'excel' | 'zip') {
    // 창구(readExportInput)가 한 번에 받는 상한과 같은 값이다. 넘으면 보내기 전에 이유를 보인다
    if (chosenIds.length > MAX_RECEIPTS_PER_SETTLEMENT) {
      say({ kind: 'error', text: EXPENSE_LIST.tooManyToDownload(MAX_RECEIPTS_PER_SETTLEMENT) })
      return
    }
    void runDownload(() => downloadSelected(chosenIds, format, EXPENSE_LIST.downloadFail))
  }

  async function runDownload(job: () => Promise<number>) {
    if (downloading) return
    setDownloading(true)
    say(null)
    try {
      const missing = await job()
      if (missing > 0) say({ kind: 'error', text: EXPENSE_LIST.missingImages(missing) })
    } catch (e) {
      const text = errorText(e, EXPENSE_LIST.downloadFail)
      if (text) say({ kind: 'error', text })
    } finally { setDownloading(false) }
  }

  const toggleEditing = (r: ReceiptRow) => {
    if (canWrite) setEditingId((cur) => (cur === r.id ? null : r.id))
  }
  const readOnlyTitle = canWrite ? undefined : EXPENSE_LIST.readOnlyNote
  const exportTitle = canExport ? undefined : EXPORT_DENIED

  const columns = receiptColumns({
    canWrite,
    canExport,
    onEdit: toggleEditing,
    onDelete: (r) => void removeRow(r),
    onDownload: (r, kind) => {
      const id = r.settlementId
      if (id) void runDownload(() => downloadSettlement(id, kind, EXPENSE_LIST.downloadFail))
    },
  })

  function selectSettle(id: string) {
    clearSelection()
    setEditingId(null)
    set({ filters: { settle: id === 'all' ? '' : id } })
  }

  function selectTab(id: string) {
    clearSelection()
    setEditingId(null)
    set({ filters: { card: id === 'all' ? '' : id } })
  }

  const tabs: { id: CardTabId; label: string }[] = [
    { id: 'all', label: `${EXPENSE_LIST.tabAll} ${counts.all}` },
    { id: 'corp', label: `${EXPENSE_CARD_TYPES[0]} ${counts.corp}` },
    { id: 'pers', label: `${EXPENSE_CARD_TYPES[1]} ${counts.pers}` },
  ]
  const settleTabs: { id: SettleTabId; label: string }[] = [
    { id: 'all', label: `${EXPENSE_LIST.settleAll} ${settleCounts.all}` },
    { id: 'made', label: `${EXPENSE_LIST.settleMade} ${settleCounts.made}` },
    { id: 'unmade', label: `${EXPENSE_LIST.settleUnmade} ${settleCounts.unmade}` },
  ]

  return (
    <div className={styles.screen}>
      <div className={styles.tabRow}>
        <SegmentedTabs tabs={tabs} ariaLabel={EXPENSE_LIST.tabAll} activeId={filter.tab} onSelect={selectTab} />
        <SegmentedTabs tabs={settleTabs} ariaLabel={EXPENSE_LIST.settleTabs} activeId={filter.settle} onSelect={selectSettle} />
      </div>

      <ListToolbar
        query={query}
        onChange={changeQuery}
        searchPlaceholder={EXPENSE_LIST.search}
        views={['table']}
        total={filtered.length}
        selection={{
          count: isWhole ? filtered.length : selection.count,
          onClear: clearSelection,
          actions: (
            <>
              {canOfferWhole && (
                <NbButton variant="ghost" type="button" onClick={() => setWholeKey(filterKey)}>
                  {EXPENSE_LIST.selectAllFiltered(filtered.length)}
                </NbButton>
              )}
              <NbButton variant="secondary" type="button" disabled={settling || settleBlocked !== null} title={settleBlockTitle(settleBlocked)}
                onClick={() => void settleChosen()}>
                <FilePlus2 size={15} /> {settling ? EXPENSE_LIST.settleRunning : EXPENSE_LIST.settleSelected}
              </NbButton>
              <NbButton variant="secondary" type="button" disabled={!canWrite} onClick={() => setReview(chosenRows)} title={readOnlyTitle ?? EXPENSE_LIST.reviewSelectedHint}>
                <ClipboardCheck size={15} /> {EXPENSE_LIST.reviewSelected}
              </NbButton>
              <NbButton variant="secondary" type="button" disabled={downloading || !canExport} title={exportTitle}
                onClick={() => downloadChosen('excel')}>
                <FileSpreadsheet size={15} /> {EXPENSE_LIST.excelSelected}
              </NbButton>
              <NbButton variant="secondary" type="button" disabled={downloading || !canExport} title={exportTitle}
                onClick={() => downloadChosen('zip')}>
                <FileArchive size={15} /> {EXPENSE_LIST.zipSelected}
              </NbButton>
              <NbButton variant="danger" type="button" disabled={bulkDelete.busy || !canWrite} title={readOnlyTitle} onClick={() => void removeSelected()}>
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
              <NbButton variant="secondary" type="button" disabled={!canWrite} onClick={() => setReview(filtered)} title={readOnlyTitle ?? EXPENSE_LIST.reviewHint}>
                <ClipboardCheck size={15} /> {EXPENSE_LIST.review}
              </NbButton>
            )}
            <NbButton variant="ghost" type="button" onClick={() => void mutate()} aria-label={EXPENSE_LIST.refresh} title={EXPENSE_LIST.refresh}>
              <RefreshCw size={15} />
            </NbButton>
          </>
        }
      />

      {!canWrite && <p className={styles.muted} role="note">{EXPENSE_LIST.readOnlyNote}</p>}

      {shownStatus && (
        <p className={shownStatus.kind === 'error' ? styles.error : styles.status} role={shownStatus.kind === 'error' ? 'alert' : 'status'}>
          {shownStatus.text}
        </p>
      )}

      {made && (
        <div className={styles.madeActions}>
          <NbButton variant="secondary" type="button" disabled={downloading || !canExport} title={exportTitle}
            onClick={() => void runDownload(() => downloadSettlement(made.settlementId, 'excel', EXPENSE_LIST.downloadFail))}>
            <FileSpreadsheet size={15} /> {EXPENSE_LIST.excel}
          </NbButton>
          <NbButton variant="secondary" type="button" disabled={downloading || !canExport} title={exportTitle}
            onClick={() => void runDownload(() => downloadSettlement(made.settlementId, 'zip', EXPENSE_LIST.downloadFail))}>
            <FileArchive size={15} /> {EXPENSE_LIST.zip}
          </NbButton>
        </div>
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
        onChange={changeQuery}
        loading={isLoading}
        error={error ? { ...listLoadError(error), onRetry: () => void mutate() } : null}
        empty={
          all.length === 0
            ? { title: EXPENSE_LIST.emptyTitle, description: EXPENSE_LIST.emptyDesc, action: canWrite ? { label: EXPENSE_SCREEN.upload, href: '/expense/upload' } : undefined }
            : { title: EXPENSE_LIST.emptyFiltered }
        }
        onRowClick={toggleEditing}
        renderExpanded={(r) => (r.id === editingId ? (
          <ReceiptEditForm
            key={r.id}
            row={r}
            onCancel={() => setEditingId(null)}
            onDelete={() => void removeRow(r)}
            onSave={async (patch) => {
              await saveRow(r.id, patch)
              setEditingId(null)
              say({ kind: 'ok', text: EXPENSE_LIST.saved })
            }}
          />
        ) : null)}
        selection={{
          selected: new Set(selection.selectedIds),
          onToggle: (id) => { setWholeKey(null); selection.toggle(id) },
          onToggleAll: () => { setWholeKey(null); selection.toggleAll() },
          allSelected: selection.allSelected,
          someSelected: selection.someSelected,
          rowLabel: (r) => `${r.vendorName} 선택`,
        }}
      />

      {!error && filtered.length > 0 && <ListPager query={query} total={filtered.length} onChange={changeQuery} />}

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
