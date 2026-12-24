'use client'

// OCR 검토 표의 한 줄 펼침 편집 (spec 9.2). 고친 값은 서버로 보내지 않고 검토 목록에만 담는다
// 공급가액은 총액 - 부가세 - 봉사료로 늘 계산하고 직접 고치지 않는다
// 사람이 써야 하는 칸(지출내역 참석자 국책사업비)을 위에, 영수증에서 읽은 칸을 아래 「판독 결과」로 묶는다
// Cmd 또는 Ctrl + Enter 는 저장 후 다음 빈 줄, Esc 는 취소. 열리면 지출내역 칸에 초점을 두고 편집이 보이게 내린다
import { useEffect, useId, useRef, useState } from 'react'
import NbButton from '@/components/ui/nb/NbButton'
import MoneyField from '@/components/ui/MoneyField'
import { isEnterKey } from '@/lib/ui/ime'
import { toCardType, type CardType } from '@/lib/expense/rules'
import { EXPENSE_CARD_TYPES, EXPENSE_FIELD, EXPENSE_NO_NATIONAL_PROJECT } from '@/lib/terms/expense'
import { EXPENSE_EDIT } from '@/lib/terms/expense-list'
import { EDIT_FORM, REVIEW_TABLE, wonText } from '@/lib/terms/expense-upload'
import { focusTarget, money, saveShortcut, supplyOf, type ScanItem } from './upload-logic'
import ReceiptPreview from './ReceiptPreview'
import styles from './upload.module.css'

interface Props {
  item: ScanItem
  /** 1부터 센 자리와 전체 수 */
  position: number
  count: number
  /** 저장하면 열 다음 빈 줄이 있는지. 있으면 「저장하고 다음」, 없으면 「저장하고 닫기」 */
  hasNext: boolean
  onSave: (next: ScanItem) => void
  onCancel: () => void
  /** 원본 보기가 열려 있으면 Esc 는 그 창만 닫고 편집은 남긴다 */
  imageOpen?: boolean
  /** 편집 안 미리보기를 눌러 원본 창으로 크게 본다 */
  onOpenImage: () => void
}

const digits = (n: number) => (Number.isFinite(n) ? String(Math.round(n)) : '0')

export default function ScanRowEditor({ item, position, count, hasNext, onSave, onCancel, imageOpen = false, onOpenImage }: Props) {
  const hintId = useId()
  const formRef = useRef<HTMLDivElement>(null)
  const detailRef = useRef<HTMLInputElement>(null)
  // 지출내역이 빈 채로 저장을 한 번 눌렀는지. 오류는 그 뒤에만 보이고, 한 번 더 누르면 비운 채 저장한다
  const [triedEmpty, setTriedEmpty] = useState(false)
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
  const missing = !expenseDetail.trim()
  const showError = triedEmpty && missing

  // 원본 창이 떠 있으면 초점은 창 안에 있고, 창이 닫히면(또는 원본이 없는 줄이면) 지출내역 칸에 커서를 둔다
  const openState = { editing: item.clientId, viewer: imageOpen ? item.clientId : null }
  const focus = focusTarget(openState)
  useEffect(() => {
    if (focus === 'detail') detailRef.current?.focus({ preventScroll: true })
  }, [focus])
  // 열릴 때 편집 칸 전체가 화면에 들어오게 한다 (표 아래쪽 줄이 열려도 보이게)
  useEffect(() => { formRef.current?.scrollIntoView({ block: 'nearest' }) }, [])

  function save() {
    if (missing && !triedEmpty) {
      setTriedEmpty(true)
      detailRef.current?.focus()
      return
    }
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
    // 원본 창이 떠 있으면 저장하지 않는다 (창이 닫기를 맡는다)
    if (isEnterKey(e) && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (saveShortcut(openState) === 'save-next') save() }
  }

  return (
    // 펼친 칸 안의 클릭이 행 클릭(접기)으로 올라가지 않게 막는다
    <div ref={formRef} className={styles.editForm} onClick={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
      <div className={styles.editHead}>
        <p className={styles.editName} title={item.filename}>{item.filename}</p>
        <span className={styles.pos}>{EDIT_FORM.position(position, count)}</span>
      </div>

      {/* 원본은 창으로 띄우지 않고 편집 옆에 함께 둔다 (좁은 화면에서는 위) */}
      <div className={styles.editBody}>
      <ReceiptPreview key={item.imageHash ?? item.clientId} hash={item.imageHash} filename={item.filename} onOpen={onOpenImage} />
      <div className={styles.editFields}>
      <fieldset className={styles.editGroup}>
        <legend className={styles.groupTitle}>{EDIT_FORM.groupWrite}</legend>
        <div className={styles.grid2}>
          <label className={styles.field}>
            <span className="label">
              {EXPENSE_FIELD.expenseDetail} <span className={styles.required}>{EDIT_FORM.required}</span>
            </span>
            <input
              ref={detailRef}
              className={`input-field${showError ? ` ${styles.invalid}` : ''}`}
              value={expenseDetail}
              aria-required
              aria-invalid={showError}
              aria-describedby={`${hintId}-detail${showError ? ` ${hintId}-detail-error` : ''}`}
              onChange={(e) => setExpenseDetail(e.target.value)}
            />
            <span id={`${hintId}-detail`} className={styles.faint}>{EXPENSE_EDIT.detailHint}</span>
            {showError && (
              <span id={`${hintId}-detail-error`} className={styles.fieldError} role="alert">
                {REVIEW_TABLE.expenseRequired} {EDIT_FORM.saveEmptyAgain}
              </span>
            )}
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
      </fieldset>

      <fieldset className={styles.editGroup} aria-describedby={`${hintId}-scanned`}>
        <legend className={styles.groupTitle}>{EDIT_FORM.groupScanned}</legend>
        <span id={`${hintId}-scanned`} className={styles.faint}>{EDIT_FORM.groupScannedHint}</span>
        <div className={styles.grid4}>
          <label className={styles.field}>
            <span className="label">{EXPENSE_FIELD.cardType}</span>
            <select className="input-field" value={cardType} onChange={(e) => setCardType(toCardType(e.target.value))}>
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
      </fieldset>
      </div>
      </div>

      <div className={styles.editFoot}>
        <span className={styles.faint}>
          <kbd className={styles.kbd}>⌘/Ctrl + Enter</kbd> {EDIT_FORM.shortcutSave} <kbd className={styles.kbd}>Esc</kbd> {EDIT_FORM.shortcutCancel}
        </span>
        <div className={styles.actions}>
          <NbButton variant="ghost" type="button" onClick={onCancel}>{EDIT_FORM.cancel}</NbButton>
          <NbButton type="button" onClick={save}>{hasNext ? EDIT_FORM.saveNext : EDIT_FORM.saveLast}</NbButton>
        </div>
      </div>
    </div>
  )
}
