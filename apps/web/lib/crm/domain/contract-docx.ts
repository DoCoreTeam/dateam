/**
 * 계약서 docx — PDF 와 같은 종이 모델에서 그린다 (P0189 I03)
 *
 * 쪽 크기 여백 글 크기 줄 간격 표 칸 너비는 전부 contract-layout.ts 의 PAGE 에서 온다.
 * 줄 간격은 「정확히」로 둔다. 「배수」는 글꼴의 줄 높이에 곱하므로 브라우저의 line-height 와 어긋난다.
 * 글꼴은 PDF 가 품은 것과 같은 TTF 조각을 품는다 (lib/export/contract-font.ts).
 *
 * 머리말: 왼쪽 로고 원본, 오른쪽 초안 표시와 계약번호. 바닥글: 제목과 쪽 N / M (Word 필드).
 * 간인 자리는 머리말 안의 틀(frame)로 종이 오른쪽 가장자리 가운데에 쪽마다 선다.
 */

import {
  AlignmentType, BorderStyle, CharacterSet, Document, Footer, FrameAnchorType, Header, HeightRule, ImageRun,
  LineRuleType, PageNumber, Paragraph, ShadingType, Table, TableCell, TableLayoutType, TableRow, TabStopType,
  TextRun, VerticalAlignTable, WidthType, type IParagraphOptions, type ParagraphChild,
} from 'docx'
import { sanitizeClauseHtml, stripTags } from './contract-body.ts'
import { CONTRACT_LAYOUT, CONTRACT_PAPER } from '../../terms/contract-doc.ts'
import { OUTLINE_INDENT, PAGE, PAGE_WORD, buildContractLayout, outlineLevel, type ContractLayout, type ContractLayoutInput } from './contract-layout.ts'

/** docx 에 품을 글꼴 — PDF 와 같은 조각 */
export interface DocxFonts {
  family: string
  boldFamily: string
  regular: Buffer
  bold: Buffer
}

const TWIP_PER_MM = 1440 / 25.4
const tw = (mm: number): number => Math.round(mm * TWIP_PER_MM)
const half = (pt: number): number => Math.round(pt * 2)
/** 줄 높이(정확히) — 글 크기 × 배수, 1/20 pt 단위 */
const exactLine = (pt: number): { line: number; lineRule: typeof LineRuleType.EXACT } =>
  ({ line: Math.round(pt * PAGE.lineHeight * 20), lineRule: LineRuleType.EXACT })
const CONTENT_MM = PAGE.widthMm - PAGE.marginLeftMm - PAGE.marginRightMm
/**
 * 한글 줄바꿈을 종이(word-break: keep-all)와 맞춘다.
 * wordWrap 은 어절 단위로 넘기고, autoSpaceDN 끔은 한글과 숫자 사이에 Word 가 몰래 띄우는 틈을 없앤다
 * (켜 두면 「제1조」 가 「제 1 조」 너비로 그려져 줄이 갈린다)
 */
const KOREAN_WRAP = { wordWrap: true, autoSpaceEastAsianText: false } as const
/** 목록 줄 표시 — 들여쓰기를 단다 */
const LI_MARK = String.fromCharCode(1)

// ------------------------------------------------------------
// 조항 HTML 을 문단과 표로
// ------------------------------------------------------------

const ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' }
export const decode = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (m) => ENTITY[m] ?? m).replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))

export interface DocxRun { text: string; bold: boolean }

export type DocxBlock =
  | { type: 'p'; text: string; runs: DocxRun[]; indent: boolean }
  | { type: 'table'; rows: string[][] }

/** 한 줄 HTML 의 굵은 글을 갈라 낸다 */
function runsOf(html: string): DocxRun[] {
  const out: DocxRun[] = []
  let bold = 0
  for (const part of html.split(/(<\/?(?:strong|b)(?:\s[^>]*)?>)/i)) {
    if (/^<(strong|b)[\s>]/i.test(part)) { bold += 1; continue }
    if (/^<\/(strong|b)>/i.test(part)) { bold = Math.max(0, bold - 1); continue }
    const text = decode(part.replace(/<[^>]+>/g, ''))
    if (text) out.push({ text, bold: bold > 0 })
  }
  return out
}

