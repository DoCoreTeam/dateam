import { test } from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import {
  buildSettlementWorkbook, buildSettlementZip, dedupeEntryPaths, entryBaseName, guardFormula, monthSheetName, zipEntryPaths,
  type ExcelRecord,
} from './excel.ts'

function rec(over: Partial<ExcelRecord> = {}): ExcelRecord {
  return {
    useDate: '2026.01.14.12:30:00',
    userName: '홍길동',
    vendorName: '김밥천국',
    businessNumber: '123-45-67890',
    totalAmount: 12000,
    vat: 1091,
    category: '식대',
    nationalProject: '',
    expenseDetail: '점심',
    attendees: '홍길동',
    renamedFilename: '20260114_홍길동_01.png',
    ...over,
  }
}

async function load(buf: Buffer) {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf as unknown as ArrayBuffer)
  return wb
}

const HEADERS = ['사용일시(초단위)', '사용자', '업체명', '사업자등록번호', '총액', '부가세', '분류', '증빙구분', '국책사업비 집행여부', '지출내역기재', '참석자및회사', '영수증파일명']
const WIDTHS = [22, 10, 22, 18, 12, 10, 12, 10, 20, 30, 24, 28]

test('엑셀: 전체 시트 뒤에 월별 시트가 이름순, 연월 없으면 미확인', async () => {
  const buf = await buildSettlementWorkbook([
    rec({ useDate: '2026.02.01.09:00:00' }),
    rec(),
    rec({ useDate: '' }),
  ])
  const wb = await load(buf)
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['전체', '202601', '202602', '미확인'])
  assert.equal(wb.getWorksheet('전체')!.rowCount, 4)
  assert.equal(wb.getWorksheet('202601')!.rowCount, 2)
})

test('엑셀: 헤더 글 · 너비 · 서식 · 틀 고정', async () => {
  const wb = await load(await buildSettlementWorkbook([rec()]))
  const ws = wb.getWorksheet('전체')!
  HEADERS.forEach((h, i) => assert.equal(ws.getRow(1).getCell(i + 1).value, h))
  WIDTHS.forEach((w, i) => assert.equal(ws.getColumn(i + 1).width, w))
  const h = ws.getCell('A1')
  assert.equal(h.font.name, '맑은 고딕')
  assert.equal(h.font.bold, true)
  assert.equal(h.font.color?.argb, 'FFFFFFFF')
  assert.equal((h.fill as { fgColor?: { argb?: string } }).fgColor?.argb, 'FF1F4E79')
  assert.equal(h.alignment.horizontal, 'center')
  assert.equal(h.alignment.wrapText, true)
  assert.equal(h.border.top?.style, 'thin')
  assert.equal(ws.getRow(1).height, 30)
  assert.equal(ws.getRow(2).height, 20)
  const view = ws.views[0] as { state?: string; ySplit?: number; topLeftCell?: string }
  assert.equal(view.state, 'frozen')
  assert.equal(view.ySplit, 1)
  assert.equal(view.topLeftCell, 'A2')
})

test('엑셀: 데이터 행 값과 숫자 서식, 기본값', async () => {
  const ws = (await load(await buildSettlementWorkbook([rec()]))).getWorksheet('전체')!
  assert.equal(ws.getCell('A2').value, '2026-01-14 12:30:00')
  assert.equal(ws.getCell('E2').value, 12000)
  assert.equal(ws.getCell('E2').numFmt, '#,##0')
  assert.equal(ws.getCell('E2').alignment.horizontal, 'right')
  assert.equal(ws.getCell('F2').value, 1091)
  assert.equal(ws.getCell('F2').numFmt, '#,##0')
  assert.equal(ws.getCell('C2').alignment.horizontal, 'left')
  assert.equal(ws.getCell('C2').alignment.vertical, 'middle')
  assert.equal(ws.getCell('H2').value, '영수증')
  assert.equal(ws.getCell('I2').value, '해당사안없음')
  assert.equal(ws.getCell('L2').value, '20260114_홍길동_01.png')
})

test('엑셀: 수식 주입 막기', async () => {
  const ws = (await load(await buildSettlementWorkbook([rec({ vendorName: '=HYPERLINK("x")', expenseDetail: '-1+1', attendees: '@a' })]))).getWorksheet('전체')!
  assert.equal(ws.getCell('C2').value, '\'=HYPERLINK("x")')
  assert.equal(ws.getCell('J2').value, "'-1+1")
  assert.equal(ws.getCell('K2').value, "'@a")
  assert.equal(guardFormula('+1'), "'+1")
  assert.equal(guardFormula('\tx'), "'\tx")
  assert.equal(guardFormula('\rx'), "'\rx")
  assert.equal(guardFormula('보통 글'), '보통 글')
})

test('monthSheetName', () => {
  assert.equal(monthSheetName('2026.07.01'), '202607')
  assert.equal(monthSheetName(null), '미확인')
  assert.equal(monthSheetName('날짜없음'), '미확인')
})

