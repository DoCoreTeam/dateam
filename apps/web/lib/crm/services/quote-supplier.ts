/**
 * 견적서마다 공급자 주소 전화 팩스를 따로 적는다 (P0189 I08c, 요구 REQ-100)
 *
 * 공급자 값은 견적을 만든 날 회사 설정에서 굳는다(supplierSnapshot, 마이그 271).
 * 지점이 여럿이면 견적마다 다른 주소와 팩스를 찍어야 해서, **세 칸만** 그 견적에서 덮어쓴다.
 * 회사 설정 값은 건드리지 않는다. 덮어쓴 칸은 `customFields` 에 적어 두어 화면이
 * 「회사 설정 그대로」와 「이 견적만 따로」를 가를 수 있게 한다.
 *
 * 빈 값을 보내면 그 칸은 회사 설정 값으로 돌아간다 — 따로 적은 것을 지우는 길이다.
 */
import { CrmError } from '../domain/errors.ts'

export const SUPPLIER_OVERRIDE_FIELDS = ['address', 'phone', 'fax'] as const
export type SupplierOverrideField = (typeof SUPPLIER_OVERRIDE_FIELDS)[number]
export type SupplierOverride = Partial<Record<SupplierOverrideField, string>>

/** 굳은 공급자 안에서 덮어쓴 칸 목록이 드는 이름 */
export const CUSTOM_FIELDS_KEY = 'customFields'
const MAX_SUPPLIER_VALUE = 200
const ALLOWED = new Set<string>(SUPPLIER_OVERRIDE_FIELDS)

const bad = (field: string, message: string): CrmError => new CrmError('VALIDATION_FAILED', message, { field })

/** 보낸 공급자 칸을 검사한다. 안 보냈으면 undefined, 모르는 칸은 이름을 대며 거절한다 */
export function checkSupplierOverride(input: unknown): SupplierOverride | undefined {
  if (input === undefined) return undefined
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('supplier', '공급자는 주소 전화 팩스 칸으로 보내 주세요.')
  const unknown = Object.keys(input).filter((k) => !ALLOWED.has(k))
  if (unknown.length > 0) {
    throw bad(`supplier.${unknown[0]}`, `공급자에 모르는 항목이 있습니다: ${unknown.join(', ')}. 주소(address) 전화(phone) 팩스(fax)만 받습니다.`)
  }
  const out: SupplierOverride = {}
  for (const [k, raw] of Object.entries(input as Record<string, unknown>)) {
    if (raw !== null && typeof raw !== 'string') throw bad(`supplier.${k}`, '공급자 칸은 글자로 보내 주세요.')
    const value = (raw ?? '').trim()
    if (value.length > MAX_SUPPLIER_VALUE) throw bad(`supplier.${k}`, `공급자 칸은 ${MAX_SUPPLIER_VALUE}자까지 적을 수 있습니다.`)
    out[k as SupplierOverrideField] = value
  }
  return out
}

const customOf = (snapshot: Record<string, string>): Set<SupplierOverrideField> =>
  new Set(String(snapshot[CUSTOM_FIELDS_KEY] ?? '').split(',').filter((f): f is SupplierOverrideField => ALLOWED.has(f)))

/**
 * 굳은 공급자에 덮어쓰기를 얹는다. 빈 값은 회사 설정 값(settings)으로 돌린다.
 * 덮어쓰기가 없으면 base 를 그대로 돌려준다 — 다른 칸은 만든 날 그대로다.
 */
export function withSupplierOverride(
  base: Record<string, string>, patch: SupplierOverride | undefined, settings: Record<string, string> = base,
): Record<string, string> {
  if (!patch) return base
  const out = { ...base }
  const custom = customOf(base)
  for (const f of SUPPLIER_OVERRIDE_FIELDS) {
    const v = patch[f]
    if (v === undefined) continue
    if (v === '') { out[f] = settings[f] ?? ''; custom.delete(f) } else { out[f] = v; custom.add(f) }
  }
  out[CUSTOM_FIELDS_KEY] = SUPPLIER_OVERRIDE_FIELDS.filter((f) => custom.has(f)).join(',')
  return out
}

/** 화면과 CLI 가 읽는 꼴 — 이 견적에서 따로 적은 칸과 값 */
export function customSupplierOf(snapshot: unknown): SupplierOverride {
  if (!snapshot || typeof snapshot !== 'object') return {}
  const s = snapshot as Record<string, string>
  return Object.fromEntries([...customOf(s)].map((f) => [f, String(s[f] ?? '')]))
}

/** 화면이 저장할 때 보낼 칸 — 처음과 달라진 칸만, 설정으로 되돌린 칸은 빈 값 */
export function supplierPatch(initial: SupplierOverride, now: SupplierOverride): SupplierOverride | undefined {
  const out: SupplierOverride = {}
  for (const f of SUPPLIER_OVERRIDE_FIELDS) {
    const a = initial[f]
    const b = now[f] === undefined ? undefined : now[f].trim()
    if (a === b) continue
    out[f] = b ?? ''
  }
  return Object.keys(out).length > 0 ? out : undefined
}
