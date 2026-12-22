import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  asCardTab, cardTabOf, countByTab, fallbackFilename, filenameFromDisposition, filterReceipts,
  hasCondition, pageSlice, sortReceipts, useDay, asSortKey, changedFields,
} from './receipt-filter.ts'

const row = (o: Partial<Record<string, unknown>>) => ({
  cardType: '개인카드', vendorName: '', userName: '김도현', renamedFilename: '', originalFilename: '',
  useDate: '2026.11.03.12:30:00', totalAmount: 0, ...o,
}) as { cardType: string; vendorName: string; userName: string; renamedFilename: string; originalFilename: string; useDate: string; totalAmount: number }

const ROWS = [
  row({ cardType: '법인카드', vendorName: '스타벅스 강남', totalAmount: 5500, useDate: '2026.11.03.09:00:00', renamedFilename: '20261103_김도현_1.png' }),
  row({ cardType: '개인카드', vendorName: '카카오T', totalAmount: 12000, useDate: '2026.10.31.23:10:00', originalFilename: 'taxi.jpg' }),
  row({ cardType: '법인', vendorName: '한우집', totalAmount: 240000, useDate: '2026.11.20.19:00:00' }),
  row({ cardType: '개인카드', vendorName: '날짜없음', totalAmount: 100, useDate: '' }),
]

test('카드 구분은 영수증 card_type 기준이고 옛 값 「법인」도 법인이다', () => {
  assert.equal(cardTabOf('법인카드'), 'corp')
  assert.equal(cardTabOf('법인'), 'corp')
  assert.equal(cardTabOf('개인카드'), 'pers')
  assert.deepEqual(countByTab(ROWS), { all: 4, corp: 2, pers: 2 })
})

test('주소의 탭 값이 이상하면 전체로 본다', () => {
  assert.equal(asCardTab('corp'), 'corp')
  assert.equal(asCardTab('x'), 'all')
  assert.equal(asCardTab(undefined), 'all')
})

test('검색은 업체명, 사용자, 바뀐 파일명, 원래 파일명을 대소문자 없이 본다', () => {
  const f = { tab: 'all' as const, q: 'TAXI', from: '', to: '' }
  assert.deepEqual(filterReceipts(ROWS, f).map((r) => r.vendorName), ['카카오T'])
  assert.equal(filterReceipts(ROWS, { ...f, q: '김도현_1' }).length, 1)
  assert.equal(filterReceipts(ROWS, { ...f, q: '김도현' }).length, 4)
})

test('기간은 사용일 날짜 부분으로 양끝을 포함해 거르고 날짜 없는 줄은 뺀다', () => {
  const f = { tab: 'all' as const, q: '', from: '2026-11-01', to: '2026-11-20' }
  assert.deepEqual(filterReceipts(ROWS, f).map((r) => r.vendorName), ['스타벅스 강남', '한우집'])
  assert.deepEqual(filterReceipts(ROWS, { ...f, from: '', to: '2026-10-31' }).map((r) => r.vendorName), ['카카오T'])
})

test('탭과 검색이 함께 걸린다', () => {
  assert.deepEqual(filterReceipts(ROWS, { tab: 'corp', q: '한우', from: '', to: '' }).map((r) => r.vendorName), ['한우집'])
  assert.equal(filterReceipts(ROWS, { tab: 'pers', q: '한우', from: '', to: '' }).length, 0)
})

test('조건 유무', () => {
  assert.equal(hasCondition({ tab: 'corp', q: '', from: '', to: '' }), false)
  assert.equal(hasCondition({ tab: 'all', q: '', from: '2026-01-01', to: '' }), true)
})

test('정렬은 새 배열을 돌려주고 금액은 숫자로 비교한다', () => {
  const copy = [...ROWS]
  const byAmount = sortReceipts(ROWS, 'totalAmount', 'desc').map((r) => r.totalAmount)
  assert.deepEqual(byAmount, [240000, 12000, 5500, 100])
  assert.deepEqual(ROWS, copy)
  assert.equal(sortReceipts(ROWS, 'useDate', 'asc')[0].vendorName, '날짜없음')
  assert.equal(asSortKey('drop table'), 'useDate')
})

test('사용일 날짜 부분', () => {
  assert.equal(useDay('2026.11.03.12:30:00'), '2026-11-03')
  assert.equal(useDay(''), '')
  assert.equal(useDay(null), '')
})

test('쪽 나누기', () => {
  assert.deepEqual(pageSlice([1, 2, 3, 4, 5], 2, 2), [3, 4])
  assert.deepEqual(pageSlice([1, 2], 0, 2), [1, 2])
})

test('Content-Disposition 에서 한글 파일명을 읽는다', () => {
  const name = '정산서_김도현_개인_a8e2608a.xlsx'
  assert.equal(filenameFromDisposition(`attachment; filename="x.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`), name)
  assert.equal(filenameFromDisposition('attachment; filename="a.zip"'), 'a.zip')
  assert.equal(filenameFromDisposition(null), null)
})

test('파일명이 없으면 KST 날짜로 정산서_YYYYMMDD', () => {
  assert.equal(fallbackFilename('zip', new Date('2026-12-20T16:00:00Z')), '정산서_20261221.zip')
})

test('changedFields: 바뀐 칸만 남긴다, 안 바뀌면 빈 객체', () => {
  const base = { cardNumber: '1234', vendorName: '식당', totalAmount: 11000 }
  assert.deepEqual(changedFields(base, { ...base }), {})
  assert.deepEqual(changedFields(base, { ...base, cardNumber: '5678' }), { cardNumber: '5678' })
  assert.deepEqual(changedFields(base, { ...base, totalAmount: 12000, vendorName: '식당' }), { totalAmount: 12000 })
})
