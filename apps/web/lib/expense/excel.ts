/**
 * 영수증 정산서 엑셀과 묶음(zip) 만들기 (DARA spec 6.2 · 6.3 · 6.4)
 *
 * 서버 전용. 입력은 이미 다 정해진 레코드와 이미지 바이트뿐이고 DB 나 저장소를 모른다
 * 열 순서 · 너비 · 서식은 DARA 가 내던 정산서와 같아야 경리 쪽 양식이 그대로 맞는다
 */

import type { Fill, Font, Alignment, Borders } from 'exceljs'
import { DEFAULT_NATIONAL_PROJECT, excelDateText, monthFolder } from './rules.ts'

export interface ExcelRecord {
  useDate: string
  userName: string
  vendorName: string
  businessNumber: string
  totalAmount: number
  vat: number
  category: string
  nationalProject: string
  expenseDetail: string
  attendees: string
  renamedFilename: string
}

export interface ZipImage {
  useDate: string
  renamedFilename: string
  bytes: Buffer | null
}

/** 전체 시트 이름 */
export const ALL_SHEET_NAME = '전체'
/** 연월을 못 읽은 레코드가 모이는 시트 */
export const UNKNOWN_MONTH_SHEET = '미확인'
/** 증빙구분 열은 항상 이 값 */
const EVIDENCE_TYPE = '영수증'

/** A-L 열, 헤더 글과 너비는 spec 6.2 표 그대로 */
const COLUMNS: { header: string; width: number }[] = [
  { header: '사용일시(초단위)', width: 22 },
  { header: '사용자', width: 10 },
  { header: '업체명', width: 22 },
  { header: '사업자등록번호', width: 18 },
  { header: '총액', width: 12 },
  { header: '부가세', width: 10 },
  { header: '분류', width: 12 },
  { header: '증빙구분', width: 10 },
  { header: '국책사업비 집행여부', width: 20 },
  { header: '지출내역기재', width: 30 },
  { header: '참석자및회사', width: 24 },
  { header: '영수증파일명', width: 28 },
]

/** 숫자 열 (E 총액, F 부가세) 의 1부터 센 번호 */
const NUMERIC_COLUMNS = new Set([5, 6])
const HEADER_ROW_HEIGHT = 30
const DATA_ROW_HEIGHT = 20
const NUMBER_FORMAT = '#,##0'
const FONT_NAME = '맑은 고딕'
const FONT_SIZE = 10
const HEADER_FILL_ARGB = 'FF1F4E79'

const THIN_BORDER: Partial<Borders> = {
  top: { style: 'thin' },
  left: { style: 'thin' },
  bottom: { style: 'thin' },
  right: { style: 'thin' },
}
const HEADER_FONT: Partial<Font> = { name: FONT_NAME, size: FONT_SIZE, bold: true, color: { argb: 'FFFFFFFF' } }
const BODY_FONT: Partial<Font> = { name: FONT_NAME, size: FONT_SIZE }
const HEADER_FILL: Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL_ARGB } }
const HEADER_ALIGN: Partial<Alignment> = { horizontal: 'center', vertical: 'middle', wrapText: true }
const NUMBER_ALIGN: Partial<Alignment> = { horizontal: 'right', vertical: 'middle' }
const TEXT_ALIGN: Partial<Alignment> = { horizontal: 'left', vertical: 'middle' }

/** 수식 주입 막기: 첫 글자가 = + - @ 탭 CR 이면 앞에 ' 를 붙여 글자로만 읽히게 한다 */
export function guardFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

/** 'YYYY.MM....' 에서 시트 이름 'YYYYMM', 못 읽으면 '미확인' */
export function monthSheetName(useDate: string | null | undefined): string {
  const m = /^(\d{4})[.\-/](\d{2})/.exec((useDate ?? '').trim())
  return m ? `${m[1]}${m[2]}` : UNKNOWN_MONTH_SHEET
}

function toNumber(n: number): number {
  return Number.isFinite(n) ? n : 0
}

function recordRow(r: ExcelRecord): (string | number)[] {
  return [
    excelDateText(r.useDate ?? ''),
    r.userName ?? '',
    r.vendorName ?? '',
    r.businessNumber ?? '',
    toNumber(r.totalAmount),
    toNumber(r.vat),
    r.category ?? '',
    EVIDENCE_TYPE,
    r.nationalProject || DEFAULT_NATIONAL_PROJECT,
    r.expenseDetail ?? '',
    r.attendees ?? '',
    r.renamedFilename ?? '',
  ]
}

type Workbook = import('exceljs').Workbook

