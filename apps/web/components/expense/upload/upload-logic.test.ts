import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  rejectReason, mergeFiles, describeScanError, itemFromScan, failedItem, markDuplicates, mergeAdded,
  replaceRetried, computeTotals, hasServiceCharge, sortItems, missingExpenseCount, buildSettlementInput,
  deselectFiles, includeDuplicates, serializeDraft, parseDraft, runPool, filenameFromDisposition, imageUrl,
  totalMegabytes, dateWithDay, money, DRAFT_MAX_AGE_MS, MAX_FILE_BYTES, type ScanItem,
  fileKey, conflictClientIds, draftKeyFor, uploadPlan, fitWithin, jpgName, UPLOAD_BODY_LIMIT_BYTES, DRAFT_KEY,
  fitWidth, pdfPageScale, stackedSize, PDF_MAX_PAGES, withTimeout, HEIC_CONVERT_TIMEOUT_MS,
  scanEndpoint, ocrFieldsChanged, markEdited, needsRescanConfirm, rescanSource, applyRescan,
  budgetDenialOf, budgetHoldUntil, nextBudgetHold, waitSecondsLeft, createScanHold, retimeWaiting,
  BUDGET_WAIT_MARGIN_MS, BUDGET_WAIT_MAX_MS, BUDGET_MAX_WAITS, type ScanClock, type ProgressItem,
  isSavedDuplicate, SAVED_DUPLICATE,
} from './upload-logic.ts'
import { UPLOAD_LIMIT, UPLOAD_ZONE, SCAN_PROGRESS } from '../../../lib/terms/expense-upload.ts'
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
  assert.match(describeScanError({ kind: 'http', status: 502 }), /서버가 영수증을 처리하지 못했습니다/)
  assert.doesNotMatch(describeScanError({ kind: 'http', status: 502 }), /502/)
  assert.match(describeScanError({ kind: 'http', status: 418 }), /^영수증을 처리하지 못했습니다/)
  assert.doesNotMatch(describeScanError({ kind: 'http', status: 418 }), /418/)
  for (const s of [describeScanError({ kind: 'network' }), describeScanError({ kind: 'timeout' })]) assert.ok(!s.includes(EM_DASH))
})

test('같은 업로드 안의 같은 이미지는 앞 파일명으로, 서버 중복은 그대로, 중복은 선택 해제', () => {
  const out = markDuplicates([item('a.png'), item('b.png'), item('c.png', { imageHash: 'h2', totalAmount: 22000, duplicateOf: '저장된 정산 내역' }), failedItem('d.png', '실패')])
  assert.deepEqual(out.map((r) => [r.duplicateOf, r.selected]), [[null, true], ['a.png', false], ['저장된 정산 내역', false], [null, false]])
})

test('저장된 중복: 정산서에 든 영수증과 정산서 없이 저장한 영수증을 둘 다 잡는다', () => {
  const service = readFileSync(new URL('../../../lib/expense/service.ts', import.meta.url), 'utf8')
  // 서버가 싣는 표지와 화면이 알아보는 표지가 같아야 한다, 다르면 저장된 중복이 「같은 파일」로 보인다
  assert.match(service, new RegExp(`const SAVED_DUPLICATE = '${SAVED_DUPLICATE}'`))
  // 판정 질의가 settlement_id 로 거르면 정산서 없는 영수증을 놓친다
  const fn = /async function savedDuplicateOf[\s\S]*?\n}\n/.exec(service)?.[0] ?? ''
  assert.ok(fn.includes('from(RECEIPTS)'), '저장된 중복 판정 질의를 못 찾았다')
  assert.ok(!fn.includes('settlement_id'), '저장된 중복 판정이 정산서 유무로 거른다')
  const dup = /async function findDuplicateReceipts[\s\S]*?\n}\n/.exec(service)?.[0] ?? ''
  assert.ok(dup.includes('from(RECEIPTS)') && !dup.includes('settlement_id'), '저장 409 판정이 정산서 유무로 거른다')

  const out = markDuplicates([item('a.png', { duplicateOf: SAVED_DUPLICATE }), item('b.png', { imageHash: 'h9', totalAmount: 1 })])
  assert.equal(isSavedDuplicate(out[0].duplicateOf), true)
  assert.equal(out[0].selected, false)
  assert.equal(isSavedDuplicate(out[1].duplicateOf), false)
  assert.equal(isSavedDuplicate('a.png'), false)
})

