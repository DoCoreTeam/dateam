import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkSupplierOverride, withSupplierOverride, customSupplierOf, supplierPatch } from './quote-supplier.ts'
import { CrmError } from '../domain/errors.ts'
import { SUPPLIER_ORDER, SUPPLIER_OPTIONAL } from '../../terms/quote.ts'

// 합성 견본 — 회사 설정 값은 지어낸 것이다
const SETTINGS = { name: '가나 주식회사', bizNo: '123-45-67890', ceo: '홍길동', address: '부산 가나로 1', phone: '051-000-0000', fax: '', bizType: '', bizItem: '', terms: '' }

test('받는 칸은 주소 전화 팩스 셋, 모르는 칸은 이름을 대며 400 (REQ-100)', () => {
  assert.equal(checkSupplierOverride(undefined), undefined)
  assert.deepEqual(checkSupplierOverride({ address: ' 서울 성수로 1, 208호 ', fax: null }), { address: '서울 성수로 1, 208호', fax: '' })
  const isBad = (e: unknown) => e instanceof CrmError && e.code === 'VALIDATION_FAILED'
  assert.throws(() => checkSupplierOverride({ address: 'x', name: '남의 회사' }), (e) => isBad(e) && /name/.test((e as Error).message))
  assert.throws(() => checkSupplierOverride('서울'), isBad)
  assert.throws(() => checkSupplierOverride({ fax: 'x'.repeat(201) }), isBad)
  assert.throws(() => checkSupplierOverride({ phone: 1 }), isBad)
})

test('따로 적은 칸만 그 견적에 굳고 회사 설정은 그대로다, 빈 값은 설정으로 돌아간다', () => {
  const settings = { ...SETTINGS }
  const seoul = withSupplierOverride(settings, { address: '서울 성수로 1, 208호', fax: '02-000-0001' })
  assert.equal(seoul.address, '서울 성수로 1, 208호')
  assert.equal(seoul.fax, '02-000-0001')
  assert.equal(seoul.name, '가나 주식회사', '다른 칸은 만든 날 그대로')
  assert.deepEqual(settings, SETTINGS, '설정 값을 바꾸지 않는다')
  assert.deepEqual(customSupplierOf(seoul), { address: '서울 성수로 1, 208호', fax: '02-000-0001' })
  const back = withSupplierOverride(seoul, { address: '' }, settings)
  assert.equal(back.address, '부산 가나로 1')
  assert.deepEqual(customSupplierOf(back), { fax: '02-000-0001' })
  assert.equal(withSupplierOverride(settings, undefined), settings, '안 보내면 그대로')
  assert.deepEqual(customSupplierOf(settings), {}, '안 고른 견적은 따로 적은 칸이 없다')
})

test('팩스는 견적서 공급자 칸 주소 다음에 찍히고, 비어도 빠진 칸 경고는 안 낸다', () => {
  assert.equal(SUPPLIER_ORDER[SUPPLIER_ORDER.indexOf('address') + 1], 'fax')
  assert.ok(SUPPLIER_OPTIONAL.has('fax'))
})

test('화면은 달라진 칸만 보내고, 설정으로 되돌린 칸은 빈 값으로 보낸다', () => {
  assert.equal(supplierPatch({}, {}), undefined)
  assert.deepEqual(supplierPatch({}, { address: '서울' }), { address: '서울' })
  assert.deepEqual(supplierPatch({ address: '서울', fax: '02' }, { fax: '02' }), { address: '' })
})

test('견적 고치기도 모르는 칸을 거절하고 공급자를 받는다 — 200 으로 조용히 버리지 않는다', () => {
  const src = readFileSync(join(import.meta.dirname, 'quote.ts'), 'utf8')
  const from = src.indexOf('export async function updateQuote')
  const body = src.slice(from, src.indexOf('export async function', from + 1))
  assert.match(body, /rejectUnknownKeys\(input, UPDATE_QUOTE_KEYS, '견적'\)/)
  assert.match(body, /checkSupplierOverride\(input\.supplier\)/)
  assert.match(src, /'supplier',\n\]\)/, '만들기 칸에 supplier 가 있다')
})
