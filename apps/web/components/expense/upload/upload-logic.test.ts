import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  rejectReason, mergeFiles, describeScanError, itemFromScan, failedItem, markDuplicates, mergeAdded,
  replaceRetried, computeTotals, hasServiceCharge, sortItems, missingExpenseCount, buildSettlementInput,
  deselectFiles, includeDuplicates, serializeDraft, parseDraft, runPool, filenameFromDisposition, imageUrl,
  totalMegabytes, dateWithDay, money, DRAFT_MAX_AGE_MS, MAX_FILE_BYTES, type ScanItem,
} from './upload-logic.ts'
import type { ReceiptScanResult } from '../../../lib/expense/types.ts'

const EM_DASH = String.fromCharCode(0x2014)

const scan = (over: Partial<ReceiptScanResult> = {}): ReceiptScanResult => ({
  filename: 'a.png', useDate: '2026.11.03.12:00:00', vendorName: '식당', businessNumber: '1234567890',
  totalAmount: 11000, vat: 1000, serviceCharge: 0, vatCalculated: false, cardType: '개인카드', cardNumber: '1234',
  transportFrom: null, transportTo: null, imageHash: 'h1', duplicateOf: null, cached: false, ...over,
})
const item = (name: string, over: Partial<ReceiptScanResult> = {}): ScanItem => itemFromScan(name, scan(over))

test('받는 형식과 크기: PNG JPG PDF WEBP HEIC, 서버와 같은 15MB 까지', () => {
  assert.equal(rejectReason({ name: 'a.png', size: 10, type: 'image/png' }), null)
  assert.equal(rejectReason({ name: 'a.JPG', size: 10, type: 'image/jpeg' }), null)
  assert.equal(rejectReason({ name: 'a.pdf', size: 10, type: 'application/pdf' }), null)
  assert.equal(rejectReason({ name: 'a.heic', size: 10, type: 'image/heic' }), null)
  assert.equal(rejectReason({ name: 'a.webp', size: 10, type: 'image/webp' }), null)
  assert.match(rejectReason({ name: 'a.gif', size: 10, type: 'image/gif' }) ?? '', /PNG, JPG, PDF/)
  assert.equal(MAX_FILE_BYTES, 15 * 1024 * 1024)
  assert.equal(rejectReason({ name: 'a.png', size: MAX_FILE_BYTES, type: 'image/png' }), null)
  assert.match(rejectReason({ name: 'a.png', size: MAX_FILE_BYTES + 1, type: 'image/png' }) ?? '', /15MB/)
})

test('같은 이름과 크기의 파일은 다시 넣지 않는다', () => {
  const a = { name: 'a.png', size: 1, type: 'image/png' }
  const r = mergeFiles([a], [a, { ...a, size: 2 }, { name: 'x.txt', size: 1, type: 'text/plain' }])
  assert.equal(r.files.length, 2)
  assert.equal(r.rejected.length, 1)
  assert.equal(totalMegabytes([{ name: 'a', size: 1024 * 1024 * 1.5, type: '' }]), '1.5')
})

test('실패 사유: 서버 사유가 먼저, 상태별 문구, 화면 말에 긴 줄표가 없다', () => {
  assert.equal(describeScanError({ kind: 'http', status: 422, serverError: '읽을 수 없는 이미지' }), '읽을 수 없는 이미지')
  assert.match(describeScanError({ kind: 'timeout' }), /200초/)
  assert.match(describeScanError({ kind: 'http', status: 413 }), /15MB/)
  assert.match(describeScanError({ kind: 'http', status: 401 }), /로그인/)
  assert.match(describeScanError({ kind: 'http', status: 502 }), /502/)
  assert.match(describeScanError({ kind: 'http', status: 418 }), /HTTP 418/)
  for (const s of [describeScanError({ kind: 'network' }), describeScanError({ kind: 'timeout' })]) assert.ok(!s.includes(EM_DASH))
})

test('같은 업로드 안의 같은 이미지는 앞 파일명으로, 서버 중복은 그대로, 중복은 선택 해제', () => {
  const out = markDuplicates([item('a.png'), item('b.png'), item('c.png', { imageHash: 'h2', duplicateOf: '저장된 정산 내역' }), failedItem('d.png', '실패')])
  assert.deepEqual(out.map((r) => [r.duplicateOf, r.selected]), [[null, true], ['a.png', false], ['저장된 정산 내역', false], [null, false]])
})

test('추가 파일: 있는 파일명은 빼고 있던 줄과 같은 이미지는 중복', () => {
  const prev = markDuplicates([item('a.png')])
  const out = mergeAdded(prev, [item('a.png'), item('z.png'), item('y.png', { imageHash: 'h9' })])
  assert.deepEqual(out.map((r) => [r.filename, r.duplicateOf]), [['a.png', null], ['z.png', 'a.png'], ['y.png', null]])
})

test('다시 시도한 줄은 파일명 자리에 끼운다', () => {
  const prev = [item('a.png'), failedItem('b.png', 'x')]
  const out = replaceRetried(prev, [item('b.png', { imageHash: 'h3' })])
  assert.equal(out[1].error, undefined)
  assert.equal(out[1].selected, true)
})

