'use client'

// 영수증 목록의 칸 정의 (spec 9.3 표). 표는 ListSurface 가 그린다
import { FileSpreadsheet, FileArchive, Pencil, Trash2 } from 'lucide-react'
import { EXPORT_DENIED } from '@/lib/terms/access'
import NbButton from '@/components/ui/nb/NbButton'
import RowActions from '@/components/ui/list/RowActions'
import type { ColumnDef } from '@/components/ui/list/types'
import type { ReceiptRow } from '@/lib/expense/types'
import { EXPENSE_FIELD } from '@/lib/terms/expense'
import { EXPENSE_LIST } from '@/lib/terms/expense-list'
import { CardPill } from './CardPill'
import { isUnsettled } from './receipt-filter'
import { formatUseDate, wonText } from './format'
import styles from './receipts.module.css'

export interface ReceiptRowHandlers {
  onEdit: (row: ReceiptRow) => void
  onDelete: (row: ReceiptRow) => void
  onDownload: (row: ReceiptRow, kind: 'excel' | 'zip') => void
  /** 쓰기 권한. 없으면 수정 삭제 단추를 끄고 이유를 단다, 창구도 따로 막는다 */
  canWrite: boolean
  /** 내보내기 권한. 없으면 엑셀 ZIP 단추를 끄고 이유를 단다, 창구도 따로 막는다 */
  canExport: boolean
}

/** 받기 단추가 꺼진 이유. 권한이 먼저고, 정산서가 없는 줄은 그다음이다 */
function downloadTitle(r: ReceiptRow, h: ReceiptRowHandlers): string | undefined {
  if (!h.canExport) return EXPORT_DENIED
  return r.settlementId ? undefined : EXPENSE_LIST.noSettlement
}

export function receiptColumns(h: ReceiptRowHandlers): ColumnDef<ReceiptRow>[] {
  return [
    {
      key: 'vendorName', header: EXPENSE_FIELD.vendorName, primary: true, sortable: true,
      cell: (r) => (
        <span className={styles.vendor}>
          {r.vendorName}
          {isUnsettled(r) && <> <span className="status-pill status-pill-warn">{EXPENSE_LIST.unsettledPill}</span></>}
        </span>
      ),
    },
    {
      key: 'totalAmount', header: EXPENSE_FIELD.totalAmount, sortable: true, align: 'right',
      cell: (r) => <span className={styles.num}>{wonText(r.totalAmount)}</span>,
    },
    {
      key: 'useDate', header: EXPENSE_FIELD.useDate, sortable: true,
      cell: (r) => <span className={styles.muted}>{formatUseDate(r.useDate)}</span>,
    },
    {
      key: 'userName', header: EXPENSE_FIELD.userName, sortable: true, hideOnCard: true,
      cell: (r) => <span className={styles.muted}>{r.userName}</span>,
    },
    {
      key: 'cardType', header: EXPENSE_FIELD.cardType,
      cell: (r) => <CardPill cardType={r.cardType} />,
    },
    {
      key: 'filename', header: EXPENSE_FIELD.filename, hideOnCard: true,
      cell: (r) => <span className={styles.fileName}>{r.renamedFilename || r.originalFilename}</span>,
    },
    {
      key: 'actions', header: '', noLabel: true, align: 'right',
      cell: (r) => (
        <RowActions inline={1} subject={r.vendorName}>
          <NbButton variant="ghost" type="button" disabled={!h.canWrite} title={h.canWrite ? undefined : EXPENSE_LIST.readOnlyNote} onClick={(e) => { e.stopPropagation(); h.onEdit(r) }} aria-label={`${r.vendorName} ${EXPENSE_LIST.edit}`}>
            <Pencil size={14} /> {EXPENSE_LIST.edit}
          </NbButton>
          <NbButton variant="ghost" type="button" disabled={!r.settlementId || !h.canExport} title={downloadTitle(r, h)} onClick={(e) => { e.stopPropagation(); h.onDownload(r, 'excel') }}>
            <FileSpreadsheet size={14} /> {EXPENSE_LIST.excel}
          </NbButton>
          <NbButton variant="ghost" type="button" disabled={!r.settlementId || !h.canExport} title={downloadTitle(r, h)} onClick={(e) => { e.stopPropagation(); h.onDownload(r, 'zip') }}>
            <FileArchive size={14} /> {EXPENSE_LIST.zip}
          </NbButton>
          <NbButton variant="danger-ghost" type="button" disabled={!h.canWrite} title={h.canWrite ? undefined : EXPENSE_LIST.readOnlyNote} onClick={(e) => { e.stopPropagation(); h.onDelete(r) }}>
            <Trash2 size={14} /> {EXPENSE_LIST.remove}
          </NbButton>
        </RowActions>
      ),
    },
  ]
}