/** li 앞에 표지를 박는다, ul 은 「- 」 ol 은 「1. 」 */
function numberLists(html: string): string {
  const stack: { ordered: boolean; n: number }[] = []
  return html.replace(/<(\/?)(ol|ul|li)(\s[^>]*)?>/gi, (_m, close: string, tag: string) => {
    const t = tag.toLowerCase()
    if (t === 'ol' || t === 'ul') {
      if (close) stack.pop()
      else stack.push({ ordered: t === 'ol', n: 0 })
      return ''
    }
    if (close) return '</li>'
    const top = stack[stack.length - 1]
    if (!top) return LI_MARK + '- '
    top.n += 1
    return top.ordered ? `${LI_MARK}${top.n}. ` : LI_MARK + '- '
  })
}

/**
 * 정리된 조항 HTML 을 문단과 표로 편다.
 *
 * 표를 글로 뭉개지 않는다 — 품목표가 한 줄로 이어 붙으면 금액이 어느 품목 것인지 모른다.
 * 목록은 종이(CSS)와 같은 표지를 단다.
 */
export function clauseBlocks(html: string): DocxBlock[] {
  const clean = sanitizeClauseHtml(html)
  const out: DocxBlock[] = []
  for (const part of clean.split(/(<table[\s\S]*?<\/table>)/i)) {
    if (/^<table/i.test(part)) {
      const rows = [...part.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
        [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => decode(stripTags(c[1])).trim()))
      if (rows.length > 0) out.push({ type: 'table', rows })
      continue
    }
    const lines = numberLists(part)
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/(p|li|h[1-6]|blockquote|div)>/gi, '\n')
      .split('\n')
    for (const line of lines) {
      const indent = line.includes(LI_MARK)
      const runs = runsOf(line.split(LI_MARK).join(''))
      const text = runs.map((r) => r.text).join('').trim()
      if (!text) continue
      runs[0] = { ...runs[0], text: runs[0].text.replace(/^\s+/, '') }
      out.push({ type: 'p', text, runs, indent })
    }
  }
  return out
}

// ------------------------------------------------------------
// 그리는 조각
// ------------------------------------------------------------

interface Border { style: (typeof BorderStyle)[keyof typeof BorderStyle]; size: number; color: string }
const LINE: Border = { style: BorderStyle.SINGLE, size: 6, color: '666666' }
const NONE: Border = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }
const DASH: Border = { style: BorderStyle.DASHED, size: 6, color: '999999' }
const ALL = (b: Border) => ({ top: b, bottom: b, left: b, right: b })

type ParaOpts = Partial<IParagraphOptions> & { size?: number; bold?: boolean; color?: string; boldFamily: string }

function para(text: string | DocxRun[], opts: ParaOpts): Paragraph {
  const { size: s, bold, color, boldFamily, ...rest } = opts
  const size = s ?? PAGE.bodyPt
  const runs: DocxRun[] = typeof text === 'string' ? [{ text, bold: bold ?? false }] : text
  return new Paragraph({
    spacing: { ...exactLine(size), after: tw(1.5) },
    ...KOREAN_WRAP,
    ...rest,
    children: runs.map((r) => new TextRun({ text: r.text, size: half(size), color, ...(r.bold ? { font: boldFamily } : {}) })),
  })
}

function cell(text: string, widthMm: number, o: { head?: boolean; boldFamily: string }): TableCell {
  return new TableCell({
    width: { size: tw(widthMm), type: WidthType.DXA },
    margins: { top: tw(1.2), bottom: tw(1.2), left: tw(2), right: tw(2) },
    shading: o.head ? { type: ShadingType.CLEAR, fill: 'F2F2F2', color: 'auto' } : undefined,
    borders: ALL(LINE),
    children: [para(text, { size: PAGE.tablePt, bold: o.head, spacing: { ...exactLine(PAGE.tablePt), after: 0 }, boldFamily: o.boldFamily })],
  })
}

