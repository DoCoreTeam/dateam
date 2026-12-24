'use client'

// OCR 검토 표 (spec 9.2). 표는 ListSurface 가 그리고, 정렬은 이 검토에서만 쓰므로 주소가 아니라 화면 상태에 둔다
// 행을 누르면 그 아래에 편집 칸이 펼쳐진다. 봉사료 칸은 봉사료가 있는 줄이 하나라도 있을 때만 보인다
// 열린 줄과 정렬은 검토 단계(ReviewStep)가 들고 있다. 판독 직후와 「다음 빈 줄 작성」이 같은 순서로 줄을 고르게 하려고
import { useEffect, useMemo, useState } from 'react'
import { Loader2, RotateCw } from 'lucide-react'
import ListSurface from '@/components/ui/list/ListSurface'
import type { ColumnDef } from '@/components/ui/list/types'
import type { ListQuery } from '@/lib/ui/list-query'
import NbButton from '@/components/ui/nb/NbButton'
import { useAskDialog } from '@/components/ui/useAskDialog'
import { EXPENSE_FIELD } from '@/lib/terms/expense'
import { REVIEW, REVIEW_TABLE, RESCAN, wonText } from '@/lib/terms/expense-upload'
import {
  computeTotals, dateWithDay, hasServiceCharge, imageUrl, isPdfName, markEdited, money, needsRescanConfirm, nextIncompleteId,
  prefetchPlan, reviewRows, supplyOf, type ScanItem,
} from './upload-logic'
import { CardPill } from '../receipts/CardPill'
import ScanRowEditor from './ScanRowEditor'
import { prefetchPreviews } from './preview-cache'
import { PREVIEW_CACHE_MAX } from './preview-store'
import styles from './upload.module.css'

interface Props {
  items: ScanItem[]
  onChange: (next: ScanItem[]) => void
  onOpenImage: (item: ScanItem) => void
  /** 원본 보기가 열려 있는지. 열려 있으면 편집 칸의 Esc 는 원본 보기만 닫는다 */
  imageOpen: boolean
  /** 줄마다 다시 읽기 (useUploadFlow 의 rescan) */
  rescan: RescanControl
  /** 표 정렬. 다음 빈 줄도 이 순서로 고른다 */
  query: ListQuery
  onQueryChange: (patch: Partial<ListQuery>) => void
  /** 편집이 열린 줄 */
  editing: string | null
  onEdit: (clientId: string | null) => void
}

export interface RescanControl {
  canRun: (clientId: string) => boolean
  running: ReadonlySet<string>
  errors: Readonly<Record<string, string>>
  run: (clientId: string) => Promise<void>
}

/** 다시 읽기 칸. 진행 중이면 돌고, 실패하면 그 줄에 사유를 남긴다. 원래 파일이 없으면 꺼지고 이유를 title 로 */
function RescanCell({ item, rescan, onRun }: { item: ScanItem; rescan: RescanControl; onRun: () => void }) {
  const running = rescan.running.has(item.clientId)
  const available = rescan.canRun(item.clientId)
  const error = rescan.errors[item.clientId]
  return (
    <span className={styles.nameCell}>
      <NbButton
        variant="ghost"
        type="button"
        disabled={running || !available}
        title={available ? RESCAN.hint : RESCAN.noSource}
        aria-label={RESCAN.label(item.vendorName || item.filename)}
        onClick={(e) => { e.stopPropagation(); onRun() }}
      >
        {running ? <Loader2 size={14} className={styles.spin} aria-hidden /> : <RotateCw size={14} aria-hidden />}
        {' '}{running ? RESCAN.running : RESCAN.run}
      </NbButton>
      {error && !running && <span className={styles.rowError} role="alert" title={error}>{error}</span>}
    </span>
  )
}

/** 미리 받는 원본 수. 보관 상한에서 화면에 걸리는 몫(열린 줄과 원본 창)을 남긴다 */
const PREFETCH_LIMIT = PREVIEW_CACHE_MAX - 4