test('합계는 선택된 성공 줄만, 봉사료 열은 하나라도 있을 때', () => {
  const rows = [item('a.png'), item('b.png', { imageHash: 'x', serviceCharge: 500, totalAmount: 5500, vat: 500 }), { ...item('c.png', { imageHash: 'y' }), selected: false }]
  const t = computeTotals(rows)
  assert.deepEqual(t, { count: 2, okCount: 3, total: 16500, vat: 1500, service: 500, supply: 14500 })
  assert.equal(hasServiceCharge(rows), true)
  assert.equal(hasServiceCharge([item('a.png')]), false)
})

test('정렬: 공급가액 열은 총액으로, 날짜는 문자열 순', () => {
  const rows = [item('a', { totalAmount: 3, useDate: '2026.01.02' }), item('b', { totalAmount: 1, useDate: '2026.01.03' }), item('c', { totalAmount: 2, useDate: '2026.01.01' })]
  assert.deepEqual(sortItems(rows, 'supply', 'asc').map((r) => r.filename), ['b', 'c', 'a'])
  assert.deepEqual(sortItems(rows, 'useDate', 'desc').map((r) => r.filename), ['b', 'a', 'c'])
})

test('지출내역이 빈 선택 줄을 센다', () => {
  const rows = [{ ...item('a'), expenseDetail: ' ' }, { ...item('b', { imageHash: 'x' }), expenseDetail: '회식' }, { ...item('c', { imageHash: 'y' }), selected: false }]
  assert.equal(missingExpenseCount(rows), 1)
})

test('보낼 본문: 선택 줄만, 줄 값이 먼저, 공통 카드 구분은 첫 줄 것', () => {
  const rows = [
    { ...item('a', { cardType: '법인카드' }), expenseDetail: '회식', attendees: '홍길동' },
    { ...item('b', { imageHash: 'x' }), selected: false },
    failedItem('c', 'x'),
  ]
  const body = buildSettlementInput(rows, true, '해당사안없음')
  assert.equal(body.cardType, '법인카드')
  assert.equal(body.allowDuplicates, true)
  assert.equal(body.receipts.length, 1)
  assert.equal(body.receipts[0].originalFilename, 'a')
  assert.equal(body.receipts[0].nationalProject, '해당사안없음')
  assert.equal(body.receipts[0].imageHash, 'h1')
})

test('중복 제외와 그래도 포함', () => {
  const rows = markDuplicates([item('a'), item('b')])
  assert.equal(includeDuplicates(rows)[1].selected, true)
  assert.equal(deselectFiles(rows, ['a'])[0].selected, false)
})

test('초안은 24시간 보존, 깨졌거나 비면 버린다', () => {
  const now = 1_000_000_000
  const raw = serializeDraft([item('a')], now)
  assert.equal(parseDraft(raw, now + 1000)?.length, 1)
  assert.equal(parseDraft(raw, now + DRAFT_MAX_AGE_MS + 1), null)
  assert.equal(parseDraft('{', now), null)
  assert.equal(parseDraft(serializeDraft([], now), now), null)
  assert.equal(parseDraft(null, now), null)
})

test('동시 처리: 넷씩, 순서 유지, 취소하면 다음 파일부터 멈춘다', async () => {
  let running = 0
  let peak = 0
  const files = Array.from({ length: 10 }, (_, i) => i)
  const out = await runPool(files, async (f) => {
    running++
    peak = Math.max(peak, running)
    await new Promise((r) => setTimeout(r, 5 + (10 - f)))
    running--
    return f * 2
  }, { concurrency: 4 })
  assert.equal(peak, 4)
  assert.deepEqual(out, files.map((f) => f * 2))

  let cancelled = false
  const partial = await runPool(files, async (f) => { if (f === 1) cancelled = true; return f }, { concurrency: 2, isCancelled: () => cancelled })
  assert.ok(partial.length < files.length)
})

test('내려받은 파일 이름: filename* 을 먼저 읽는다', () => {
  const enc = encodeURIComponent('정산서.xlsx')
  assert.equal(filenameFromDisposition(`attachment; filename="a.xlsx"; filename*=UTF-8''${enc}`), '정산서.xlsx')
  assert.equal(filenameFromDisposition('attachment; filename="b.zip"'), 'b.zip')
  assert.equal(filenameFromDisposition(null), null)
})

test('날짜 옆 요일과 주말, 금액 쉼표', () => {
  assert.deepEqual(dateWithDay('2026.11.21.10:00:00'), { text: '2026.11.21(토)', weekend: true })
  assert.deepEqual(dateWithDay('2026.11.23'), { text: '2026.11.23(월)', weekend: false })
  assert.deepEqual(dateWithDay(''), { text: '', weekend: false })
  assert.equal(money(1234567), '1,234,567')
  assert.equal(money(5000, true), '5,000원')
})

test('이미지 주소는 안전한 해시만', () => {
  assert.equal(imageUrl('abc123'), '/api/expense/images/abc123')
  assert.equal(imageUrl('../x'), null)
  assert.equal(imageUrl(null), null)
})
