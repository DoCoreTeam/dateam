// 정산서 없이 저장한 영수증(settlement_id null)과 저장한 영수증으로 정산서 만들기의 값 검사 (PLAN.expense5 I02)
//
// service.ts 는 server-only 라 시험이 못 연다. 그래서 null 을 다루는 판정은 service-shape 의 순수 함수로 빼고 여기서 본다
// deleteReceipt 의 「null 이면 그 한 장만」은 질의를 부르는 자리라 소스로 본다

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ExpenseError, MAX_RECEIPTS_PER_SETTLEMENT,
  checkSavedForSettlement, hashesBySettlement, ownerNameOf, readSettlementInput, readSettlementRequest, toReceiptRow,
  type ReceiptDbRow, type SettlementDbRow,
} from './service-shape.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v: unknown): boolean => typeof v === 'string' && UUID_RE.test(v)
const ID1 = '11111111-1111-4111-8111-111111111111'
const ID2 = '22222222-2222-4222-8222-222222222222'
const RECEIPT = { useDate: '2026.12.24.10:00:00', vendorName: '가게', totalAmount: 11000, vat: 1000 }

function statusOf(fn: () => unknown): number | null {
  try {
    fn()
    return null
  } catch (e) {
    return e instanceof ExpenseError ? e.status : -1
  }
}

const SETTLEMENT: SettlementDbRow = {
  id: ID2, user_name: '김정산', card_type: '개인카드', card_number: '', national_project: '해당사안없음',
  expense_detail: '회의', attendees: '', total_receipts: 1, file_id: 'f', excel_filename: 'a.xlsx', zip_filename: 'a.zip',
  created_at: '2026-12-24T00:00:00Z',
}

function row(over: Partial<ReceiptDbRow> = {}): ReceiptDbRow {
  return {
    id: ID1, settlement_id: null, original_filename: 'a.png', renamed_filename: '20261224_김정산_01.png',
    use_date: '2026.12.24.10:00:00', vendor_name: '가게', business_number: '', total_amount: '11000', vat: '1000',
    service_charge: 0, card_type: '개인카드', card_number: '', transport_from: null, transport_to: null,
    image_hash: null, expense_detail: '', attendees: '', national_project: '', created_at: '2026-12-24T00:00:00Z',
    expense_settlements: null, ...over,
  }
}

test('receiptIds 와 receipts 를 함께 주면 400', () => {
  assert.equal(statusOf(() => readSettlementRequest({ receipts: [RECEIPT], receiptIds: [ID1] }, isUuid)), 400)
})

test('receiptIds 가 비었거나 uuid 가 아니거나 상한을 넘으면 400', () => {
  assert.equal(statusOf(() => readSettlementRequest({ receiptIds: [] }, isUuid)), 400)
  assert.equal(statusOf(() => readSettlementRequest({ receiptIds: ['abc'] }, isUuid)), 400)
  assert.equal(statusOf(() => readSettlementRequest({ receiptIds: [ID1, 7] }, isUuid)), 400)
  const many = Array.from({ length: MAX_RECEIPTS_PER_SETTLEMENT + 1 }, () => ID1)
  assert.equal(statusOf(() => readSettlementRequest({ receiptIds: many }, isUuid)), 400)
})

test('receiptIds 는 겹친 id 를 하나로, receipts 만 주면 예전과 같다', () => {
  assert.deepEqual(readSettlementRequest({ receiptIds: [ID1, ID1, ID2] }, isUuid), { kind: 'saved', ids: [ID1, ID2] })
  const r = readSettlementRequest({ receipts: [RECEIPT] }, isUuid)
  assert.equal(r.kind, 'receipts')
  assert.equal(r.kind === 'receipts' ? r.input.receipts.length : 0, 1)
})

test('정산서 없이 저장하는 본문에 receiptIds 를 섞으면 400', () => {
  assert.equal(statusOf(() => readSettlementInput({ receipts: [RECEIPT], receiptIds: [ID1] })), 400)
  assert.equal(readSettlementInput({ receipts: [RECEIPT] }).receipts.length, 1)
})

test('이미 정산서에 든 영수증이 있으면 409, 지출내역이 비면 400, 다 갖추면 통과', () => {
  assert.equal(statusOf(() => checkSavedForSettlement([row({ settlement_id: ID2, expense_detail: '회의' })])), 409)
  assert.equal(statusOf(() => checkSavedForSettlement([row({ expense_detail: '회의' }), row({ expense_detail: '  ' })])), 400)
  assert.equal(statusOf(() => checkSavedForSettlement([row({ expense_detail: '회의' })])), null)
})

test('toReceiptRow: 정산서 없으면 settlementId null 이고 이름은 넘긴 본인 이름', () => {
  const unsettled = toReceiptRow(row(), new Set(), '김정산')
  assert.equal(unsettled.settlementId, null)
  assert.equal(unsettled.userName, '김정산')
  const settled = toReceiptRow(row({ settlement_id: ID2, expense_settlements: SETTLEMENT }), new Set(), '다른이름')
  assert.equal(settled.settlementId, ID2)
  assert.equal(settled.userName, '김정산', '정산서가 있으면 정산서의 이름이 먼저')
})

test('ownerNameOf: 첫 줄이 미생성이어도 정산서 든 줄의 이름을 찾고, 모두 미생성이면 null', () => {
  assert.equal(ownerNameOf([row(), row({ settlement_id: ID2, expense_settlements: [SETTLEMENT] })]), '김정산')
  assert.equal(ownerNameOf([row(), row()]), null)
})

test('hashesBySettlement: 정산서 없는 영수증은 같은 정산서 후보로 묶지 않는다', () => {
  const map = hashesBySettlement([
    { settlement_id: null, image_hash: 'a' },
    { settlement_id: null, image_hash: 'b' },
    { settlement_id: ID2, image_hash: 'a' },
  ])
  assert.deepEqual([...map.keys()], [ID2])
  assert.deepEqual([...(map.get(ID2) ?? [])], ['a'])
})

test('service.ts 가 null 을 다룬다: 지우기는 그 한 장만, 붙이기는 is null 조건, 실패하면 되돌림', () => {
  const src = readFileSync(new URL('./service.ts', import.meta.url), 'utf8')
  const del = src.slice(src.indexOf('export async function deleteReceipt'), src.indexOf('// ── 정산서 만들기'))
  assert.match(del, /if \(!cur\.settlement_id\) return/, '정산서 없는 영수증을 지울 때 eq null 로 세지 않는다')
  assert.ok(del.indexOf('if (!cur.settlement_id) return') < del.indexOf(".eq('settlement_id'"), '세기 전에 끝낸다')
  assert.match(src, /\.update\(\{ settlement_id: settlementId \}\)\s*\.in\('id', part\)\.is\('settlement_id', null\)/, '붙이기가 is null 조건이 아니다')
  assert.match(src, /if \(attached !== ids\.length\) \{[\s\S]*?await undoAttach\(db, settlement\.id\)/, '모자랄 때 되돌리지 않는다')
  assert.match(src, /const bySettlement = hashesBySettlement\(found\)/, '같은 정산서 찾기가 null 을 거르지 않는다')
  assert.match(src, /ownerNameOf\(sorted\)/, '즉석 정산서 이름이 첫 줄 정산서만 본다')
})