test('zip: 엑셀은 맨 위, 이미지는 월 폴더, 없는 이미지는 0바이트', async () => {
  const buf = await buildSettlementZip({
    excelName: '정산서_x.xlsx',
    excelBuffer: Buffer.from('xlsx'),
    images: [
      { useDate: '2026.01.14.12:30:00', renamedFilename: '20260114_홍길동_01.png', bytes: Buffer.from([1, 2, 3]) },
      { useDate: '2026.02.01.09:00:00', renamedFilename: '20260201_홍길동_01.jpg', bytes: null },
      { useDate: '', renamedFilename: '날짜없음.png', bytes: Buffer.from([9]) },
      { useDate: '2026.01.14', renamedFilename: '', bytes: Buffer.from([9]) },
    ],
    placeholderWhenMissing: true,
  })
  const zip = await JSZip.loadAsync(buf)
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()
  assert.deepEqual(names, ['2026-01/20260114_홍길동_01.png', '2026-02/20260201_홍길동_01.jpg', '날짜없음.png', '정산서_x.xlsx'].sort())
  assert.deepEqual([...(await zip.file('2026-01/20260114_홍길동_01.png')!.async('uint8array'))], [1, 2, 3])
  assert.equal((await zip.file('2026-02/20260201_홍길동_01.jpg')!.async('uint8array')).length, 0)
  assert.equal(await zip.file('정산서_x.xlsx')!.async('string'), 'xlsx')
})

test('zip: placeholderWhenMissing 이 거짓이면 없는 이미지는 건너뛴다', async () => {
  const zip = await JSZip.loadAsync(await buildSettlementZip({
    excelName: '정산서_x.xlsx',
    excelBuffer: Buffer.from('xlsx'),
    images: [{ useDate: '2026.01.14', renamedFilename: '20260114_홍길동_01.png', bytes: null }],
    placeholderWhenMissing: false,
  }))
  assert.deepEqual(Object.keys(zip.files).filter((n) => !zip.files[n].dir), ['정산서_x.xlsx'])
})

test('zip: 이름에 경로 구분자가 있어도 폴더를 벗어나지 않는다', async () => {
  const zip = await JSZip.loadAsync(await buildSettlementZip({
    excelName: '정산서_x.xlsx',
    excelBuffer: Buffer.from('x'),
    images: [{ useDate: '2026.01.14', renamedFilename: '../../etc/passwd', bytes: Buffer.from([1]) }],
    placeholderWhenMissing: true,
  }))
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
  assert.ok(names.every((n) => !n.includes('..')))
})

test('묶음 경로가 겹치면 확장자 앞에 _2 _3 을 붙인다 (대소문자 무시, 예약 이름 피함)', () => {
  assert.deepEqual(
    dedupeEntryPaths(['2026-01/a.png', '2026-01/a.png', '2026-01/A.png', '2026-02/a.png', 'noext', 'noext']),
    ['2026-01/a.png', '2026-01/a_2.png', '2026-01/A_3.png', '2026-02/a.png', 'noext', 'noext_2'],
  )
  assert.deepEqual(dedupeEntryPaths(['x.xlsx'], ['x.xlsx']), ['x_2.xlsx'])
  // 이미 _2 인 이름과 겹쳐도 새 번호로 비킨다
  assert.deepEqual(dedupeEntryPaths(['a_2.png', 'a.png', 'a.png']), ['a_2.png', 'a.png', 'a_3.png'])
})

test('zipEntryPaths: 이름이 빈 이미지는 null, 나머지는 월 폴더 아래 겹치지 않는 경로', () => {
  const paths = zipEntryPaths([
    { useDate: '2026.01.14.12:30:00', renamedFilename: '20260114_홍길동_01.png' },
    { useDate: '2026.01.20.09:00:00', renamedFilename: '' },
    { useDate: '2026.01.14.18:00:00', renamedFilename: '20260114_홍길동_01.png' },
  ])
  assert.deepEqual(paths, ['2026-01/20260114_홍길동_01.png', null, '2026-01/20260114_홍길동_01_2.png'])
  assert.equal(entryBaseName(paths[2] ?? ''), '20260114_홍길동_01_2.png')
})

test('묶음: 같은 바뀐 이름 두 장이 서로 덮지 않고 둘 다 들어간다', async () => {
  const zipBuf = await buildSettlementZip({
    excelName: '정산서.xlsx',
    excelBuffer: Buffer.from('x'),
    images: [
      { useDate: '2026.01.14.12:30:00', renamedFilename: 'same.png', bytes: Buffer.from('first') },
      { useDate: '2026.01.15.12:30:00', renamedFilename: 'same.png', bytes: Buffer.from('second') },
    ],
    placeholderWhenMissing: false,
  })
  const z = await JSZip.loadAsync(zipBuf)
  assert.equal(await z.file('2026-01/same.png')?.async('string'), 'first')
  assert.equal(await z.file('2026-01/same_2.png')?.async('string'), 'second')
})