export const REVIEW_BASE_QUERY: ListQuery = { q: '', sort: { key: 'useDate', dir: 'asc' }, filters: {}, view: 'table', size: 100, mode: 'pages', page: 1 }
const rowKey = (r: ScanItem) => r.clientId

// 썸네일은 파일명이 아니라 실제로 저장된 형식으로 고른다. 큰 PDF 는 브라우저에서 JPEG 로 바뀌어 올라가
// 파일명은 .pdf 여도 그림이 나온다. 그래서 먼저 그림으로 그려 보고, 그림이 아닐 때(이미지 창구가 PDF 를 줄 때)만 PDF 표지로 바꾼다
function Thumb({ item, onOpen }: { item: ScanItem; onOpen: () => void }) {
  const [notImage, setNotImage] = useState(false)
  const src = imageUrl(item.imageHash)
  if (!src || (notImage && !isPdfName(item.filename))) return <span className={`${styles.thumb} ${styles.thumbEmpty}`} title={REVIEW.noImage} aria-label={REVIEW.noImage}>-</span>
  return (
    <button type="button" className={styles.thumb} aria-label={REVIEW_TABLE.thumbOpen(item.filename)} title={REVIEW_TABLE.thumbOpen(item.filename)}
      onClick={(e) => { e.stopPropagation(); onOpen() }}>
      {notImage
        ? <span className={styles.faint}>{REVIEW.pdfThumb}</span>
        // 작은 미리보기라 next/image 최적화 대상이 아니다(로그인한 사람만 받는 창구)
        // eslint-disable-next-line @next/next/no-img-element
        : <img src={src} alt="" loading="lazy" onError={() => setNotImage(true)} />}
    </button>
  )
}

