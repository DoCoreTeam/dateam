'use client'

// OCR 검토 표의 한 줄 펼침 편집 (spec 9.2). 고친 값은 서버로 보내지 않고 검토 목록에만 담는다
// 공급가액은 총액 - 부가세 - 봉사료로 늘 계산하고 직접 고치지 않는다
// Cmd 또는 Ctrl + Enter 는 저장 후 다음 줄, Esc 는 취소
import { useId, useState } from 'react'
import NbButton from '@/components/ui/nb/NbButton'
import MoneyField from '@/components/ui/MoneyField'
import { isEnterKey } from '@/lib/ui/ime'
import type { CardType } from '@/lib/expense/rules'
import { EXPENSE_CARD_TYPES, EXPENSE_FIELD, EXPENSE_NO_NATIONAL_PROJECT } from '@/lib/terms/expense'
import { EXPENSE_EDIT } from '@/lib/terms/expense-list'
import { EDIT_FORM, REVIEW_TABLE, wonText } from '@/lib/terms/expense-upload'
import { money, supplyOf, type ScanItem } from './upload-logic'
import styles from './upload.module.css'

interface Props {
  item: ScanItem
  /** 1부터 센 자리와 전체 수 */
  position: number
  count: number
  onSave: (next: ScanItem) => void
  onCancel: () => void
  /** 원본 보기가 열려 있으면 Esc 는 그 창만 닫고 편집은 남긴다 */
  imageOpen?: boolean
}

const digits = (n: number) => (Number.isFinite(n) ? String(Math.round(n)) : '0')
const asCardType = (v: string): CardType => (v.includes('법인') ? '법인카드' : '개인카드')

export default function ScanRowEditor({ item, position, count, onSave, onCancel, imageOpen = false }: Props) {
  const hintId = useId()
  const [cardType, setCardType] = useState<CardType>(item.cardType)
  const [cardNumber, setCardNumber] = useState(item.cardNumber)
  const [useDate, setUseDate] = useState(item.useDate)
  const [vendorName, setVendorName] = useState(item.vendorName)
  const [total, setTotal] = useState(digits(item.totalAmount))
  const [vat, setVat] = useState(digits(item.vat))
  const [service, setService] = useState(digits(item.serviceCharge))
  const [expenseDetail, setExpenseDetail] = useState(item.expenseDetail ?? '')
  const [attendees, setAttendees] = useState(item.attendees ?? '')
  const [nationalProject, setNationalProject] = useState(item.nationalProject || EXPENSE_NO_NATIONAL_PROJECT)

  const totalN = Number(total || 0)
  const vatN = Number(vat || 0)
  const serviceN = Number(service || 0)
  const supply = supplyOf({ totalAmount: totalN, vat: vatN, serviceCharge: serviceN })
  const isLast = position >= count

  function save() {
    // 부가세를 손으로 고치면 더 이상 추산값이 아니다
    const vatChanged = vatN !== item.vat
    onSave({
      ...item,
      cardType,
      cardNumber: cardNumber.trim(),
      useDate: useDate.trim(),
      vendorName: vendorName.trim(),
      totalAmount: totalN,
      vat: vatN,
      serviceCharge: serviceN,
      vatCalculated: vatChanged ? false : item.vatCalculated,
      expenseDetail: expenseDetail.trim(),
      attendees: attendees.trim(),
      nationalProject: nationalProject.trim() || EXPENSE_NO_NATIONAL_PROJECT,
    })
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      if (imageOpen) return
      e.stopPropagation(); onCancel(); return
    }
    if (isEnterKey(e) && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save() }
  }

  const missing = !expenseDetail.trim()
  return (
    // 펼친 칸 안의 클릭이 행 클릭(접기)으로 올라가지 않게 막는다
    <div className={styles.editForm} onClick={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
      <div className={styles.editHead}>
        <p className={styles.editName} title={item.filename}>{item.filename}</p>
        <span className={styles.pos}>{EDIT_FORM.position(position, count)}</span>
      </div>
      <div className={styles.grid4}>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.cardType}</span>
          <select className="input-field" value={cardType} onChange={(e) => setCardType(asCardType(e.target.value))}>
            {EXPENSE_CARD_TYPES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.cardNumber}</span>
          <input className="input-field" value={cardNumber} aria-describedby={`${hintId}-card`} onChange={(e) => setCardNumber(e.target.value)} />
          <span id={`${hintId}-card`} className={styles.faint}>{EXPENSE_EDIT.cardNumberHint}</span>
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.useDate}</span>
          <input className="input-field" value={useDate} aria-describedby={`${hintId}-date`} onChange={(e) => setUseDate(e.target.value)} />
          <span id={`${hintId}-date`} className={styles.faint}>{EXPENSE_EDIT.useDateHint}</span>
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.vendorName}</span>
          <input className="input-field" value={vendorName} onChange={(e) => setVendorName(e.target.value)} />
        </label>
      </div>
      <div className={styles.grid4}>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.totalAmount}</span>
          <MoneyField value={total} onValueChange={setTotal} />
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.vat}</span>
          <MoneyField value={vat} onValueChange={setVat} />
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.serviceCharge}</span>
          <MoneyField value={service} aria-describedby={`${hintId}-service`} onValueChange={setService} />
          <span id={`${hintId}-service`} className={styles.faint}>{EXPENSE_EDIT.serviceHint}</span>
        </label>
        <div className={styles.field}>
          <span className="label">{EXPENSE_FIELD.supplyAmount}</span>
          <output className={styles.readonly} aria-describedby={`${hintId}-supply`}>{wonText(money(supply))}</output>
          <span id={`${hintId}-supply`} className={styles.faint}>{EXPENSE_EDIT.supplyHint}</span>
        </div>
      </div>
      <div className={styles.grid2}>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.expenseDetail}</span>
          <input
            className="input-field"
            value={expenseDetail}
            aria-invalid={missing}
            aria-describedby={`${hintId}-detail`}
            onChange={(e) => setExpenseDetail(e.target.value)}
            autoFocus
          />
          <span id={`${hintId}-detail`} className={styles.faint}>{EXPENSE_EDIT.detailHint}</span>
          {missing && <span className={styles.faint}>{REVIEW_TABLE.expenseRequired}</span>}
        </label>
        <label className={styles.field}>
          <span className="label">{EXPENSE_FIELD.attendees}</span>
          <input className="input-field" value={attendees} aria-describedby={`${hintId}-attendees`} onChange={(e) => setAttendees(e.target.value)} />
          <span id={`${hintId}-attendees`} className={styles.faint}>{EXPENSE_EDIT.attendeesHint}</span>
        </label>
      </div>
      <label className={styles.field}>
        <span className="label">{EXPENSE_FIELD.nationalProject}</span>
        <input className="input-field" value={nationalProject} onChange={(e) => setNationalProject(e.target.value)} />
      </label>
      <div className={styles.editFoot}>
        <span className={styles.faint}>
          <kbd className={styles.kbd}>⌘/Ctrl + Enter</kbd> {EDIT_FORM.shortcutSave} <kbd className={styles.kbd}>Esc</kbd> {EDIT_FORM.shortcutCancel}
        </span>
        <div className={styles.actions}>
          <NbButton variant="ghost" type="button" onClick={onCancel}>{EDIT_FORM.cancel}</NbButton>
          <NbButton type="button" onClick={save}>{isLast ? EDIT_FORM.saveLast : EDIT_FORM.saveNext}</NbButton>
        </div>
      </div>
    </div>
  )
}
