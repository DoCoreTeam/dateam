// 영수증 정산의 쓰기 권한과 거른 결과 전체 받기 배선 (PLAN.expense2 I04e)
//
// 화면은 단추를 끄기만 하고 막는 것은 창구다(LOOP.md 7절 S2, 9절 F-8).
// 그래서 두 쪽을 함께 본다. 화면 세 곳이 창구와 같은 판정(canWrite('/expense'))을 받아 쓰는가,
// 쓰기 창구 넷이 그 판정으로 403 을 돌려주는가

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const WEB = new URL('../../../', import.meta.url)
const read = (p: string) => readFileSync(new URL(p, WEB), 'utf8')

const PAGES = [
  'app/(member)/expense/page.tsx',
  'app/(member)/expense/receipts/page.tsx',
  'app/(member)/expense/upload/page.tsx',
]

const WRITE_ROUTES = [
  'app/api/expense/receipts/[id]/route.ts',
  'app/api/expense/receipts/route.ts',
  'app/api/expense/settlements/route.ts',
  'app/api/expense/scan/route.ts',
]

test('화면 세 곳은 창구와 같은 판정을 서버에서 읽는다', () => {
  for (const p of PAGES) {
    const src = read(p)
    assert.match(src, /from '@\/lib\/access\/guard'/, `${p}: 판정을 guard 에서 안 가져온다`)
    assert.match(src, /await canWrite\(EXPENSE_HREF\)/, `${p}: canWrite(EXPENSE_HREF) 를 안 읽는다`)
    assert.ok(!src.includes("'use client'"), `${p}: 판정은 서버 컴포넌트가 읽는다`)
  }
  assert.match(read(PAGES[1]), /<ReceiptsClient canWrite=\{canWriteExpense\} canExport=\{canExportExpense\} \/>/)
  assert.match(read(PAGES[2]), /<UploadClient canWrite=\{canWriteExpense\} \/>/)
})

test('받은 권한을 조건으로 쓴다, 받아만 두면 아무것도 안 끈다', () => {
  const list = read('components/expense/receipts/ReceiptsClient.tsx')
  assert.ok((list.match(/disabled=\{[^}]*!canWrite/g) ?? []).length >= 3, '선택 삭제와 리뷰 단추를 안 끈다')
  assert.match(list, /EXPENSE_LIST\.readOnlyNote/, '꺼진 이유를 안 보인다')
  const cols = read('components/expense/receipts/receipt-columns.tsx')
  assert.equal((cols.match(/disabled=\{!h\.canWrite\}/g) ?? []).length, 2, '줄의 수정 삭제 단추를 안 끈다')
  assert.match(read('components/expense/upload/UploadClient.tsx'), /if \(!canWrite\)/, '올리기 화면이 권한을 안 본다')
})

test('쓰기 창구는 화면과 따로 canWrite 로 막는다', () => {
  for (const p of WRITE_ROUTES) {
    const src = read(p)
    assert.match(src, /getUser\(\)/, `${p}: 로그인 확인이 없다`)
    assert.match(src, /if \(!\(await canWrite\(EXPENSE_HREF\)\)\) return NextResponse\.json\(\{ error: WRITE_DENIED \}, \{ status: 403 \}\)/, `${p}: canWrite 403 이 없다`)
  }
  // PATCH 와 DELETE 둘 다
  assert.equal((read(WRITE_ROUTES[0]).match(/await canWrite\(EXPENSE_HREF\)/g) ?? []).length, 2)
})

