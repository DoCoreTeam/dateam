'use client'

// 견적서마다 공급자 주소 전화 팩스 (P0189 I08c, 요구 REQ-100)
//
// 칸마다 「회사 설정 그대로」와 「이 견적만 따로 적기」를 고른다. 따로 적은 칸만 서버로 가고
// 회사 설정 값은 바뀌지 않는다. 고르기를 설정으로 되돌리면 빈 값이 가서 그 칸이 설정 값으로 돌아간다.

import { QUOTE } from '@/lib/terms/quote'
import { SUPPLIER_OVERRIDE_FIELDS, type SupplierOverride, type SupplierOverrideField } from '@/lib/crm/services/quote-supplier'

export { supplierPatch } from '@/lib/crm/services/quote-supplier'

const LABEL: Record<SupplierOverrideField, string> = {
  address: QUOTE.supplierAddress, phone: QUOTE.supplierPhone, fax: QUOTE.supplierFax,
}

interface Props {
  value: SupplierOverride
  onChange: (next: SupplierOverride) => void
  disabled?: boolean
  fieldClassName: string
}

export default function QuoteSupplierFields({ value, onChange, disabled, fieldClassName }: Props) {
  const pick = (f: SupplierOverrideField, custom: boolean) => {
    const next = { ...value }
    if (custom) next[f] = value[f] ?? ''
    else delete next[f]
    onChange(next)
  }
  return (
    <fieldset className={fieldClassName}>
      <legend className="label">{QUOTE.supplierOverride}</legend>
      <p className="text-muted">{QUOTE.supplierOverrideHint}</p>
      {SUPPLIER_OVERRIDE_FIELDS.map((f) => {
        const custom = value[f] !== undefined
        return (
          <div key={f} className={fieldClassName}>
            <label className="label" htmlFor={`quote-supplier-${f}-mode`}>{LABEL[f]}</label>
            <select
              id={`quote-supplier-${f}-mode`} className="input-field" value={custom ? 'custom' : 'setting'} disabled={disabled}
              onChange={(e) => pick(f, e.target.value === 'custom')}
            >
              <option value="setting">{QUOTE.supplierUseSetting}</option>
              <option value="custom">{QUOTE.supplierUseCustom}</option>
            </select>
            {custom && (
              <input
                id={`quote-supplier-${f}`} aria-label={LABEL[f]} className="input-field" maxLength={200} disabled={disabled}
                value={value[f] ?? ''} onChange={(e) => onChange({ ...value, [f]: e.target.value })}
              />
            )}
          </div>
        )
      })}
    </fieldset>
  )
}