function grid(rows: string[][], colsMm: readonly number[], o: { headRow?: boolean; headCol?: boolean; boldFamily: string }): Table {
  return new Table({
    width: { size: tw(CONTENT_MM), type: WidthType.DXA },
    columnWidths: colsMm.map(tw),
    layout: TableLayoutType.FIXED,
    rows: rows.map((r, ri) => new TableRow({
      cantSplit: true,
      tableHeader: o.headRow === true && ri === 0,
      children: r.map((c, ci) => cell(c, colsMm[ci] ?? colsMm[colsMm.length - 1], {
        head: (o.headRow === true && ri === 0) || (o.headCol === true && ci === 0), boldFamily: o.boldFamily,
      })),
    })),
  })
}

/** 표 뒤의 틈 — 종이의 table margin-bottom */
const gap = (mm: number): Paragraph => new Paragraph({ spacing: { line: tw(mm), lineRule: LineRuleType.EXACT, after: 0 }, children: [] })

const evenCols = (n: number): number[] => Array.from({ length: n }, () => CONTENT_MM / Math.max(1, n))

// ------------------------------------------------------------
// 머리말 바닥글
// ------------------------------------------------------------

/** PNG JPEG 의 픽셀 크기 — 로고 비율을 지키려고 */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2
    while (p + 9 < buf.length) {
      if (buf[p] !== 0xff) return null
      const marker = buf[p + 1]
      const len = buf.readUInt16BE(p + 2)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buf.readUInt16BE(p + 5), width: buf.readUInt16BE(p + 7) }
      }
      p += 2 + len
    }
  }
  return null
}

const MM_TO_PX = 96 / 25.4

function logoRun(dataUrl: string, heightMm: number = PAGE.logoHeightMm): ImageRun | null {
  const m = /^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl)
  if (!m) return null
  const data = Buffer.from(m[2], 'base64')
  const size = imageSize(data)
  if (!size || size.height === 0) return null
  const h = heightMm * MM_TO_PX
  return new ImageRun({
    type: m[1].toLowerCase() === 'png' ? 'png' : 'jpg',
    data,
    transformation: { width: Math.round((h * size.width) / size.height), height: Math.round(h) },
  })
}

function header(l: ContractLayout): Header {
  const logo = l.header.logo ? logoRun(l.header.logo) : null
  const right = l.header.draft ? `${l.header.draft}   ${l.header.contractNo}` : l.header.contractNo
  const small = { size: half(PAGE.smallPt), color: '444444' }
  const ganinY = PAGE.heightMm / 2 - PAGE.ganinMm / 2
  const children: ParagraphChild[] = [...(logo ? [logo] : []), new TextRun({ text: '\t' + right, ...small })]
  return new Header({
    children: [
      // 그림이 든 줄이라 줄 간격을 「정확히」로 두면 로고 위가 잘린다, 자동으로 둔다
      new Paragraph({ tabStops: [{ type: TabStopType.RIGHT, position: tw(CONTENT_MM) }], spacing: { after: 0, line: 240, lineRule: LineRuleType.AUTO }, children }),
      // 간인 자리 — 종이 오른쪽 가장자리 가운데, 쪽마다
      new Paragraph({
        frame: {
          type: 'absolute',
          position: { x: tw(PAGE.widthMm - PAGE.marginRightMm + 4), y: tw(ganinY) },
          width: tw(PAGE.ganinMm), height: tw(PAGE.ganinMm), rule: HeightRule.EXACT,
          anchor: { horizontal: FrameAnchorType.PAGE, vertical: FrameAnchorType.PAGE },
        },
        border: ALL(DASH),
        alignment: AlignmentType.CENTER,
        spacing: { before: tw(PAGE.ganinMm / 2 - 2), after: 0 },
        children: [new TextRun({ text: l.ganinLabel, size: half(PAGE.smallPt), color: '999999' })],
      }),
    ],
  })
}

function footer(l: ContractLayout): Footer {
  const small = { size: half(PAGE.smallPt), color: '444444' }
  return new Footer({
    children: [new Paragraph({
      tabStops: [{ type: TabStopType.RIGHT, position: tw(CONTENT_MM) }],
      children: [
        new TextRun({ text: l.footerTitle, ...small }),
        new TextRun({ children: ['\t' + PAGE_WORD + ' ', PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES], ...small }),
      ],
    })],
  })
}

