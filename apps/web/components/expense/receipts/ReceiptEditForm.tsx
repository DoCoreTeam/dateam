'use client'

// 영수증 한 줄 펼침 편집 (spec 9.3). 저장은 바뀐 칸만 PATCH 로 보낸다
import { useId, useMemo, useState } from 'react'
import { Trash2 } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import MoneyField from '@/components/ui/MoneyField'
import { isEnterKey } from '@/lib/ui/ime'
import { supplyAmount, type CardType } from '@/lib/expense/rules'
import type { ReceiptPatch, ReceiptRow } from '@/lib/expense/types'
import { EXPENSE_CARD_TYPES, EXPENSE_FIELD, EXPENSE_NO_NATIONAL_PROJECT } from '@/lib/terms/expense'
import { EXPENSE_EDIT, EXPENSE_LIST } from '@/lib/terms/expense-list'
import { wonText } from './format'
import { changedFields } from './receipt-filter'
import styles from './receipts.module.css'

interface Props {
  row: ReceiptRow
  onSave: (patch: ReceiptPatch) => Promise<void>
  onCancel: () => void
  onDelete: () => void
}

const USE_DATE_RE = /^\d{4}\.\d{2}\.\d{2}/

function digits(n: number | null | undefined): string {
  return Number.isFinite(n) ? String(Math.round(n as number)) : '0'
}

function asCardType(v: string): CardType {
  return v.includes('법인') ? '법인카드' : '개인카드'
}

interface FormValues {
  cardType: CardType
  cardNumber: string
  useDate: string
  vendorName: string
  total: string
  vat: string
  service: string
  expenseDetail: string
  attendees: string
  nationalProject: string
}

/** 편집 칸 값을 보낼 꼴로. 처음 값과 저장할 값이 같은 식을 거쳐야 안 고친 칸이 바뀐 것으로 안 잡힌다 */
function toPatch(v: FormValues): Required<Omit<ReceiptPatch, 'businessNumber'>> {
  return {
    cardType: v.cardType,
    cardNumber: v.cardNumber.trim(),
    useDate: v.useDate.trim(),
    vendorName: v.vendorName.trim(),
    totalAmount: Number(v.total || 0),
    vat: Number(v.vat || 0),
    serviceCharge: Number(v.service || 0),
    expenseDetail: v.expenseDetail.trim(),
    attendees: v.attendees.trim(),
    nationalProject: v.nationalProject.trim() || EXPENSE_NO_NATIONAL_PROJECT,
  }
}

function initialValues(row: ReceiptRow): FormValues {
  return {
    cardType: asCardType(row.cardType),
    cardNumber: row.cardNumber ?? '',
    useDate: row.useDate ?? '',
    vendorName: row.vendorName ?? '',
    total: digits(row.totalAmount),
    vat: digits(row.vat),
    service: digits(row.serviceCharge),
    expenseDetail: row.expenseDetail ?? '',
    attendees: row.attendees ?? '',
    nationalProject: row.nationalProject || EXPENSE_NO_NATIONAL_PROJECT,
  }
}