function buildColumns(showService: boolean, onOpenImage: (r: ScanItem) => void, rescanCell: (r: ScanItem) => React.ReactNode): ColumnDef<ScanItem>[] {
  const amount = (n: number) => <span className={styles.num}>{money(n)}</span>
  const cols: ColumnDef<ScanItem>[] = [
    { key: 'image', header: EXPENSE_FIELD.image, noLabel: true, cell: (r) => <Thumb item={r} onOpen={() => onOpenImage(r)} /> },
    { key: 'filename', header: EXPENSE_FIELD.filename, cell: (r) => <span className={`${styles.nameText} ${styles.muted}`} title={r.filename}>{r.filename}</span> },
    { key: 'cardType', header: EXPENSE_FIELD.cardType, cell: (r) => <CardPill cardType={r.cardType} /> },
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
          {!r.expenseDetail?.trim() && r.selected && <span className="status-pill status-pill-warn">{REVIEW_TABLE.expenseMissing}</span>}
          {r.expenseDetail?.trim() && <span className={`status-pill status-pill-ok ${styles.detailPill}`} title={r.expenseDetail}>{r.expenseDetail}</span>}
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
  cols.push({ key: 'rescan', header: RESCAN.run, noLabel: true, cell: rescanCell })
  return cols
}

export default function ScanReviewTable({ items, onChange, onOpenImage, imageOpen, rescan, query, onQueryChange, editing, onEdit }: Props) {
  const { ask, dialog } = useAskDialog()
  const setEditing = onEdit

  const ok = useMemo(() => items.filter((r) => !r.error), [items])
  const rows = useMemo(() => reviewRows(items, query.sort.key, query.sort.dir), [items, query.sort.key, query.sort.dir])

  // 「저장하고 다음」이 갈 빈 줄들의 원본을 순서대로 둘씩 미리 받아 두어, 빨리 넘겨도 미리보기가 바로 보이게 한다
  // 보관 상한 안에서만 받고(화면에 걸린 몫을 남김), 열린 줄이나 빈 줄이 바뀌면 남은 순서를 다시 짠다
  const plan = prefetchPlan(rows, editing, PREFETCH_LIMIT)
  const planKey = plan.map((p) => `${p.hash}\u0000${p.filename}`).join('\u0001')
  useEffect(() => {
    if (!planKey) return
    const list = planKey.split('\u0001').map((s) => { const [hash, filename] = s.split('\u0000'); return { hash, filename } })
    return prefetchPreviews(list)
  }, [planKey])
  const showService = hasServiceCharge(items)
  const totals = computeTotals(items)
  const columns = buildColumns(showService, onOpenImage, (r) => <RescanCell item={r} rescan={rescan} onRun={() => void runRescan(r)} />)

  const selected = new Set(ok.filter((r) => r.selected).map(rowKey))
  const allSelected = ok.length > 0 && selected.size === ok.length

  const toggle = (id: string) => onChange(items.map((r) => (r.clientId === id && !r.error ? { ...r, selected: !r.selected } : r)))
  const toggleAll = () => onChange(items.map((r) => (r.error ? r : { ...r, selected: !allSelected })))

  /** 고친 판독 칸이 있거나 편집 칸이 열려 있으면 덮기 전에 묻는다. 편집 칸은 닫아 옛 값으로 다시 저장되지 않게 한다 */
  async function runRescan(r: ScanItem) {
    const editorOpen = editing === r.clientId
    if (needsRescanConfirm(r, editorOpen)) {
      const ok = await ask.confirm({
        title: RESCAN.confirmTitle,
        body: RESCAN.confirmBody(r.vendorName || r.filename),
        confirmLabel: RESCAN.confirm,
      })
      if (!ok) return
    }
    if (editorOpen) setEditing(null)
    await rescan.run(r.clientId)
  }

  function saveRow(saved: ScanItem) {
    const before = items.find((r) => r.clientId === saved.clientId)
    const next = before ? markEdited(before, saved) : saved
    const nextItems = items.map((r) => (r.clientId === next.clientId ? next : r))
    onChange(nextItems)
    // 다음은 바로 아래 줄이 아니라 지출내역이 빈 다음 줄이다. 고친 날짜로 순서가 바뀔 수 있어 저장한 값으로 다시 줄 세운다
    const nextRows = reviewRows(nextItems, query.sort.key, query.sort.dir)
    const followingId = nextIncompleteId(nextRows, next.clientId)
    const following = followingId ? nextRows.find((r) => r.clientId === followingId) ?? null : null
    // 다음 빈 줄을 연다. 원본 창이 먼저 뜨는 것은 여는 쪽(ReviewStep openRow)이 맡는다
    setEditing(following?.clientId ?? null)
  }

  function toggleRow(r: ScanItem) {
    if (editing === r.clientId) { setEditing(null); return }
    // 다시 읽는 동안 편집 칸을 열면 끝난 뒤 옛 값으로 저장된다
    if (rescan.running.has(r.clientId)) return
    // 직접 눌러 열 때도 작성 흐름과 같이 원본 창이 먼저 뜬다 (ReviewStep openRow)
    setEditing(r.clientId)
  }

  return (
    <div>
      <ListSurface
        rows={rows}
        columns={columns}
        query={query}
        rowKey={rowKey}
        onChange={onQueryChange}
        empty={{ title: REVIEW.emptyTitle, description: REVIEW.emptyDesc }}
        onRowClick={toggleRow}
        renderExpanded={(r) => (r.clientId === editing ? (
          <ScanRowEditor
            key={r.clientId}
            item={r}
            position={rows.findIndex((x) => x.clientId === r.clientId) + 1}
            count={rows.length}
            hasNext={nextIncompleteId(rows, r.clientId) !== null}
            onSave={saveRow}
            onCancel={() => setEditing(null)}
            imageOpen={imageOpen}
            onOpenImage={() => onOpenImage(r)}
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
      {dialog}
    </div>
  )
}