test('받기 단추는 창구와 같은 canExport 를 받아 끄고 이유를 단다', () => {
  // 실측 2026-12-24: 내보내기 차단인 사람에게 받기 단추가 켜진 채 보이고, 누른 뒤에야 403 을 받았다
  for (const p of [PAGES[0], PAGES[1]]) {
    assert.match(read(p), /await canExport\(EXPENSE_HREF\)/, `${p}: canExport(EXPENSE_HREF) 를 안 읽는다`)
  }
  assert.match(read(PAGES[0]), /<RecentSettlements canExport=\{canExportExpense\} canWrite=\{canWriteExpense\} \/>/)
  const list = read('components/expense/receipts/ReceiptsClient.tsx')
  // 선택 엑셀 ZIP 받기 둘과 방금 만든 정산서의 엑셀 ZIP 받기 둘 (P0195 I04)
  assert.equal((list.match(/disabled=\{downloading \|\| !canExport\} title=\{exportTitle\}/g) ?? []).length, 4, '엑셀 ZIP 받기를 안 끈다')
  assert.match(list, /canExport \? undefined : EXPORT_DENIED/, '꺼진 이유를 안 보인다')
  const cols = read('components/expense/receipts/receipt-columns.tsx')
  assert.equal((cols.match(/disabled=\{!r\.settlementId \|\| !h\.canExport\}/g) ?? []).length, 2, '줄의 엑셀 ZIP 단추를 안 끈다')
  assert.match(cols, /if \(!h\.canExport\) return EXPORT_DENIED/)
  const recent = read('components/expense/dashboard/RecentSettlements.tsx')
  assert.equal((recent.match(/busyId === s\.id \|\| !canExport\}/g) ?? []).length, 2, '다시 받기 단추를 안 끈다')
  assert.match(recent, /action: canWrite \? \{ label: EXPENSE_SCREEN\.upload/, '보기만인 사람의 빈 상태에 올리기 링크를 단다')
})

test('내보내기 창구는 화면과 따로 canExport 로 막는다', () => {
  for (const p of ['app/api/expense/receipts/export/route.ts', 'app/api/expense/settlements/[id]/excel-export/route.ts', 'app/api/expense/settlements/[id]/zip-export/route.ts']) {
    assert.match(read(p), /if \(!\(await canExport\(EXPENSE_HREF\)\)\) return NextResponse\.json\(\{ error: EXPORT_DENIED \}, \{ status: 403 \}\)/, `${p}: canExport 403 이 없다`)
  }
})

test('거른 결과 전체 받기는 창구 상한과 같은 값을 쓴다', () => {
  const list = read('components/expense/receipts/ReceiptsClient.tsx')
  assert.match(list, /import \{ MAX_RECEIPTS_PER_SETTLEMENT \} from '@\/lib\/expense\/service-shape'/, '상한을 화면이 따로 적었다')
  assert.match(list, /chosenIds\.length > MAX_RECEIPTS_PER_SETTLEMENT/)
  assert.match(list, /downloadSelected\(chosenIds,/, '받기가 쪽 선택만 보낸다')
  assert.match(read('lib/expense/service-shape.ts'), /o\.receiptIds\.length > MAX_RECEIPTS_PER_SETTLEMENT/, '창구 상한 검사가 없다')
})

test('선택 정산서 만들기는 canWrite 를 따르고 꺼진 이유를 단다 (P0195 I04)', () => {
  const list = read('components/expense/receipts/ReceiptsClient.tsx')
  // 판정은 receipt-filter.settleBlock 하나, 첫 검사가 쓰기 권한이다 (receipt-filter.test 가 값을 본다)
  assert.match(list, /settleBlock\(chosenRows, canWrite, MAX_RECEIPTS_PER_SETTLEMENT\)/, '쓰기 권한을 판정에 안 넘긴다')
  assert.match(list, /disabled=\{settling \|\| settleBlocked !== null\} title=\{settleBlockTitle\(settleBlocked\)\}/, '단추를 안 끄거나 이유를 안 단다')
  assert.match(list, /if \(b\.kind === 'readOnly'\) return EXPENSE_LIST\.readOnlyNote/, '권한 없음 이유를 안 보인다')
  assert.match(list, /if \(settleBlocked \|\| settling\) return/, '꺼진 상태에서 눌러도 보낸다')
  assert.match(read('lib/terms/expense-list.ts'), /settleSelected:/)
  const filter = read('components/expense/receipts/receipt-filter.ts')
  assert.match(filter, /if \(!canWrite\) return \{ kind: 'readOnly' \}/, '쓰기 권한 검사가 판정 맨 앞에 없다')
})
