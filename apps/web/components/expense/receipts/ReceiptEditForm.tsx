'use client'

// 영수증 한 줄 펼침 편집 (spec 9.3). 저장은 모든 칸을 PATCH 로 보낸다
import { useMemo, useState } from 'react'
import { Trash2 } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import MoneyField from '@/components/ui/MoneyField'
import { isEnterKey } from '@/lib/ui/ime'
import { supplyAmount, type CardType } from '@/lib/expense/rules'
import type { ReceiptPatch, ReceiptRow } from '@/lib/expense/types'
import { EXPENSE_CARD_TYPES, EXPENSE_FIELD, EXPENSE_NO_NATIONAL_PROJECT } from '@/lib/terms/expense'
import { EXPENSE_EDIT, EXPENSE_LIST } from '@/lib/terms/expense-list'
import { wonText } from './format'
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

export default function ReceiptEditForm({ row, onSave, onCancel, onDelete }: Props) {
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
      await onSave({
        cardType,
        cardNumber: cardNumber.trim(),
        useDate: useDate.trim(),
        vendorName: vendorName.trim(),
        totalAmount: Number(total || 0),
        vat: Number(vat || 0),
        serviceCharge: Number(service || 0),
        expenseDetail: expenseDetail.trim(),
        attendees: attendees.trim(),
        nationalProject: nationalProject.trim() || EXPENSE_NO_NATIONAL_PROJECT,
      })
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
          <input className="input-field" value={cardNumber} placeholder={EXPENSE_EDIT.cardNumberHint} onChange={(e) => setCardNumber(e.target.value)} />
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.useDate}</span>
          <input className="input-field" value={useDate} placeholder={EXPENSE_EDIT.useDateHint} onChange={(e) => setUseDate(e.target.value)} />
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
          <MoneyField className="input-field" value={service} placeholder={EXPENSE_EDIT.serviceHint} onValueChange={setService} />
        </label>
        <div className={styles.field}>
          <span className="label">{EXPENSE_FIELD.supplyAmount}</span>
          <output className={styles.readonly} title={EXPENSE_EDIT.supplyHint}>{wonText(supply)}</output>
        </div>
        <label className={`${styles.field} ${styles.wide}`}>
          <span className="label">{EXPENSE_FIELD.expenseDetail}</span>
          <input className="input-field" value={expenseDetail} placeholder={EXPENSE_EDIT.detailHint} onChange={(e) => setExpenseDetail(e.target.value)} />
        </label>
        <label className={`${styles.field} ${styles.wide}`}>
          <span className="label">{EXPENSE_FIELD.attendees}</span>
          <input className="input-field" value={attendees} placeholder={EXPENSE_EDIT.attendeesHint} onChange={(e) => setAttendees(e.target.value)} />
        </label>
        <label className={`${styles.field} ${styles.wide}`}>
          <span className="label">{EXPENSE_FIELD.nationalProject}</span>
          <input className="input-field" value={nationalProject} onChange={(e) => setNationalProject(e.target.value)} />
        </label>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.editorFoot}>
        <NbButton variant="danger-ghost" type="button" onClick={onDelete}>
          <Trash2 size={14} /> {EXPENSE_LIST.remove}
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
