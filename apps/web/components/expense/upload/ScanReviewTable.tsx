'use client'

// OCR 검토 표 (spec 9.2). 표는 ListSurface 가 그리고, 정렬은 이 검토에서만 쓰므로 주소가 아니라 화면 상태에 둔다
// 행을 누르면 그 아래에 편집 칸이 펼쳐진다. 봉사료 칸은 봉사료가 있는 줄이 하나라도 있을 때만 보인다
import { useMemo, useState } from 'react'
import ListSurface from '@/components/ui/list/ListSurface'
import type { ColumnDef } from '@/components/ui/list/types'
import type { ListQuery } from '@/lib/ui/list-query'
import { EXPENSE_FIELD } from '@/lib/terms/expense'
import { REVIEW, REVIEW_TABLE, wonText } from '@/lib/terms/expense-upload'
import { computeTotals, dateWithDay, hasServiceCharge, imageUrl, isPdfName, money, sortItems, supplyOf, type ScanItem } from './upload-logic'
import ScanRowEditor from './ScanRowEditor'
import styles from './upload.module.css'

interface Props {
  items: ScanItem[]
  onChange: (next: ScanItem[]) => void
  onOpenImage: (item: ScanItem) => void
}

const BASE_QUERY: ListQuery = { q: '', sort: { key: 'useDate', dir: 'asc' }, filters: {}, view: 'table', size: 100, mode: 'pages', page: 1 }
const rowKey = (r: ScanItem) => r.filename

function Thumb({ item, onOpen }: { item: ScanItem; onOpen: () => void }) {
  const src = imageUrl(item.imageHash)
  if (!src) return <span className={`${styles.thumb} ${styles.thumbEmpty}`} title={REVIEW.noImage} aria-label={REVIEW.noImage}>-</span>
  return (
    <button type="button" className={styles.thumb} aria-label={REVIEW_TABLE.thumbOpen(item.filename)}
      onClick={(e) => { e.stopPropagation(); onOpen() }}>
      {isPdfName(item.filename)
        ? <span className={styles.faint}>{REVIEW.pdfThumb}</span>
        // 작은 미리보기라 next/image 최적화 대상이 아니다(로그인한 사람만 받는 창구)
        // eslint-disable-next-line @next/next/no-img-element
        : <img src={src} alt="" loading="lazy" />}
    </button>
  )
}

function buildColumns(showService: boolean, onOpenImage: (r: ScanItem) => void): ColumnDef<ScanItem>[] {
  const amount = (n: number) => <span className={styles.num}>{money(n)}</span>
  const cols: ColumnDef<ScanItem>[] = [
    { key: 'image', header: EXPENSE_FIELD.image, noLabel: true, cell: (r) => <Thumb item={r} onOpen={() => onOpenImage(r)} /> },
    { key: 'cardType', header: REVIEW.colCard, cell: (r) => <span className={styles.muted}>{r.cardType}</span> },
    {
      key: 'useDate', header: REVIEW.colDate, sortable: true,
      cell: (r) => { const d = dateWithDay(r.useDate); return <span className={`${styles.num}${d.weekend ? ` ${styles.weekend}` : ''}`}>{d.text}</span> },
    },
    {
      key: 'vendorName', header: EXPENSE_FIELD.vendorName, primary: true, sortable: true,
      cell: (r) => (
        <span className={`${styles.nameCell}${r.selected ? '' : ` ${styles.dim}`}`}>
          <span className={styles.nameText} title={r.vendorName}>{r.vendorName}</span>
          {r.duplicateOf && <span className="status-pill status-pill-warn" title={r.duplicateOf}>{REVIEW.badgeDup}</span>}
          {r.expenseDetail?.trim()
            ? <span className="status-pill status-pill-ok" title={r.expenseDetail}>{REVIEW.badgeFilled}</span>
            : r.selected && <span className={styles.faint}>{REVIEW_TABLE.expenseMissing}</span>}
        </span>
      ),
    },
    { key: 'totalAmount', header: EXPENSE_FIELD.totalAmount, align: 'right', cell: (r) => amount(r.totalAmount) },
    {
      key: 'vat', header: EXPENSE_FIELD.vat, align: 'right',
      cell: (r) => (
        <span className={styles.nameCell}>
          {r.vatCalculated && <span className="status-pill status-pill-info" title={REVIEW.badgeEstimatedHint}>{REVIEW.badgeEstimated}</span>}
          {amount(r.vat)}
        </span>
      ),
    },
  ]
  if (showService) cols.push({ key: 'serviceCharge', header: EXPENSE_FIELD.serviceCharge, align: 'right', cell: (r) => amount(r.serviceCharge) })
  cols.push({ key: 'supply', header: EXPENSE_FIELD.supplyAmount, align: 'right', sortable: true, cell: (r) => amount(supplyOf(r)) })
  return cols
}