test('추가 파일: 있는 파일명은 빼고 있던 줄과 같은 이미지는 중복', () => {
  const prev = markDuplicates([item('a.png')])
  const out = mergeAdded(prev, [item('a.png'), item('z.png'), item('y.png', { imageHash: 'h9', totalAmount: 9000 })])
  assert.deepEqual(out.map((r) => [r.filename, r.duplicateOf]), [['a.png', null], ['z.png', 'a.png'], ['y.png', null]])
})

test('다시 시도한 줄은 파일명 자리에 끼운다', () => {
  const prev = [item('a.png'), failedItem('b.png', 'x')]
  const out = replaceRetried(prev, [item('b.png', { imageHash: 'h3', totalAmount: 3000 })])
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

test('줄 키: 이름이 같아도 크기나 수정 시각이 다르면 다른 줄', () => {
  const a = { name: 'IMG_0001.jpg', size: 10, type: 'image/jpeg', lastModified: 1 }
  const b = { ...a, lastModified: 2 }
  assert.notEqual(fileKey(a), fileKey(b))
  assert.equal(mergeFiles([a], [b]).files.length, 2)
  assert.equal(mergeFiles([a], [{ ...a }]).files.length, 1)
})

test('같은 이름 두 파일: 추가 다시시도 선택해제가 서로를 건드리지 않는다', () => {
  const one = itemFromScan('IMG.jpg', scan({ imageHash: 'h1' }), 'IMG.jpg::10::1')
  const two = failedItem('IMG.jpg', '실패', 'IMG.jpg::20::2')
  // 추가: 이름이 같아도 clientId 가 다르면 붙는다
  assert.equal(mergeAdded([one], [two]).length, 2)
  assert.equal(mergeAdded([one], [{ ...one }]).length, 1)
  // 다시 시도: 실패한 줄만 바뀐다
  const retried = replaceRetried([one, two], [itemFromScan('IMG.jpg', scan({ imageHash: 'h2', totalAmount: 2000 }), 'IMG.jpg::20::2')])
  assert.deepEqual(retried.map((r) => [r.clientId, r.imageHash, Boolean(r.error)]), [['IMG.jpg::10::1', 'h1', false], ['IMG.jpg::20::2', 'h2', false]])
  // 409: 보낸 본문의 순번으로 찾아 그 줄만 푼다
  const ids = conflictClientIds(retried, [{ index: 1, filename: 'IMG.jpg' }])
  assert.deepEqual(ids, ['IMG.jpg::20::2'])
  assert.deepEqual(deselectFiles(retried, ids).map((r) => r.selected), [true, false])
})

test('옛 초안(clientId 없음)은 파일명을 키로 되살린다', () => {
  const legacy = JSON.stringify({ results: [{ filename: 'a.png', vendorName: 'x' }], savedAt: 10 })
  assert.equal(parseDraft(legacy, 20)?.[0].clientId, 'a.png')
})

test('초안 키는 사용자 id 를 붙이고, 모르면 보관하지 않는다', () => {
  assert.equal(draftKeyFor('u1'), `${DRAFT_KEY}:u1`)
  assert.equal(draftKeyFor(null), null)
  assert.equal(draftKeyFor(''), null)
})

test('올리기 전 할 일: HEIC 는 크기와 상관없이 JPG 로, 4MB 넘는 사진은 줄이고 PDF 는 JPG 로', () => {
  const big = UPLOAD_BODY_LIMIT_BYTES + 1
  assert.deepEqual(uploadPlan({ name: 'a.png', size: UPLOAD_BODY_LIMIT_BYTES, type: 'image/png' }), { kind: 'as-is' })
  assert.deepEqual(uploadPlan({ name: 'a.pdf', size: UPLOAD_BODY_LIMIT_BYTES, type: 'application/pdf' }), { kind: 'as-is' })
  for (const [name, type] of [['a.png', 'image/png'], ['a.jpg', 'image/jpeg'], ['a.webp', 'image/webp'], ['a.webp', '']]) {
    assert.deepEqual(uploadPlan({ name, size: big, type }), { kind: 'downscale' }, name)
  }
  // Chrome 은 HEIC 를 그리지 못하므로 작은 HEIC 도 바꾼다, 확장자만 있고 형식이 비어도 같다
  for (const [name, type, size] of [['a.heic', 'image/heic', 10], ['a.heif', 'image/heif', big], ['IMG_1.HEIC', '', 10]] as const) {
    assert.deepEqual(uploadPlan({ name, size, type }), { kind: 'heic-to-jpeg' }, name)
  }
  for (const [name, type] of [['a.pdf', 'application/pdf'], ['a.PDF', '']]) {
    assert.deepEqual(uploadPlan({ name, size: big, type }), { kind: 'pdf-to-jpeg' }, name)
  }
  assert.deepEqual(uploadPlan({ name: 'a.gif', size: big, type: 'image/gif' }), { kind: 'reject', reason: UPLOAD_LIMIT.shrinkFailed })
  for (const msg of [UPLOAD_LIMIT.shrinkFailed, UPLOAD_LIMIT.heicFailed, UPLOAD_LIMIT.pdfFailed, UPLOAD_LIMIT.pdfShrinkFailed, UPLOAD_LIMIT.pdfTooManyPages(PDF_MAX_PAGES)]) {
    assert.ok(!msg.includes(EM_DASH), msg)
    assert.ok(!msg.includes('!'), msg)
  }
})

test('크기 안내는 실제 상한과 같다: 받는 상한 15MB, 그대로 보내는 상한 4MB', () => {
  assert.ok(UPLOAD_ZONE.accepts.includes(`${MAX_FILE_BYTES / 1024 / 1024}MB`), UPLOAD_ZONE.accepts)
  assert.ok(UPLOAD_ZONE.rejectedSize.includes(`${MAX_FILE_BYTES / 1024 / 1024}MB`))
  const bodyMb = `${UPLOAD_BODY_LIMIT_BYTES / 1024 / 1024}MB`
  for (const msg of [UPLOAD_LIMIT.shrinkFailed, UPLOAD_LIMIT.pdfFailed, UPLOAD_LIMIT.pdfShrinkFailed, UPLOAD_LIMIT.pdfTooManyPages(PDF_MAX_PAGES)]) {
    assert.ok(msg.includes(bodyMb), msg)
  }
  assert.ok(UPLOAD_LIMIT.pdfTooManyPages(PDF_MAX_PAGES).includes(`${PDF_MAX_PAGES}쪽`))
})

test('PDF 쪽 그리기: 2배, 폭 상한, 이어 붙인 판 크기, 폭 기준 줄이기', () => {
  assert.equal(pdfPageScale(595), 2)
  assert.equal(pdfPageScale(1600), 1)
  assert.equal(pdfPageScale(0), 2)
  assert.deepEqual(stackedSize([{ width: 1190.4, height: 1684 }, { width: 1000, height: 500.6 }]), { width: 1190, height: 2185 })
  assert.deepEqual(fitWidth(2400, 12000), { width: 1200, height: 6000 })
  assert.deepEqual(fitWidth(1000, 9000), { width: 1000, height: 9000 })
})

test('한 번에 올린 파일 안: 사진이 달라도 사용일시와 총액이 같으면 중복', () => {
  const out = markDuplicates([
    item('a.jpg', { imageHash: 'h1' }),
    item('b.jpg', { imageHash: 'h2' }),
    item('c.jpg', { imageHash: 'h3', totalAmount: 12000 }),
    item('d.jpg', { imageHash: 'h4', useDate: '2026.11.04.12:00:00' }),
  ])
  assert.deepEqual(out.map((r) => r.duplicateOf), [null, 'a.jpg', null, null])
  assert.deepEqual(out.map((r) => r.selected), [true, false, true, true])
  // 해시가 없어도 (서버가 못 준 경우) 내용 키로 잡는다
  const noHash = markDuplicates([item('x.png', { imageHash: '' }), item('y.png', { imageHash: '' })])
  assert.deepEqual(noHash.map((r) => r.duplicateOf), [null, 'x.png'])
  // 사용일시를 못 읽은 줄은 내용 키를 만들지 않는다, 금액만 같다고 묶지 않는다
  const noDate = markDuplicates([item('p.png', { imageHash: 'p', useDate: '' }), item('q.png', { imageHash: 'q', useDate: '' })])
  assert.deepEqual(noDate.map((r) => r.duplicateOf), [null, null])
})

test('줄이는 크기는 긴 변 2400px, 비율 유지, 작으면 그대로', () => {
  assert.deepEqual(fitWithin(4800, 3600), { width: 2400, height: 1800 })
  assert.deepEqual(fitWithin(3000, 6000), { width: 1200, height: 2400 })
  assert.deepEqual(fitWithin(1200, 800), { width: 1200, height: 800 })
})

test('줄인 사진 이름은 앞부분을 지키고 .jpg', () => {
  assert.equal(jpgName('영수증 1.PNG'), '영수증 1.jpg')
  assert.equal(jpgName('a.b.webp'), 'a.b.jpg')
  assert.equal(jpgName('noext'), 'noext.jpg')
})

test('다시 읽기는 같은 창구에 ?fresh=1 을 붙여 저장된 판독을 건너뛴다', () => {
  assert.equal(scanEndpoint(), '/api/expense/scan')
  assert.equal(scanEndpoint(false), '/api/expense/scan')
  assert.equal(scanEndpoint(true), '/api/expense/scan?fresh=1')
})

test('판독 칸을 고치면 표시가 남고, 지출내역만 넣으면 남지 않는다', () => {
  const a = item('a.png')
  assert.equal(ocrFieldsChanged(a, { ...a, expenseDetail: '회식' }), false)
  assert.equal(markEdited(a, { ...a, expenseDetail: '회식' }).edited, false)
  assert.equal(ocrFieldsChanged(a, { ...a, totalAmount: 22000 }), true)
  const edited = markEdited(a, { ...a, vendorName: '다른 식당' })
  assert.equal(edited.edited, true)
  // 한 번 고친 표시는 그 뒤 바꾸지 않은 저장에도 남는다
  assert.equal(markEdited(edited, { ...edited }).edited, true)
})

test('고친 값이 있거나 편집 칸이 열려 있을 때만 덮기 전에 묻는다', () => {
  assert.equal(needsRescanConfirm({}, false), false)
  assert.equal(needsRescanConfirm({ edited: true }, false), true)
  assert.equal(needsRescanConfirm({ edited: false }, true), true)
})

test('다시 읽을 원래 파일은 줄 키로 찾고, 초안에서 되살린 줄은 없다', () => {
  const f = { name: 'a.png', size: 10, type: 'image/png', lastModified: 5 }
  const g = { name: 'a.png', size: 11, type: 'image/png', lastModified: 5 }
  assert.equal(rescanSource([f, g], fileKey(g)), g)
  assert.equal(rescanSource([f], 'a.png'), null)
  assert.equal(rescanSource([], fileKey(f)), null)
})

test('다시 읽은 값은 판독 칸만 바꾸고 사람이 넣은 칸과 줄 키는 그대로 둔다', () => {
  const old: ScanItem = { ...itemFromScan('a.png', scan(), 'k1'), vendorName: '고친 이름', edited: true, expenseDetail: '회식', attendees: '김', nationalProject: '과제A' }
  const other = itemFromScan('b.png', scan({ imageHash: 'h2', useDate: '2026.11.04.12:00:00' }), 'k2')
  const fresh = itemFromScan('a.png', scan({ vendorName: '새 식당', totalAmount: 33000, vat: 3000 }), 'k1')
  const next = applyRescan([old, other], 'k1', fresh)
  assert.equal(next.length, 2)
  assert.equal(next[0].clientId, 'k1')
  assert.equal(next[0].vendorName, '새 식당')
  assert.equal(next[0].totalAmount, 33000)
  assert.equal(next[0].expenseDetail, '회식')
  assert.equal(next[0].attendees, '김')
  assert.equal(next[0].nationalProject, '과제A')
  assert.equal(next[0].edited, false)
  assert.equal(next[0].duplicateOf, null)
  assert.equal(next[1], other)
})

test('다시 읽은 줄은 다른 줄과 중복을 다시 보고, 중복이 아니면 사용자 선택을 지킨다', () => {
  const a = itemFromScan('a.png', scan({ imageHash: 'h1' }), 'k1')
  const b = { ...itemFromScan('b.png', scan({ imageHash: 'h2', useDate: '2026.11.05.12:00:00' }), 'k2'), selected: false }
  // b 를 다시 읽었더니 a 와 같은 이미지
  const dup = applyRescan([a, b], 'k2', itemFromScan('b.png', scan({ imageHash: 'h1' }), 'k2'))
  assert.equal(dup[1].duplicateOf, 'a.png')
  assert.equal(dup[1].selected, false)
  // 중복이 아니면 사용자가 풀어 둔 선택을 그대로 둔다
  const kept = applyRescan([a, b], 'k2', itemFromScan('b.png', scan({ imageHash: 'h3', useDate: '2026.11.06.12:00:00' }), 'k2'))
  assert.equal(kept[1].duplicateOf, null)
  assert.equal(kept[1].selected, false)
  // 없는 줄 키면 그대로
  assert.deepEqual(applyRescan([a], 'zz', a), [a])
})


test('저장된 영수증을 두 형식으로 읽은 뒤 첫 줄을 다시 읽어도 서로를 가리키지 않고 저장 표시를 지킨다', () => {
  // 운영에 같은 내용이 저장돼 있다: r.jpg 는 서버가 저장된 중복으로, r.webp 는 같은 내용이라 r.jpg 와 동일로 선다
  const jpg = itemFromScan('r.jpg', scan({ imageHash: 'hj', duplicateOf: SAVED_DUPLICATE }), 'kj')
  const webp = itemFromScan('r.webp', scan({ imageHash: 'hw', duplicateOf: SAVED_DUPLICATE }), 'kw')
  const first = markDuplicates([jpg, webp])
  assert.equal(first[0].duplicateOf, SAVED_DUPLICATE)
  assert.equal(first[1].duplicateOf, 'r.jpg')
  // 첫 줄 다시 읽기, 서버는 다시 저장된 중복이라고 알린다
  const next = applyRescan(first, 'kj', itemFromScan('r.jpg', scan({ imageHash: 'hj', duplicateOf: SAVED_DUPLICATE }), 'kj'))
  assert.equal(next[0].duplicateOf, SAVED_DUPLICATE)
  assert.equal(next[1].duplicateOf, 'r.jpg')
  assert.equal(next[0].selected, false)
})


// ── AI 한도 대기 (I04f) ─────────────────────────────────

test('한도 거절 판정: 429 와 reason 이 맞을 때만, 시각은 읽을 수 있을 때만', () => {
  const at = '2026-12-23T03:00:31.000Z'
  assert.deepEqual(budgetDenialOf(429, { error: 'x', reason: 'per_minute', retryAt: at }), { reason: 'per_minute', retryAtMs: Date.parse(at) })
  assert.deepEqual(budgetDenialOf(429, { error: 'x', reason: 'daily', retryAt: 'bad' }), { reason: 'daily', retryAtMs: null })
  // 예전 모양(400 과 문구만)이나 다른 429 는 한도 거절로 안 본다
  assert.equal(budgetDenialOf(400, { error: 'AI 분당 한도', reason: 'per_minute', retryAt: at }), null)
  assert.equal(budgetDenialOf(429, { error: 'x' }), null)
  assert.equal(budgetDenialOf(429, { error: 'x', reason: 'disabled' }), null)
  assert.equal(budgetDenialOf(429, null), null)
})

test('분당 한도만 기다린다, 하루 한도는 기다리지 않고 실패로 둔다', () => {
  const now = 1_000_000
  assert.equal(budgetHoldUntil({ reason: 'per_minute', retryAtMs: now + 31_000 }, now), now + 31_000 + BUDGET_WAIT_MARGIN_MS)
  assert.equal(budgetHoldUntil({ reason: 'daily', retryAtMs: now + 3_600_000 }, now), null)
  assert.equal(budgetHoldUntil(null, now), null)
  assert.equal(budgetHoldUntil(undefined, now), null)
})

test('기다림은 시각이 지났으면 여유만큼, 시각이 없으면 60초, 아무리 길어도 상한까지', () => {
  const now = 5_000_000
  assert.equal(budgetHoldUntil({ reason: 'per_minute', retryAtMs: now - 5_000 }, now), now + BUDGET_WAIT_MARGIN_MS)
  assert.equal(budgetHoldUntil({ reason: 'per_minute', retryAtMs: null }, now), now + 60_000 + BUDGET_WAIT_MARGIN_MS)
  assert.equal(budgetHoldUntil({ reason: 'per_minute', retryAtMs: now + 10 * 60_000 }, now), now + BUDGET_WAIT_MAX_MS)
})

test('다시 보내는 횟수에 상한이 있다, 넘으면 서버 문구로 실패한다', () => {
  const d = { reason: 'per_minute' as const, retryAtMs: 2_000 }
  assert.notEqual(nextBudgetHold(d, 0, 1_000), null)
  assert.notEqual(nextBudgetHold(d, BUDGET_MAX_WAITS - 1, 1_000), null)
  assert.equal(nextBudgetHold(d, BUDGET_MAX_WAITS, 1_000), null)
})

test('남은 초는 올림하고 지나면 0', () => {
  assert.equal(waitSecondsLeft(10_500, 10_000), 1)
  assert.equal(waitSecondsLeft(41_000, 10_000), 31)
  assert.equal(waitSecondsLeft(9_000, 10_000), 0)
})

function fakeClock(start = 0): ScanClock & { t: number; slept: number[] } {
  const c = {
    t: start,
    slept: [] as number[],
    now: () => c.t,
    sleep: async (ms: number) => { c.slept.push(ms); c.t += ms },
  }
  return c
}

test('★ 멈춤은 흐름에 하나: 가장 늦은 시각만 지키고, 기다리는 사이 늘어나면 늘어난 만큼 더 기다린다', async () => {
  const clock = fakeClock(0)
  const seen: number[] = []
  const hold = createScanHold((u) => seen.push(u), clock)
  hold.hold(30_000)
  hold.hold(20_000) // 앞선 줄보다 이른 시각은 무시한다
  assert.equal(hold.until(), 30_000)
  assert.deepEqual(seen, [30_000])

  const realSleep = clock.sleep
  let extended = false
  clock.sleep = async (ms: number) => {
    await realSleep(ms)
    if (!extended) { extended = true; hold.hold(45_000) } // 기다리는 동안 다른 줄이 또 걸렸다
  }
  await hold.wait()
  assert.equal(clock.t, 45_000, '늘어난 시각까지 기다려야 한다')
  assert.deepEqual(seen, [30_000, 45_000])
})

test('★ 취소하면 기다리던 줄이 바로 돌아온다', async () => {
  const clock = fakeClock(0)
  const hold = createScanHold(undefined, clock)
  hold.hold(60_000)
  const ctrl = new AbortController()
  ctrl.abort()
  await hold.wait(ctrl.signal)
  assert.equal(clock.t, 0, '취소된 뒤에도 기다렸다')
})

test('진짜 시계의 기다림도 취소 신호를 듣는다', async () => {
  const hold = createScanHold()
  hold.hold(Date.now() + 60_000)
  const ctrl = new AbortController()
  const started = Date.now()
  setTimeout(() => ctrl.abort(), 20)
  await hold.wait(ctrl.signal)
  assert.ok(Date.now() - started < 5_000, '취소 단추가 대기 중에 안 듣는다')
})

test('멈춤 시각이 바뀌면 기다리는 줄만 새 시각을 따른다', () => {
  const rows: ProgressItem[] = [
    { filename: 'a', status: 'waiting', waitUntil: 1 },
    { filename: 'b', status: 'processing' },
    { filename: 'c', status: 'done' },
  ]
  const out = retimeWaiting(rows, 99)
  assert.equal(out[0].waitUntil, 99)
  assert.equal(out[1].waitUntil, undefined)
  assert.equal(rows[0].waitUntil, 1, '원래 배열을 고치면 안 된다')
})

test('대기 문구: 긴 줄표 없이 남은 초를 말하고, 0초면 다시 보내는 중', () => {
  assert.equal(SCAN_PROGRESS.waiting(31), 'AI 분당 한도 때문에 31초 기다리는 중')
  assert.equal(SCAN_PROGRESS.waiting(0), '다시 보내는 중')
  assert.ok(!SCAN_PROGRESS.waiting(5).includes(EM_DASH))
})

test('HEIC 변환은 제한 시간 안에 끝나지 않으면 그 줄만 실패로 끝나고 다른 줄은 이어 간다 (I04g)', async () => {
  assert.equal(HEIC_CONVERT_TIMEOUT_MS, 60_000)
  assert.equal(await withTimeout(Promise.resolve('jpg'), 50, null), 'jpg')
  const never = new Promise<string>(() => {})
  assert.equal(await withTimeout(never, 10, null), null)
  await assert.rejects(withTimeout(Promise.reject(new Error('x')), 50, null))
  // 멈춘 변환 하나가 같은 자리를 기다리는 줄을 막지 않는다
  const files = ['a.heic', 'b.jpg', 'c.jpg']
  const out = await runPool(files, async (name) => {
    const work = name.endsWith('.heic') ? new Promise<string>(() => {}) : Promise.resolve(name)
    return (await withTimeout(work, 10, null)) ?? UPLOAD_LIMIT.heicFailed
  }, { concurrency: 1 })
  assert.deepEqual(out, [UPLOAD_LIMIT.heicFailed, 'b.jpg', 'c.jpg'])
})

test('HEIC 변환기는 eval 없는 판을 쓰고 제한 시간을 건다 (운영 CSP 에 unsafe-eval 이 없다, I04g)', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const client = readFileSync(join(here, 'api-client.ts'), 'utf8')
  assert.match(client, /import\('heic-to\/csp'\)/, 'heic-to 의 csp 판을 불러야 한다')
  assert.ok(!client.includes('heic2any'), 'heic2any 는 new Function 을 써서 운영 CSP 에 막힌다')
  assert.match(client, /withTimeout<[^>]*>\(convertHeic\(file\), HEIC_CONVERT_TIMEOUT_MS/, '변환에 제한 시간이 걸려야 한다')
  const dist = readFileSync(createRequire(import.meta.url).resolve('heic-to/csp'), 'utf8')
  assert.equal((dist.match(/new Function/g) ?? []).length, 0, '변환기 꾸러미에 new Function 이 있다')
  assert.equal((dist.match(/(^|[^\w.$])eval\(/g) ?? []).length, 0, '변환기 꾸러미에 eval 이 있다')
})