// ------------------------------------------------------------
// 본문
// ------------------------------------------------------------

const headingPara = (text: string, id: 'Heading1' | 'Heading2', bf: string): Paragraph => {
  const pt = id === 'Heading1' ? PAGE.chapterPt : PAGE.articlePt
  const before = id === 'Heading1' ? 5 : 4
  const after = id === 'Heading1' ? 2 : 1.5
  return para(text, { style: id, size: pt, bold: true, keepNext: true, spacing: { ...exactLine(pt), before: tw(before), after: tw(after) }, boldFamily: bf })
}

/** 항 호는 내어쓰기, 목록 줄은 5mm (P0190 I05a). docx 들여쓰기 단위는 twip(1pt = 20) */
export function blockIndent(text: string, listItem: boolean): { left: number; hanging?: number } | undefined {
  const level = outlineLevel(text)
  if (level) return { left: OUTLINE_INDENT[level].leftPt * 20, hanging: -OUTLINE_INDENT[level].firstLinePt * 20 }
  return listItem ? { left: tw(5) } : undefined
}

function sectionChildren(sections: ContractLayout['sections'], bf: string, newPage = false): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = []
  // 붙임은 서명란 뒤 새 쪽에서 시작한다 (P0190 I05)
  if (newPage && sections.length) out.push(new Paragraph({ pageBreakBefore: true, spacing: { after: 0 }, children: [] }))
  for (const s of sections) {
    if (s.level === 1) out.push(headingPara(s.title, 'Heading1', bf))
    if (s.level === 2) out.push(headingPara(s.title, 'Heading2', bf))
    for (const b of clauseBlocks(s.html)) {
      if (b.type === 'table') {
        out.push(grid(b.rows, evenCols(Math.max(...b.rows.map((r) => r.length))), { headRow: true, boldFamily: bf }), gap(4))
      } else {
        out.push(para(b.runs, { indent: blockIndent(b.text, b.indent), boldFamily: bf }))
      }
    }
  }
  return out
}

function sealBox(l: ContractLayout, seal: string | null): Table {
  // 직인이 있으면 상자 안에 찍는다, 없으면 「직인」 자리 글
  const img = seal ? logoRun(seal, PAGE.sealMm - 2) : null
  const inner: ParagraphChild[] = img ? [img] : [new TextRun({ text: l.sealLabel, size: half(PAGE.smallPt), color: '999999' })]
  return new Table({
    width: { size: tw(PAGE.sealMm), type: WidthType.DXA },
    columnWidths: [tw(PAGE.sealMm)],
    rows: [new TableRow({
      height: { value: tw(PAGE.sealMm), rule: HeightRule.EXACT },
      children: [new TableCell({
        borders: ALL(DASH), verticalAlign: VerticalAlignTable.CENTER,
        width: { size: tw(PAGE.sealMm), type: WidthType.DXA },
        children: [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 0 }, children: inner })],
      })],
    })],
  })
}

function signerTable(l: ContractLayout, bf: string): Table {
  const halfMm = CONTENT_MM / 2
  const sealCol = halfMm * 0.34
  const textCol = halfMm - sealCol
  const noBorder = ALL(NONE)
  const cells = l.signers.flatMap((s) => [
    new TableCell({
      borders: noBorder, width: { size: tw(textCol), type: WidthType.DXA },
      children: [
        para(s.label, { bold: true, boldFamily: bf }),
        para(`${CONTRACT_LAYOUT.colName} ${s.name}`, { boldFamily: bf }),
        para(`${CONTRACT_LAYOUT.colAddress} ${s.address}`, { boldFamily: bf }),
        para(`${CONTRACT_LAYOUT.colCeo} ${s.ceo} ${l.markLabel}`, { boldFamily: bf }),
      ],
    }),
    new TableCell({
      borders: noBorder, verticalAlign: VerticalAlignTable.CENTER, width: { size: tw(sealCol), type: WidthType.DXA },
      children: [sealBox(l, s.seal), new Paragraph({ spacing: { after: 0 }, children: [] })],
    }),
  ])
  return new Table({
    width: { size: tw(CONTENT_MM), type: WidthType.DXA },
    columnWidths: [textCol, sealCol, textCol, sealCol].map(tw),
    layout: TableLayoutType.FIXED,
    borders: { ...noBorder, insideHorizontal: NONE, insideVertical: NONE },
    rows: [new TableRow({ cantSplit: true, children: cells })],
  })
}