export default function ScanReviewTable({ items, onChange, onOpenImage }: Props) {
  const [query, setQuery] = useState<ListQuery>(BASE_QUERY)
  const [editing, setEditing] = useState<string | null>(null)

  const ok = useMemo(() => items.filter((r) => !r.error), [items])
  const rows = useMemo(() => sortItems(ok, query.sort.key, query.sort.dir), [ok, query.sort.key, query.sort.dir])
  const showService = hasServiceCharge(items)
  const totals = computeTotals(items)
  const columns = buildColumns(showService, onOpenImage)

  const selected = new Set(ok.filter((r) => r.selected).map(rowKey))
  const allSelected = ok.length > 0 && selected.size === ok.length

  const toggle = (name: string) => onChange(items.map((r) => (r.filename === name && !r.error ? { ...r, selected: !r.selected } : r)))
  const toggleAll = () => onChange(items.map((r) => (r.error ? r : { ...r, selected: !allSelected })))

  function saveRow(next: ScanItem) {
    onChange(items.map((r) => (r.filename === next.filename ? next : r)))
    const i = rows.findIndex((r) => r.filename === next.filename)
    setEditing(i >= 0 && i < rows.length - 1 ? rows[i + 1].filename : null)
  }

  return (
    <div>
      <ListSurface
        rows={rows}
        columns={columns}
        query={query}
        rowKey={rowKey}
        onChange={(patch) => setQuery((q) => ({ ...q, ...patch }))}
        empty={{ title: REVIEW.emptyTitle, description: REVIEW.emptyDesc }}
        onRowClick={(r) => setEditing((cur) => (cur === r.filename ? null : r.filename))}
        renderExpanded={(r) => (r.filename === editing ? (
          <ScanRowEditor
            key={r.filename}
            item={r}
            position={rows.findIndex((x) => x.filename === r.filename) + 1}
            count={rows.length}
            onSave={saveRow}
            onCancel={() => setEditing(null)}
          />
        ) : null)}
        selection={{
          selected,
          onToggle: toggle,
          onToggleAll: toggleAll,
          allSelected,
          someSelected: selected.size > 0 && !allSelected,
          rowLabel: (r) => REVIEW.rowSelect(r.vendorName || r.filename),
        }}
      />
      {rows.length > 0 && (
        <div className={styles.totalRow} aria-label={REVIEW_TABLE.tableLabel}>
          <span className={styles.totalLabel}>{REVIEW.totalRow(totals.count)}</span>
          <span>{EXPENSE_FIELD.totalAmount} {wonText(money(totals.total))}</span>
          <span>{EXPENSE_FIELD.vat} {wonText(money(totals.vat))}</span>
          {showService && <span>{EXPENSE_FIELD.serviceCharge} {wonText(money(totals.service))}</span>}
          <span>{EXPENSE_FIELD.supplyAmount} {wonText(money(totals.supply))}</span>
        </div>
      )}
    </div>
  )
}