export default function ReceiptEditForm({ row, onSave, onCancel, onDelete }: Props) {
  // 처음 값은 편집을 연 때의 행으로 한 번만 정한다
  const [base] = useState(() => toPatch(initialValues(row)))
  const [cardType, setCardType] = useState<CardType>(asCardType(row.cardType))
  const [cardNumber, setCardNumber] = useState(row.cardNumber ?? '')
  const [useDate, setUseDate] = useState(row.useDate ?? '')
  const [vendorName, setVendorName] = useState(row.vendorName ?? '')
  const [total, setTotal] = useState(digits(row.totalAmount))
  const [vat, setVat] = useState(digits(row.vat))
  const [service, setService] = useState(digits(row.serviceCharge))
  const [expenseDetail, setExpenseDetail] = useState(row.expenseDetail ?? '')
  const [attendees, setAttendees] = useState(row.attendees ?? '')
  const [nationalProject, setNationalProject] = useState(row.nationalProject || EXPENSE_NO_NATIONAL_PROJECT)
  const [saving, setSaving] = useState(false)
  const hintId = useId()
  const [error, setError] = useState<string | null>(null)

  const supply = useMemo(
    () => supplyAmount(Number(total || 0), Number(vat || 0), Number(service || 0)),
    [total, vat, service],
  )

  async function submit() {
    if (saving) return
    if (!USE_DATE_RE.test(useDate.trim())) { setError(EXPENSE_EDIT.useDateInvalid); return }
    setSaving(true)
    setError(null)
    try {
      const next = toPatch({ cardType, cardNumber, useDate, vendorName, total, vat, service, expenseDetail, attendees, nationalProject })
      await onSave(changedFields(base, next))
    } catch (e) {
      setError(e instanceof Error ? e.message : EXPENSE_LIST.saveFail)
    } finally {
      setSaving(false)
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { e.stopPropagation(); onCancel(); return }
    if (isEnterKey(e) && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit() }
  }

  const name = row.renamedFilename || row.originalFilename || row.vendorName
  return (
    // 펼친 칸 안의 클릭이 행 클릭(접기)으로 올라가지 않게 막는다
    <div className={styles.editor} onClick={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
      <div className={styles.editorHead}>
        <strong>{EXPENSE_EDIT.title(name)}</strong>
      </div>
      <div className={styles.editorGrid}>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.cardType}</span>
          <select className="input-field" value={cardType} onChange={(e) => setCardType(asCardType(e.target.value))}>
            {EXPENSE_CARD_TYPES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.cardNumber}</span>
          <input className="input-field" value={cardNumber} aria-describedby={`${hintId}-card`} onChange={(e) => setCardNumber(e.target.value)} />
          <span id={`${hintId}-card`} className={styles.fileName}>{EXPENSE_EDIT.cardNumberHint}</span>
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.useDate}</span>
          <input className="input-field" value={useDate} aria-describedby={`${hintId}-date`} onChange={(e) => setUseDate(e.target.value)} />
          <span id={`${hintId}-date`} className={styles.fileName}>{EXPENSE_EDIT.useDateHint}</span>
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.vendorName}</span>
          <input className="input-field" value={vendorName} onChange={(e) => setVendorName(e.target.value)} />
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.totalAmount}</span>
          <MoneyField className="input-field" value={total} onValueChange={setTotal} />
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.vat}</span>
          <MoneyField className="input-field" value={vat} onValueChange={setVat} />
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.serviceCharge}</span>
          <MoneyField className="input-field" value={service} aria-describedby={`${hintId}-service`} onValueChange={setService} />
          <span id={`${hintId}-service`} className={styles.fileName}>{EXPENSE_EDIT.serviceHint}</span>
        </label>
        <div className={styles.field}>
          <span className="label">{EXPENSE_FIELD.supplyAmount}</span>
          <output className={styles.readonly} aria-describedby={`${hintId}-supply`}>{wonText(supply)}</output>
          <span id={`${hintId}-supply`} className={styles.fileName}>{EXPENSE_EDIT.supplyHint}</span>
        </div>
        <label className={`${styles.field} ${styles.wide}`}>
          <span className="label">{EXPENSE_FIELD.expenseDetail}</span>
          <input className="input-field" value={expenseDetail} aria-describedby={`${hintId}-detail`} onChange={(e) => setExpenseDetail(e.target.value)} />
          <span id={`${hintId}-detail`} className={styles.fileName}>{EXPENSE_EDIT.detailHint}</span>
        </label>
        <label className={`${styles.field} ${styles.wide}`}>
          <span className="label">{EXPENSE_FIELD.attendees}</span>
          <input className="input-field" value={attendees} aria-describedby={`${hintId}-attendees`} onChange={(e) => setAttendees(e.target.value)} />
          <span id={`${hintId}-attendees`} className={styles.fileName}>{EXPENSE_EDIT.attendeesHint}</span>
        </label>
        <label className={`${styles.field} ${styles.wide}`}>
          <span className="label">{EXPENSE_FIELD.nationalProject}</span>
          <input className="input-field" value={nationalProject} onChange={(e) => setNationalProject(e.target.value)} />
        </label>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.editorFoot}>
        <NbButton variant="danger-ghost" type="button" onClick={onDelete}>
          <Trash2 size={14} aria-hidden /> {EXPENSE_LIST.remove}
        </NbButton>
        <div className={styles.footRight}>
          <NbButton variant="ghost" type="button" onClick={onCancel}>{EXPENSE_EDIT.cancel}</NbButton>
          <NbButton type="button" onClick={() => void submit()} disabled={saving}>
            {saving ? EXPENSE_EDIT.saving : EXPENSE_EDIT.save}
          </NbButton>
        </div>
      </div>
    </div>
  )
}