function bodyChildren(l: ContractLayout, bf: string): (Paragraph | Table)[] {
  const body: (Paragraph | Table)[] = [
    para(l.contractNo, { size: PAGE.smallPt, color: '444444', spacing: { ...exactLine(PAGE.smallPt), after: tw(2) }, boldFamily: bf }),
    para(l.title, { style: 'Title', size: PAGE.titlePt, bold: true, alignment: AlignmentType.CENTER, spacing: { ...exactLine(PAGE.titlePt), after: tw(6) }, boldFamily: bf }),
    para(l.preamble, { spacing: { ...exactLine(PAGE.bodyPt), after: tw(4) }, boldFamily: bf }),
    grid([l.partyTable.head, ...l.partyTable.rows], PAGE.partyColsMm, { headRow: true, boldFamily: bf }), gap(4),
    grid(l.summaryTable, [PAGE.summaryHeadMm, CONTENT_MM - PAGE.summaryHeadMm], { headCol: true, boldFamily: bf }), gap(4),
    ...sectionChildren(l.sections, bf),
  ]
  if (l.annexHead) {
    body.push(headingPara(l.annexHead, 'Heading2', bf))
    for (const a of l.annexes) body.push(para(a, { boldFamily: bf }))
  }
  body.push(
    para(l.closing, { keepNext: true, keepLines: true, spacing: { ...exactLine(PAGE.bodyPt), before: tw(6), after: tw(1.5) }, boldFamily: bf }),
    para(l.date, { bold: true, alignment: AlignmentType.CENTER, keepNext: true, spacing: { ...exactLine(PAGE.bodyPt), before: tw(6), after: tw(6) }, boldFamily: bf }),
    signerTable(l, bf),
    ...sectionChildren(l.appendix, bf, true),
  )
  return body
}

const styleOf = (id: string, name: string, pt: number, bf: string) => ({
  id, name, basedOn: 'Normal', next: 'Normal', quickFormat: true,
  run: { size: half(pt), font: bf, color: '111111' },
  paragraph: { keepNext: true },
})

/** docx 한 벌 — 장 제목 Heading1, 조 제목 Heading2, 제목 Title 스타일 */
export function buildContractDocx(input: ContractLayoutInput, fonts?: DocxFonts): Document {
  const l = buildContractLayout(input)
  const family = fonts?.family ?? 'Pretendard'
  const bf = fonts?.boldFamily ?? family
  return new Document({
    creator: CONTRACT_PAPER.fileWord,
    title: l.title,
    fonts: fonts ? [
      { name: fonts.family, data: fonts.regular, characterSet: CharacterSet.HANGUL },
      { name: fonts.boldFamily, data: fonts.bold, characterSet: CharacterSet.HANGUL },
    ] : undefined,
    styles: {
      default: {
        document: {
          run: { font: { ascii: family, hAnsi: family, eastAsia: family, cs: family }, size: half(PAGE.bodyPt), color: '111111' },
          paragraph: { spacing: { ...exactLine(PAGE.bodyPt), after: tw(1.5) } },
        },
      },
      paragraphStyles: [
        styleOf('Title', 'Title', PAGE.titlePt, bf),
        styleOf('Heading1', 'Heading 1', PAGE.chapterPt, bf),
        styleOf('Heading2', 'Heading 2', PAGE.articlePt, bf),
      ],
    },
    sections: [{
      properties: {
        page: {
          size: { width: tw(PAGE.widthMm), height: tw(PAGE.heightMm) },
          margin: {
            top: tw(PAGE.marginTopMm), bottom: tw(PAGE.marginBottomMm),
            left: tw(PAGE.marginLeftMm), right: tw(PAGE.marginRightMm),
            header: tw(PAGE.headerMm), footer: tw(PAGE.footerMm),
          },
        },
      },
      headers: { default: header(l) },
      footers: { default: footer(l) },
      children: bodyChildren(l, bf),
    }],
  })
}
