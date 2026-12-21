import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseReceiptJson, fromCachedJson, toCacheJson, RECEIPT_PARSE_ERROR } from './ocr-parse.ts'

test('부가세가 null 이면 합계/11 로 추산하고 추산 표시를 켠다', () => {
  const r = parseReceiptJson({ use_date: '2026.01.14.10:30:42', total_amount: 11000, vat: null })
  assert.equal(r.vat, 1000)
  assert.equal(r.vatCalculated, true)
})

test('부가세가 적혀 있으면 그대로 쓰고 추산 표시를 끈다, 0 도 적힌 값이다', () => {
  const r = parseReceiptJson({ total_amount: 11000, vat: 0 })
  assert.equal(r.vat, 0)
  assert.equal(r.vatCalculated, false)
})

test('쉼표 붙은 문자열 금액을 숫자로 읽는다', () => {
  const r = parseReceiptJson({ total_amount: '12,345원', vat: '1,122', service_charge: '1,000' })
  assert.equal(r.totalAmount, 12345)
  assert.equal(r.vat, 1122)
  assert.equal(r.serviceCharge, 1000)
})

test('카드 종류가 법인카드 개인카드가 아니면 개인카드', () => {
  assert.equal(parseReceiptJson({ card_type: '법인' }).cardType, '개인카드')
  assert.equal(parseReceiptJson({ card_type: 'CORPORATE' }).cardType, '개인카드')
  assert.equal(parseReceiptJson({}).cardType, '개인카드')
  assert.equal(parseReceiptJson({ card_type: '법인카드' }).cardType, '법인카드')
})

test('날짜의 두 자리 연도와 빠진 초를 바로잡는다', () => {
  assert.equal(parseReceiptJson({ use_date: '26.02.13.10:30' }).useDate, '2026.02.13.10:30:00')
  assert.equal(parseReceiptJson({ use_date: '2026-2-9 7:05' }).useDate, '2026.02.09.07:05:00')
  assert.equal(parseReceiptJson({ use_date: '2026.02.09' }).useDate, '2026.02.09.00:00:00')
  assert.equal(parseReceiptJson({ use_date: null }).useDate, '')
})

test('null 은 빈 문자열, 교통 칸은 비면 null', () => {
  const r = parseReceiptJson({ business_number: null, card_number: null, transport_from: '', transport_to: 'null', vendor_name: '카페' })
  assert.equal(r.businessNumber, '')
  assert.equal(r.cardNumber, '')
  assert.equal(r.transportFrom, null)
  assert.equal(r.transportTo, null)
  assert.equal(r.vendorName, '카페')
  assert.equal(r.totalAmount, 0)
  assert.equal(r.serviceCharge, 0)
})

test('배열로 감싼 응답은 첫 객체를 읽고, 객체가 아니면 읽기 실패를 말한다', () => {
  assert.equal(parseReceiptJson([{ total_amount: 5000 }]).totalAmount, 5000)
  assert.throws(() => parseReceiptJson('nope'), { message: RECEIPT_PARSE_ERROR })
  assert.throws(() => parseReceiptJson(null), { message: RECEIPT_PARSE_ERROR })
})

test('캐시 적중은 저장된 추산 표시를 지키고 카드 종류를 카드번호로 다시 판정한다', () => {
  const cached = toCacheJson(parseReceiptJson({ use_date: '26.01.02.09:00:00', total_amount: 22000, vat: null, card_type: '개인카드', card_number: '9461-****-****-1234' }))
  const r = fromCachedJson(cached)
  assert.equal(r.vat, 2000)
  assert.equal(r.vatCalculated, true)
  assert.equal(r.cardType, '법인카드')
  assert.equal(r.useDate, '2026.01.02.09:00:00')
  // 옛 DARA 캐시: vat_calculated 가 0/1 정수, 카드번호가 비었는데 법인카드면 개인카드
  const legacy = fromCachedJson({ use_date: '2025.12.01.12:00:00', total_amount: 3300, vat: 300, vat_calculated: 0, card_type: '법인카드', card_number: '' })
  assert.equal(legacy.vatCalculated, false)
  assert.equal(legacy.cardType, '개인카드')
})