function fillSheet(wb: Workbook, name: string, records: ExcelRecord[]): void {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', xSplit: 0, ySplit: 1, topLeftCell: 'A2' }] })
  ws.columns = COLUMNS.map((c) => ({ width: c.width }))

  const header = ws.getRow(1)
  COLUMNS.forEach((c, i) => {
    const cell = header.getCell(i + 1)
    cell.value = c.header
    cell.font = HEADER_FONT
    cell.fill = HEADER_FILL
    cell.alignment = HEADER_ALIGN
    cell.border = THIN_BORDER
  })
  header.height = HEADER_ROW_HEIGHT

  records.forEach((r, idx) => {
    const row = ws.getRow(idx + 2)
    recordRow(r).forEach((v, i) => {
      const col = i + 1
      const cell = row.getCell(col)
      cell.font = BODY_FONT
      cell.border = THIN_BORDER
      if (NUMERIC_COLUMNS.has(col)) {
        cell.value = typeof v === 'number' ? v : 0
        cell.numFmt = NUMBER_FORMAT
        cell.alignment = NUMBER_ALIGN
      } else {
        cell.value = guardFormula(String(v))
        cell.alignment = TEXT_ALIGN
      }
    })
    row.height = DATA_ROW_HEIGHT
  })
}

/** 정산서 엑셀: '전체' 시트 뒤에 월별 시트를 이름순으로 붙인다 */
export async function buildSettlementWorkbook(records: ExcelRecord[]): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  fillSheet(wb, ALL_SHEET_NAME, records)

  const byMonth = new Map<string, ExcelRecord[]>()
  for (const r of records) {
    const key = monthSheetName(r.useDate)
    byMonth.set(key, [...(byMonth.get(key) ?? []), r])
  }
  for (const key of [...byMonth.keys()].sort()) {
    fillSheet(wb, key, byMonth.get(key) ?? [])
  }

  const out = await wb.xlsx.writeBuffer()
  return Buffer.from(out as ArrayBuffer)
}

/** 묶음 안 파일 이름에서 경로 구분자를 걷어 낸다 (폴더 탈출 막기) */
function safeEntryName(name: string): string {
  return name.replace(/[\\/]/g, '_').replace(/\.{2,}/g, '_').replace(/^\.+/, '')
}

/** 'a.png' 에 n 을 붙여 'a_n.png', 점이 없으면 끝에 붙인다 */
function withSuffix(path: string, n: number): string {
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  if (dot <= slash + 1) return `${path}_${n}`
  return `${path.slice(0, dot)}_${n}${path.slice(dot)}`
}

/**
 * 묶음 안 경로가 겹치지 않게 한다. 겹치면 확장자 앞에 _2, _3 을 붙인다
 * 즉석 정산서는 여러 정산서의 영수증을 모으므로 바뀐 이름이 같을 수 있다, 겹치면 앞 파일이 덮여 사라진다
 * 압축을 푸는 쪽(윈도 맥)이 대소문자를 안 가르므로 비교도 대소문자를 안 가른다
 */
export function dedupeEntryPaths(paths: readonly string[], reserved: readonly string[] = []): string[] {
  const used = new Set(reserved.map((p) => p.toLowerCase()))
  return paths.map((p) => {
    let out = p
    for (let n = 2; used.has(out.toLowerCase()); n++) out = withSuffix(p, n)
    used.add(out.toLowerCase())
    return out
  })
}

/**
 * 이미지마다 묶음 안 경로 ('YYYY-MM/이름'), 이름이 비면 null. 겹치는 경로는 dedupeEntryPaths 로 가른다
 * 이미지가 있는지와 상관없이 정해지므로 엑셀 영수증파일명 칸을 같은 이름으로 미리 채울 수 있다
 */
export function zipEntryPaths(
  images: readonly Pick<ZipImage, 'useDate' | 'renamedFilename'>[],
  reserved: readonly string[] = [],
): (string | null)[] {
  const raw = images.map((img) => {
    const name = safeEntryName(img.renamedFilename ?? '')
    return name ? `${monthFolder(img.useDate)}${name}` : null
  })
  const unique = dedupeEntryPaths(raw.filter((p): p is string => p !== null), reserved)
  let k = 0
  return raw.map((p) => (p === null ? null : unique[k++]))
}

/** 묶음 안 경로에서 파일 이름만 */
export function entryBaseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** 엑셀 파일이 묶음 안에서 갖는 이름 (zipEntryPaths 의 reserved 로 넘긴다) */
export function excelEntryName(excelName: string): string {
  return safeEntryName(excelName)
}

/**
 * 정산서 묶음: 엑셀은 맨 위, 영수증 이미지는 'YYYY-MM/' 폴더 아래 바뀐 이름 그대로
 * 이미지가 없으면 placeholderWhenMissing 일 때만 0바이트 파일을 넣고 아니면 건너뛴다
 * 바뀐 이름이 비어 있는 영수증은 넣지 않는다 (spec 6.4)
 */
export async function buildSettlementZip(opts: {
  excelName: string
  excelBuffer: Buffer
  images: ZipImage[]
  placeholderWhenMissing: boolean
}): Promise<Buffer> {
  const JSZip = (await import('jszip')).default
  const zip = new JSZip()
  const excelEntry = safeEntryName(opts.excelName)
  zip.file(excelEntry, opts.excelBuffer)
  const paths = zipEntryPaths(opts.images, [excelEntry])

  opts.images.forEach((img, i) => {
    const path = paths[i]
    if (!path) return
    if (img.bytes && img.bytes.length > 0) {
      zip.file(path, img.bytes)
    } else if (opts.placeholderWhenMissing) {
      zip.file(path, new Uint8Array(0))
    }
  })

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } })
}
